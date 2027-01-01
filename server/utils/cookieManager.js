// ======================================================
// utils/cookieManager.js
// Safe cookie inspection, Netscape/JSON normalization,
// session health diagnostics, and secret redaction.
// Never logs or returns raw cookie values.
// ======================================================
import fs from "fs";
import path from "path";
import {
  getCookieTempRoot,
  isEncryptedCookieBuffer,
  readSecureCookieText,
  restrictWindowsAcl,
} from "./secureCookieStore.js";

const INSTAGRAM_DOMAINS = ["instagram.com", ".instagram.com", "www.instagram.com"];
const FACEBOOK_DOMAINS = ["facebook.com", ".facebook.com", "www.facebook.com", "m.facebook.com"];
const THREADS_DOMAINS = ["threads.net", ".threads.net", "www.threads.net", "threads.com", ".threads.com", "www.threads.com"];
const YOUTUBE_DOMAINS = ["youtube.com", ".youtube.com", "www.youtube.com", "google.com", ".google.com", "accounts.google.com"];
const TERABOX_DOMAINS = ["terabox.com", ".terabox.com", "teraboxapp.com", ".teraboxapp.com", "1024tera.com", ".1024tera.com"];

/**
 * Redacts sensitive cookie/token values from log lines and error messages.
 */
export function redactSecrets(input = "") {
  return String(input || "")
    .replace(/(sessionid|csrftoken|ds_user_id|c_user|xs|datr|mid|rur|ig_did|Authorization|Cookie)\s*[:=]\s*[^\s;,"']+/gi, "$1=[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
}

/**
 * Parses either Netscape cookies.txt or browser-exported JSON cookie arrays
 * into normalized cookie records without exposing values in diagnostics.
 */
export function parseCookieContent(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    return { format: "empty", entries: [], error: "Cookie file is empty" };
  }

  // 1. JSON array format (e.g., Cookie-Editor / EditThisCookie export)
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) {
        return { format: "unknown", entries: [], error: "JSON cookie file is not an array" };
      }
      const entries = parsed
        .filter((c) => c && typeof c === "object" && c.domain && c.name && c.value !== undefined)
        .map((c) => ({
          domain: String(c.domain).trim(),
          includeSubdomains: String(c.domain).trim().startsWith("."),
          path: String(c.path || "/"),
          secure: Boolean(c.secure),
          expires: Number.isFinite(Number(c.expirationDate)) ? Math.floor(Number(c.expirationDate)) : 0,
          name: String(c.name),
          value: String(c.value),
        }));
      return {
        format: entries.length > 0 ? "json" : "unknown",
        entries,
        error: entries.length > 0 ? null : "No valid cookie objects found in JSON",
      };
    } catch {
      return { format: "unknown", entries: [], error: "Malformed JSON cookie file" };
    }
  }

  // 2. Netscape HTTP Cookie File format
  const lines = trimmed.split(/\r?\n/);
  const entries = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t || (t.startsWith("#") && !t.startsWith("#HttpOnly_"))) continue;
    const cleanLine = t.startsWith("#HttpOnly_") ? t.slice("#HttpOnly_".length) : t;
    const parts = cleanLine.split("\t");
    if (parts.length < 7) continue;
    entries.push({
      domain: parts[0].trim(),
      includeSubdomains: parts[1].trim().toUpperCase() === "TRUE",
      path: parts[2].trim() || "/",
      secure: parts[3].trim().toUpperCase() === "TRUE",
      expires: Number.isFinite(Number(parts[4])) ? Math.floor(Number(parts[4])) : 0,
      name: parts[5],
      value: parts.slice(6).join("\t"),
    });
  }

  if (entries.length === 0) {
    return {
      format: "unknown",
      entries: [],
      error: "Unsupported format — expected Netscape cookies.txt or JSON cookie export",
    };
  }

  return { format: "netscape", entries, error: null };
}

