import net from "net";

export const DEFAULT_ALLOWED_HOSTS = [
  "youtube.com",
  "youtu.be",
  "facebook.com",
  "fb.watch",
  "m.facebook.com",
  "instagram.com",
  "www.instagram.com",
  "instagr.am",
  "threads.net",
  "www.threads.net",
  "threads.com",
  "www.threads.com",
  "terabox.com",
  "teraboxapp.com",
  "www.teraboxapp.com",
  "1024tera.com",
  "terabox.app",
];

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) {
    return true;
  }

  const ipVersion = net.isIP(h);
  if (ipVersion === 4) {
    const [a, b] = h.split(".").map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (ipVersion === 6) {
    if (h === "::1" || h === "::") return true;
    if (h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return true;
    if (h.startsWith("::ffff:")) {
      return isPrivateOrLoopbackHost(h.slice("::ffff:".length));
    }
  }

  return false;
}

export function validateDownloadUrl(urlStr, allowedHosts = DEFAULT_ALLOWED_HOSTS) {
  try {
    const u = new URL(String(urlStr || "").trim());
    if (!["http:", "https:"].includes(u.protocol)) return false;
    if (u.username || u.password) return false;

    const host = u.hostname.toLowerCase();
    if (isPrivateOrLoopbackHost(host)) return false;

    return allowedHosts.some((h) => host === h || host.endsWith("." + h));
  } catch {
    return false;
  }
}

export function isSafeHttpUrl(urlStr, { requireHttps = false, allowedHosts = null } = {}) {
  try {
    const u = new URL(String(urlStr || "").trim());
    if (requireHttps && u.protocol !== "https:") return false;
    if (!["http:", "https:"].includes(u.protocol)) return false;
    if (u.username || u.password) return false;

    const host = u.hostname.toLowerCase();
    if (isPrivateOrLoopbackHost(host)) return false;

    if (Array.isArray(allowedHosts) && allowedHosts.length > 0) {
      return allowedHosts.some((h) => host === h || host.endsWith("." + h));
    }
    return true;
  } catch {
    return false;
  }
}
