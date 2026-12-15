/**
 * Build-time list of every file the service worker may download ahead of time
 * so that pages never opened while online still open offline
 * (docs/OFFLINE_FIRST_TESTING.md, "অফলাইনে সব পাতা"). Used by the small Vite
 * plugin in vite.config.ts, which writes the result to
 * dist/precache-manifest.json; public/sw.js reads it.
 *
 * Pure on purpose (no Vite/Rollup imports): it only looks at a plain
 * description of the bundle, so it is unit-tested in tests/offline/.
 *
 * Why groups: a guardian phone must not download the ~40 staff screens, and a
 * staff phone doesn't need the guardian portal. Each group is "the lazy pages
 * of that audience + everything those pages import". If a group's pages can't
 * be recognised (e.g. a future rename), it silently becomes "everything" —
 * downloading too much is safe, downloading too little is not.
 */

export interface BundleItem {
  type: "chunk" | "asset";
  fileName: string;
  /** chunks only */
  imports?: string[];
  dynamicImports?: string[];
  facadeModuleId?: string | null;
  isEntry?: boolean;
  isDynamicEntry?: boolean;
  /** bytes (chunks: length of code, assets: length of source) */
  size: number;
}

export interface GroupRule {
  /** matched against a lazy chunk's source file path */
  match: RegExp;
}

export interface PrecacheManifest {
  version: string;
  /** every precachable file (union of the groups), "/assets/..." paths */
  files: string[];
  groups: Record<string, string[]>;
  /** raw (uncompressed) bytes per group, plus "all" */
  bytes: Record<string, number>;
  /** groups whose pages could not be recognised and fell back to everything */
  fallback: string[];
}

const SHARED_ASSET = /\.(css|woff2?|ttf|otf)$/i;
const PREFIX = "/";

function withSlash(fileName: string): string {
  return fileName.startsWith(PREFIX) ? fileName : `${PREFIX}${fileName}`;
}

/** Short stable hash (FNV-1a) of the file list — changes only when a deploy changes the files. */
export function listVersion(files: string[]): string {
  let h = 0x811c9dc5;
  for (const f of [...files].sort()) {
    for (let i = 0; i < f.length; i += 1) {
      h ^= f.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    h ^= 0x2c;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function buildPrecacheManifest(items: BundleItem[], rules: Record<string, GroupRule>): PrecacheManifest {
  const chunks = new Map<string, BundleItem>();
  for (const it of items) if (it.type === "chunk") chunks.set(it.fileName, it);

  // CSS and fonts are small and shared; every group gets all of them.
  const shared = items.filter((it) => it.type === "asset" && SHARED_ASSET.test(it.fileName)).map((it) => it.fileName);

  // Follows static imports everywhere, but dynamic imports only from chunks that
  // belong to the audience — otherwise the entry chunk (which dynamically
  // imports every page) would drag in the whole app.
  function closure(roots: BundleItem[], match: RegExp): Set<string> {
    const seen = new Set<string>();
    const stack = roots.map((c) => c.fileName);
    while (stack.length) {
      const file = stack.pop() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      const chunk = chunks.get(file);
      if (!chunk) continue;
      stack.push(...(chunk.imports ?? []));
      if (match.test(chunk.facadeModuleId ?? "")) stack.push(...(chunk.dynamicImports ?? []));
    }
    return seen;
  }

  const allJs = [...chunks.values()].filter((c) => !c.isEntry).map((c) => c.fileName);
  const sizeOf = new Map(items.map((it) => [it.fileName, it.size]));
  const groups: Record<string, string[]> = {};
  const fallback: string[] = [];

  for (const [name, rule] of Object.entries(rules)) {
    const roots = [...chunks.values()].filter((c) => c.isDynamicEntry && rule.match.test(c.facadeModuleId ?? ""));
    let js: string[];
    if (roots.length === 0) {
      js = allJs;
      fallback.push(name);
    } else {
      js = [...closure(roots, rule.match)].filter((f) => chunks.has(f) && !chunks.get(f)?.isEntry);
    }
    groups[name] = [...new Set([...js, ...shared])].sort().map(withSlash);
  }

  const files = [...new Set(Object.values(groups).flat())].sort();
  const bytes: Record<string, number> = {};
  const total = (list: string[]) => list.reduce((sum, f) => sum + (sizeOf.get(f.slice(PREFIX.length)) ?? 0), 0);
  for (const [name, list] of Object.entries(groups)) bytes[name] = total(list);
  bytes.all = total(files);

  return { version: listVersion(files), files, groups, bytes, fallback };
}
