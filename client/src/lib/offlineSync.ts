/**
 * Sends the offline outbox (see offlineDb.ts): when the browser comes back
 * online, on login / session restore, every minute while entries wait, when
 * the app returns to the foreground, and from the sync centre's button.
 *
 * Which server answers are retried and which need a person: syncPolicy.ts.
 */
import {
  getUnsentOutboxEntries,
  keepOnlyMismatches,
  removeOutboxEntry,
  removeSupersededEntries,
  updateOutboxEntryStatus,
} from "./offlineDb";
import { noteDataChanged } from "./offlineFallback";
import { getOfflineOwner } from "./offlineSession";
import { bodyToSend, classifyResponse, mismatchesIn, skippedCount } from "./syncPolicy";

const API = import.meta.env.VITE_API_URL || "/api";

function readCsrfToken(): string | null {
  const match = document.cookie.match(/(?:^|; )csrfToken=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

export interface FlushResult {
  synced: number;
  failed: number;
}

const SEND_TIMEOUT_MS = 60_000;
const RETRY_EVERY_MS = 60_000;

let running: Promise<FlushResult> | null = null;

/** One run at a time, also across tabs, so an entry is never sent twice at once. */
export function flushOutbox(): Promise<FlushResult> {
  if (!running) {
    const run = async (): Promise<FlushResult> =>
      navigator.locks ? await navigator.locks.request("madrasah-outbox", sendAll) : await sendAll();
    running = run().finally(() => {
      running = null;
    });
  }
  return running;
}

async function sendAll(): Promise<FlushResult> {
  // Nobody logged in (or session not restored yet): sending now would just
  // 401 — and must never run as someone else.
  const owner = getOfflineOwner();
  let synced = 0;
  let failed = 0;
  if (!owner) return { synced, failed };
  const entries = await getUnsentOutboxEntries();

  for (const entry of entries) {
    if (getOfflineOwner() !== owner) break; // logged out during the run
    await updateOutboxEntryStatus(entry.clientRequestId, "syncing");
    try {
      const csrfToken = readCsrfToken();
      const res = await fetch(`${API}${entry.path}`, {
        method: entry.method,
        credentials: "include",
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        headers: {
          "Content-Type": "application/json",
          ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
          "X-Client-Request-Id": entry.clientRequestId,
        },
        body: entry.body != null ? JSON.stringify(bodyToSend(entry.path, entry.body, entry.createdAt)) : undefined,
      });
      const body: unknown = await res.json().catch(() => ({}));
      const message = (body as { error?: string }).error || `HTTP ${res.status}`;
      const outcome = classifyResponse(res.status, message, entry.method);
      const skipped = outcome === "synced" ? skippedCount(body) : 0;
      if (skipped > 0) {
        // Accepted, but not everyone was saved: a person has to see that.
        failed += 1;
        await updateOutboxEntryStatus(entry.clientRequestId, "failed", `${skipped} জন শিক্ষার্থীর নম্বর সেভ হয়নি`, res.status);
        continue;
      }
      const mismatches = mismatchesIn(body);
      if (outcome === "synced" && mismatches.length) {
        // The rest is saved; these people already had something else.
        failed += 1;
        await keepOnlyMismatches(entry.clientRequestId, mismatches, `${mismatches.length} জনের তথ্য অন্য কেউ আলাদা দিয়েছেন`);
        noteDataChanged(entry.path);
        continue;
      }
      if (outcome === "synced") {
        await removeOutboxEntry(entry.clientRequestId);
        await removeSupersededEntries(entry.path, entry.body, entry.createdAt);
        noteDataChanged(entry.path);
        synced += 1;
        continue;
      }
      failed += 1;
      await updateOutboxEntryStatus(
        entry.clientRequestId,
        outcome === "failed" ? "failed" : "pending",
        message,
        res.status,
        { mismatches, code: (body as { code?: string }).code }
      );
      if (outcome === "stop") break;
    } catch (e) {
      // No connection (or timed out): keep it "pending" and stop — the rest
      // would fail the same way, and order must be preserved.
      await updateOutboxEntryStatus(entry.clientRequestId, "pending", e instanceof Error ? e.message : String(e));
      failed += 1;
      break;
    }
  }

  return { synced, failed };
}

let initialized = false;

/** Call once at app startup (see main.tsx). Safe to call more than once. */
export function initOfflineSync(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  const tryFlush = () => {
    if (!navigator.onLine) return;
    flushOutbox().catch((e) => console.warn("Outbox flush failed:", e));
  };
  window.addEventListener("online", tryFlush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") tryFlush();
  });
  window.setInterval(tryFlush, RETRY_EVERY_MS);
}