export function parseCookieFile(cookiePath) {
  if (!cookiePath || !fs.existsSync(cookiePath)) {
    return { exists: false, readable: false, format: "missing", entries: [], encrypted: false, error: "Cookie file not found" };
  }

  let raw;
  let encrypted = false;
  try {
    const buf = fs.readFileSync(cookiePath);
    encrypted = isEncryptedCookieBuffer(buf);
    raw = encrypted ? readSecureCookieText(cookiePath) : buf.toString("utf8");
  } catch (err) {
    return { exists: true, readable: false, format: "unreadable", entries: [], encrypted, error: err.message };
  }

  const parsed = parseCookieContent(raw);
  return { exists: true, readable: true, encrypted, ...parsed };
}

function matchesDomain(cookieDomain, targets) {
  const d = String(cookieDomain || "").toLowerCase();
  return targets.some((t) => d === t || (t.startsWith(".") && d === t.slice(1)) || d.endsWith(t));
}

/**
 * Returns sanitized cookie health metadata without any cookie values.
 */
export function inspectCookieHealth(cookiePath, nowSec = Math.floor(Date.now() / 1000)) {
  const parsed = parseCookieFile(cookiePath);
  if (!parsed.exists || !parsed.readable || parsed.entries.length === 0) {
    return {
      exists: parsed.exists,
      readable: parsed.readable,
      format: parsed.format,
      totalEntries: 0,
      domains: [],
      expiredCount: 0,
      validCount: 0,
      hasInstagramCookies: false,
      hasInstagramSession: false,
      instagramSessionExpired: false,
      hasFacebookCookies: false,
      hasFacebookSession: false,
      issues: [parsed.error || "Cookie file unavailable"],
    };
  }

  const domains = [...new Set(parsed.entries.map((e) => e.domain.toLowerCase()))];
  let expiredCount = 0;
  let validCount = 0;

  for (const e of parsed.entries) {
    if (e.expires > 0 && e.expires < nowSec) expiredCount++;
    else validCount++;
  }

  const igEntries = parsed.entries.filter((e) => matchesDomain(e.domain, INSTAGRAM_DOMAINS));
  const fbEntries = parsed.entries.filter((e) => matchesDomain(e.domain, FACEBOOK_DOMAINS));

  const igSession = igEntries.find((e) => e.name === "sessionid");
  const igSessionExpired = Boolean(igSession && igSession.expires > 0 && igSession.expires < nowSec);
  const hasInstagramSession = Boolean(igSession && !igSessionExpired);

  const fbSession = fbEntries.find((e) => e.name === "c_user" || e.name === "xs");
  const hasFacebookSession = Boolean(
    fbSession && !(fbSession.expires > 0 && fbSession.expires < nowSec)
  );

  const issues = [];
  if (parsed.format === "json") {
    issues.push("Cookie file is in JSON format (will be converted to Netscape format for extractors)");
  }
  if (igEntries.length === 0) {
    issues.push("No .instagram.com cookie entries found in shared cookie file");
  } else if (!igSession) {
    issues.push("Instagram sessionid cookie is missing — private/authenticated posts may fail");
  } else if (igSessionExpired) {
    issues.push("Instagram sessionid cookie has expired — refresh your Instagram browser session");
  }

  return {
    exists: true,
    readable: true,
    format: parsed.format,
    totalEntries: parsed.entries.length,
    domains,
    expiredCount,
    validCount,
    hasInstagramCookies: igEntries.length > 0,
    hasInstagramSession,
    instagramSessionExpired: igSessionExpired,
    hasFacebookCookies: fbEntries.length > 0,
    hasFacebookSession,
    issues,
  };
}

/**
 * Formats parsed cookie entries into Netscape HTTP Cookie File text.
 */
export function serializeNetscapeCookies(entries) {
  const lines = ["# Netscape HTTP Cookie File", "# Converted by Coevas Terminal", ""];
  for (const e of entries) {
    const domain = e.domain;
    const flag = e.includeSubdomains || domain.startsWith(".") ? "TRUE" : "FALSE";
    const cPath = e.path || "/";
    const secure = e.secure ? "TRUE" : "FALSE";
    const expires = Number.isFinite(e.expires) ? String(Math.max(0, Math.floor(e.expires))) : "0";
    // Sanitize tabs/newlines in name/value to preserve Netscape 7-column structure
    const name = String(e.name).replace(/[\t\r\n]/g, "");
    const value = String(e.value).replace(/[\t\r\n]/g, "");
    lines.push([domain, flag, cPath, secure, expires, name, value].join("\t"));
  }
  return lines.join("\n") + "\n";
}

