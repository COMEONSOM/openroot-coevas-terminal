// ======================================================
// utils/secureCookieStore.js
// OS-backed encryption at rest for cookie files.
// Uses Electron safeStorage (DPAPI/Keychain) when inside
// Electron, or Windows DPAPI (ProtectedData) in standalone
// Node on Windows. Never implements custom cryptography.
// Fails safely if OS-backed secure storage is unavailable.
// ======================================================
import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";

const ENVELOPE_HEADER = "COEVAS-ENC-V1:";

let customProvider = null;

/**
 * Allows Electron main process to register electron.safeStorage.
 */
export function setSecureStorageProvider(provider) {
  customProvider = provider;
}

function windowsDpapiProtect(plaintext) {
  const b64In = Buffer.from(String(plaintext), "utf8").toString("base64");
  const psScript = [
    "Add-Type -AssemblyName System.Security;",
    "$bytes = [Convert]::FromBase64String($env:COEVAS_DPAPI_IN);",
    "$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);",
    "[Convert]::ToBase64String($enc)",
  ].join(" ");
  const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", psScript], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
    env: { ...process.env, COEVAS_DPAPI_IN: b64In },
  }).trim();
  return Buffer.from(out, "base64");
}

function windowsDpapiUnprotect(cipherBuffer) {
  const b64In = Buffer.from(cipherBuffer).toString("base64");
  const psScript = [
    "Add-Type -AssemblyName System.Security;",
    "$bytes = [Convert]::FromBase64String($env:COEVAS_DPAPI_IN);",
    "$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);",
    "[System.Text.Encoding]::UTF8.GetString($dec)",
  ].join(" ");
  return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", psScript], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
    env: { ...process.env, COEVAS_DPAPI_IN: b64In },
  });
}

export function isSecureStorageAvailable() {
  if (customProvider) {
    try {
      return Boolean(customProvider.isEncryptionAvailable());
    } catch {
      return false;
    }
  }
  return process.platform === "win32";
}

export function encryptCookiePayload(plaintext) {
  if (customProvider) {
    if (!customProvider.isEncryptionAvailable()) {
      throw new Error("Secure storage unavailable");
    }
    const buf = customProvider.encryptString(String(plaintext));
    return Buffer.concat([Buffer.from(ENVELOPE_HEADER, "utf8"), Buffer.from(buf)]);
  }

  if (process.platform === "win32") {
    const buf = windowsDpapiProtect(String(plaintext));
    return Buffer.concat([Buffer.from(ENVELOPE_HEADER, "utf8"), buf]);
  }

  throw new Error("Secure storage unavailable");
}

export function decryptCookiePayload(rawBuffer) {
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);
  const headerBuf = Buffer.from(ENVELOPE_HEADER, "utf8");
  if (!buf.subarray(0, headerBuf.length).equals(headerBuf)) {
    throw new Error("Unrecognized encrypted cookie envelope");
  }
  const cipherBuf = buf.subarray(headerBuf.length);

  if (customProvider) {
    if (!customProvider.isEncryptionAvailable()) {
      throw new Error("Secure storage unavailable");
    }
    return customProvider.decryptString(cipherBuf);
  }

  if (process.platform === "win32") {
    return windowsDpapiUnprotect(cipherBuf);
  }

  throw new Error("Secure storage unavailable");
}

export function isEncryptedCookieBuffer(rawBuffer) {
  if (!Buffer.isBuffer(rawBuffer)) return false;
  const headerBuf = Buffer.from(ENVELOPE_HEADER, "utf8");
  return rawBuffer.length > headerBuf.length && rawBuffer.subarray(0, headerBuf.length).equals(headerBuf);
}

/**
 * Reads either an encrypted (.enc) cookie file or legacy plaintext (.txt) file.
 */
export function readSecureCookieText(cookiePath) {
  const rawBuf = fs.readFileSync(cookiePath);
  if (isEncryptedCookieBuffer(rawBuf)) {
    return decryptCookiePayload(rawBuf);
  }
  return rawBuf.toString("utf8");
}

/**
 * Writes encrypted cookie data atomically to targetPath.
 */
export function writeSecureCookieFile(targetPath, plaintext) {
  const encryptedBuf = encryptCookiePayload(plaintext);
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpTarget = `${targetPath}.enc.tmp`;
  try {
    fs.writeFileSync(tmpTarget, encryptedBuf, { mode: 0o600 });
    fs.renameSync(tmpTarget, targetPath);
  } catch (err) {
    try { if (fs.existsSync(tmpTarget)) fs.unlinkSync(tmpTarget); } catch {}
    throw err;
  }
}

export function getCookieTempRoot() {
  return path.join(os.tmpdir(), "coevas-cookies");
}

/**
 * Restricts a file or directory on Windows NTFS to the current user only.
 * Uses icacls with shell: false (no command interpolation).
 */
export function restrictWindowsAcl(targetPath) {
  if (process.platform !== "win32") return;
  const user = process.env.USERNAME || os.userInfo().username;
  if (!user) return;
  try {
    execFileSync(
      "icacls",
      [targetPath, "/inheritance:r", "/grant:r", `${user}:(F)`],
      { shell: false, windowsHide: true, timeout: 5000, stdio: "ignore" }
    );
  } catch {
    // Best-effort in restricted environments; caller still uses per-user temp root
  }
}

/**
 * Sweeps stale temporary Netscape cookie files only inside Coevas's own
 * os.tmpdir()/coevas-cookies directory so other users/apps are never touched.
 */
export function cleanupStaleCookieTempFiles() {
  try {
    const cookieTmpRoot = getCookieTempRoot();
    if (!fs.existsSync(cookieTmpRoot)) return;
    for (const entry of fs.readdirSync(cookieTmpRoot, { withFileTypes: true })) {
      const full = path.join(cookieTmpRoot, entry.name);
      try {
        if (entry.isDirectory()) {
          fs.rmSync(full, { recursive: true, force: true });
        } else if (entry.isFile() && entry.name.endsWith(".tmp")) {
          fs.unlinkSync(full);
        }
      } catch {}
    }
  } catch {}
}
