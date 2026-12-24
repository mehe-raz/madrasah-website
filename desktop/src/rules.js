/**
 * Pure rules of the Windows app (no Electron here): desktop/test/rules.test.js.
 */
const SITE = "https://jamia-tajdidul-iman-madrasah.vercel.app";

/** Payment pages that send the person back to the site: they must stay in this window. */
const PAYMENT_HOSTS = ["bkash.com", "bka.sh"];

function parse(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** `--site=http://localhost:4555` is for testing; only this computer is accepted. */
function siteFrom(argv) {
  const arg = argv.find((a) => a.startsWith("--site="));
  const url = arg && parse(arg.slice("--site=".length));
  return url && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname) ? url.origin : SITE;
}

const isSite = (url, site) => parse(url)?.origin === site;

/** May the main window go to this address? */
function mayNavigate(url, site) {
  const u = parse(url);
  if (!u) return false;
  if (u.origin === site) return true;
  return u.protocol === "https:" && PAYMENT_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith("." + h));
}

/**
 * What window.open() does: the site's own print windows start as about:blank;
 * its pages open in the app; other web links open in the normal browser;
 * anything else (file:, custom programs) is refused.
 */
function popupAction(url, site) {
  if (!url || url === "about:blank") return "allow";
  if (isSite(url, site)) return "allow";
  const u = parse(url);
  return u && ["https:", "http:", "mailto:", "tel:"].includes(u.protocol) ? "browser" : "deny";
}

/** Device permissions for the site only; nobody else ever gets any. */
const PERMISSIONS = ["persistent-storage", "notifications", "geolocation", "fullscreen", "clipboard-sanitized-write"];
/** The microphone, to record an alarm; never the computer's camera. */
const onlySound = (mediaTypes) => Boolean(mediaTypes?.length) && mediaTypes.every((t) => t === "audio");
const mayUse = (permission, url, site, mediaTypes) =>
  isSite(url, site) && (PERMISSIONS.includes(permission) || (permission === "media" && onlySound(mediaTypes)));

module.exports = { SITE, siteFrom, isSite, mayNavigate, popupAction, mayUse };