/**
 * Ensures a Netscape-formatted cookie file is available for CLI tools (yt-dlp, gallery-dl).
 * If the source file is JSON, writes a temporary Netscape file inside targetDir with 0600 perms.
 * Never mutates the user's original cookie file.
 */
export function prepareNetscapeCookieFile(cookiePath, targetDir = null) {
  const parsed = parseCookieFile(cookiePath);
  if (!parsed.exists || !parsed.readable || parsed.entries.length === 0) {
    return { path: null, isTemp: false, format: parsed.format, error: parsed.error };
  }

  if (parsed.format === "netscape" && !parsed.encrypted) {
    return { path: cookiePath, isTemp: false, format: "netscape", error: null };
  }

  if (parsed.format === "json" || parsed.encrypted) {
    const cookieRoot = getCookieTempRoot();
    if (!fs.existsSync(cookieRoot)) {
      fs.mkdirSync(cookieRoot, { recursive: true, mode: 0o700 });
      restrictWindowsAcl(cookieRoot);
    }
    const jobDir = targetDir || fs.mkdtempSync(path.join(cookieRoot, "job-"));
    fs.mkdirSync(jobDir, { recursive: true, mode: 0o700 });
    const tempCookiePath = path.join(jobDir, ".cookies_netscape.tmp");
    const content = parsed.format === "json"
      ? serializeNetscapeCookies(parsed.entries)
      : readSecureCookieText(cookiePath);
    fs.writeFileSync(tempCookiePath, content, { encoding: "utf8", mode: 0o600 });
    restrictWindowsAcl(tempCookiePath);
    return { path: tempCookiePath, isTemp: true, format: parsed.format, error: null };
  }

  return { path: null, isTemp: false, format: parsed.format, error: parsed.error };
}

/**
 * Builds an HTTP Cookie header string from either Netscape or JSON cookie files.
 */
export function buildCookieHeader(cookiePath, targetDomains = null, nowSec = Math.floor(Date.now() / 1000)) {
  const parsed = parseCookieFile(cookiePath);
  if (!parsed.exists || !parsed.readable || parsed.entries.length === 0) return null;

  const filtered = parsed.entries.filter((e) => {
    if (e.expires > 0 && e.expires < nowSec) return false;
    if (targetDomains && !matchesDomain(e.domain, targetDomains)) return false;
    return true;
  });

  if (filtered.length === 0) return null;
  return filtered.map((e) => `${e.name}=${e.value}`).join("; ");
}

/**
 * Validates raw cookie content for a specific platform group without
 * exposing any cookie names or values.
 */
export function validateCookieContentForPlatform(platform, content) {
  const parsed = parseCookieContent(content);
  if (parsed.entries.length === 0) {
    return {
      valid: false,
      format: parsed.format,
      entryCount: 0,
      warnings: [],
      error: parsed.error || "Invalid cookie file",
    };
  }

  const warnings = [];
  const hasDomain = (targets) => parsed.entries.some((e) => matchesDomain(e.domain, targets));

  if (platform === "youtube") {
    const hasYt = hasDomain(["youtube.com", ".youtube.com", "www.youtube.com"]);
    const hasGoogle = hasDomain(["google.com", ".google.com", "accounts.google.com"]);
    if (!hasYt && !hasGoogle) {
      return {
        valid: false,
        format: parsed.format,
        entryCount: parsed.entries.length,
        warnings: [],
        error: "Missing required YouTube or Google authentication domains in this file.",
      };
    }
    if (!hasYt) warnings.push("YouTube domain entries were not found; only Google entries are present.");
  } else if (platform === "fbinsta") {
    const hasFb = hasDomain(FACEBOOK_DOMAINS);
    const hasIg = hasDomain(INSTAGRAM_DOMAINS);
    const hasTh = hasDomain(THREADS_DOMAINS);
    if (!hasFb && !hasIg && !hasTh) {
      return {
        valid: false,
        format: parsed.format,
        entryCount: parsed.entries.length,
        warnings: [],
        error: "Missing Facebook, Instagram, or Threads domains in this file.",
      };
    }
    if (!hasFb) warnings.push("Facebook authentication information may be missing from this file.");
    if (!hasIg) warnings.push("Instagram authentication information may be missing from this file.");
    if (!hasTh) warnings.push("Threads authentication information may be missing from this file.");
  } else if (platform === "terabox") {
    if (!hasDomain(TERABOX_DOMAINS)) {
      return {
        valid: false,
        format: parsed.format,
        entryCount: parsed.entries.length,
        warnings: [],
        error: "Missing Terabox authentication domains in this file.",
      };
    }
  } else {
    return {
      valid: false,
      format: parsed.format,
      entryCount: 0,
      warnings: [],
      error: `Unsupported cookie target "${platform}".`,
    };
  }

  return {
    valid: true,
    format: parsed.format,
    entryCount: parsed.entries.length,
    warnings,
    error: null,
  };
}

