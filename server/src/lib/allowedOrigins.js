// Which browser origins may call the API with the user's cookie. Only origins
// you own: the CLIENT_ORIGIN list and PLATFORM_ROOT_DOMAIN with its subdomains.
// Never allow a shared hosting suffix (e.g. *.vercel.app) — anyone can create
// a site there and read a logged-in admin's data.
function isAllowedOrigin(origin) {
  if (!origin) return true;
  const allowed = (process.env.CLIENT_ORIGIN || "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  if (allowed.includes(origin)) return true;
  try {
    const host = new URL(origin).hostname.toLowerCase();
    const rootDomain = (process.env.PLATFORM_ROOT_DOMAIN || "").toLowerCase();
    return Boolean(rootDomain) && (host === rootDomain || host.endsWith(`.${rootDomain}`));
  } catch {
    return false;
  }
}

module.exports = { isAllowedOrigin };