export function readCookieMetadata(metaPath) {
  try {
    if (!metaPath || !fs.existsSync(metaPath)) return {};
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function writeCookieMetadata(metaPath, platform, entry) {
  try {
    const dir = path.dirname(metaPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const current = readCookieMetadata(metaPath);
    current[platform] = {
      updatedAt: entry?.updatedAt || new Date().toISOString(),
      format: entry?.format || "netscape",
    };
    fs.writeFileSync(metaPath, JSON.stringify(current, null, 2), { encoding: "utf8", mode: 0o600 });
  } catch {
    // Non-fatal metadata write
  }
}

/**
 * Returns honest, sanitized cookie status for the Settings UI.
 * Never exposes cookie names, values, or internal file paths.
 */
export function inspectCookieStatusForUI(cookiePath, platform, metaEntry = null, nowSec = Math.floor(Date.now() / 1000)) {
  const parsed = parseCookieFile(cookiePath);
  if (!parsed.exists) {
    return {
      configured: false,
      statusLabel: "Not configured",
      statusTone: "muted",
      lastUpdated: metaEntry?.updatedAt || null,
      warnings: [],
    };
  }

  if (!parsed.readable || parsed.entries.length === 0) {
    return {
      configured: false,
      statusLabel: "File validation failed",
      statusTone: "error",
      lastUpdated: metaEntry?.updatedAt || null,
      warnings: [parsed.error || "Cookie file could not be validated."],
    };
  }

  const validation = validateCookieContentForPlatform(platform, readSecureCookieText(cookiePath));
  if (!validation.valid) {
    return {
      configured: false,
      statusLabel: "File validation failed",
      statusTone: "error",
      lastUpdated: metaEntry?.updatedAt || null,
      warnings: [validation.error],
    };
  }

  // Check if all relevant session cookies are expired
  let needsRefresh = false;
  if (platform === "fbinsta") {
    const igSession = parsed.entries.find((e) => matchesDomain(e.domain, INSTAGRAM_DOMAINS) && e.name === "sessionid");
    const fbSession = parsed.entries.find((e) => matchesDomain(e.domain, FACEBOOK_DOMAINS) && (e.name === "c_user" || e.name === "xs"));
    const igExpired = Boolean(igSession && igSession.expires > 0 && igSession.expires < nowSec);
    const fbExpired = Boolean(fbSession && fbSession.expires > 0 && fbSession.expires < nowSec);
    if (igExpired || fbExpired) needsRefresh = true;
  } else if (platform === "youtube") {
    const ytEntries = parsed.entries.filter((e) => matchesDomain(e.domain, YOUTUBE_DOMAINS));
    const allExpired = ytEntries.length > 0 && ytEntries.every((e) => e.expires > 0 && e.expires < nowSec);
    if (allExpired) needsRefresh = true;
  }

  if (needsRefresh) {
    return {
      configured: true,
      statusLabel: "Authentication may need refreshing",
      statusTone: "warning",
      lastUpdated: metaEntry?.updatedAt || null,
      warnings: validation.warnings,
    };
  }

  return {
    configured: true,
    statusLabel: "Configured",
    statusTone: "success",
    lastUpdated: metaEntry?.updatedAt || null,
    warnings: validation.warnings,
  };
}
