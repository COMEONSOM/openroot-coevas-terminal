// ======================================================
// INSTAGRAM DOWNLOADER — v4
//
// File naming:
//   Single video/reel : username_instagram_YYYYMMDD_postid.mp4
//   Single photo      : username_instagram_YYYY-MM-DD.jpg
//   Multiple (ZIP)    : username_instagram_YYYY-MM-DD.zip
//
// Routing:
//   /p/ /stories/     → gallery-dl → ZIP if >1 file (yt-dlp fallback for video /p/)
//   /reel/ /reels/ /tv/ → yt-dlp (YTDLP_BIN + FFMPEG_BIN) → single file
//   audio mode        → yt-dlp -x → mp3
// ======================================================

import { spawn } from "child_process";
import path from "path";
import fs   from "fs";
import os   from "os";
import { sendLog } from "./utils/logStream.js";
import { YTDLP_BIN, FFMPEG_BIN } from "./utils/binaryManager.js";
import {
  inspectCookieHealth,
  prepareNetscapeCookieFile,
  redactSecrets,
} from "./utils/cookieManager.js";
import { validateDownloadUrl } from "./utils/validateUrl.js";

const INSTAGRAM_HOSTS = ["instagram.com", "www.instagram.com", "instagr.am"];
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MEDIA_EXTS = new Set([
  "jpg", "jpeg", "png", "webp", "gif",
  "mp4", "mkv", "mov", "webm", "m4v", "avi",
  "mp3", "m4a", "aac", "opus",
]);

const RETRYABLE_CATEGORIES = new Set(["RATE_LIMITED", "NETWORK_ERROR"]);
const MAX_RETRIES = 2;

/* ======================================================
   HELPERS
====================================================== */
function todayStr() { return new Date().toISOString().slice(0, 10); }

export function safeName(v) {
  return String(v || "instagram")
    .replace(/^@/, "")
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/[^a-z0-9._-]+/gi, "_")
    .replace(/_+/g, "_")
    .replace(/^[_ .]+|[_ .]+$/g, "")
    .trim() || "instagram";
}

export function sanitizeFilename(name, fallback = "instagram_media.bin") {
  const base = path.basename(String(name || ""));
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^\.+/, "")
    .trim();
  return cleaned || fallback;
}

function uniqueFilePath(dir, filename) {
  const safe = sanitizeFilename(filename);
  const ext = path.extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  let candidate = path.join(dir, safe);
  let counter = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${stem}_${counter}${ext}`);
    counter++;
  }
  return candidate;
}

function buildCarouselFileName(username, ext, index) {
  const suffix = index !== null ? `_${index}` : "";
  return `${safeName(username)}_instagram_${todayStr()}${suffix}.${ext}`;
}

export function normalizeInstagramUrl(rawUrl = "") {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    u.hash = "";
    // Strip tracking query params (igsh, igshid, utm_*) while keeping functional params
    for (const key of [...u.searchParams.keys()]) {
      if (/^(igsh|igshid|utm_)/i.test(key)) u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return trimmed;
  }
}

export function isCarouselUrl(url) {
  const u = String(url || "").toLowerCase();
  return (
    u.includes("instagram.com/p/") ||
    u.includes("instagr.am/p/") ||
    u.includes("instagram.com/stories/")
  );
}

function safeCleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

function isMediaFile(filePath) {
  return MEDIA_EXTS.has(path.extname(filePath).slice(1).toLowerCase());
}

function isValidMediaFile(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size < 256) return false;
    // Reject HTML error pages saved with a media extension
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.alloc(64);
      const bytesRead = fs.readSync(fd, buf, 0, 64, 0);
      const head = buf.subarray(0, bytesRead).toString("utf8").trimStart().toLowerCase();
      if (head.startsWith("<!doctype") || head.startsWith("<html")) return false;
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch {
    return false;
  }
}

function collectMediaFiles(rootDir) {
  const out = [];
  const walk = (dir) => {
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walk(full); continue; }
        if (e.isFile() && !e.name.endsWith(".part") && !e.name.endsWith(".ytdl") && isMediaFile(full)) {
          out.push(full);
        }
      }
    } catch {}
  };
  walk(rootDir);
  return out;
}

/* ======================================================
   ERROR CLASSIFIER
====================================================== */
export function classifyInstagramError(stderr = "", exitCode = 1, cookieHealth = null) {
  const msg = redactSecrets(String(stderr || ""));
  const lower = msg.toLowerCase();

  if (/enospc|no space left on device/i.test(lower)) {
    return {
      category: "DISK_SPACE",
      status: 507,
      message: "Insufficient disk space to complete Instagram download.",
    };
  }

  if (/429|too many requests|please wait a few minutes|rate[- ]?limit/i.test(lower)) {
    const retryAfterMatch = msg.match(/retry[- ]?after[:\s]+(\d+)/i);
    return {
      category: "RATE_LIMITED",
      status: 429,
      retryAfterSec: retryAfterMatch ? Number(retryAfterMatch[1]) : null,
      message: "Instagram temporarily rate-limited requests. Wait a few minutes before retrying.",
    };
  }

  if (
    /login_required|checkpoint_required|challenge_required|you need to log in|cookies.*required|not logged in|http error 401|401 unauthorized|redirect.*login/i.test(lower)
  ) {
    if (!cookieHealth?.exists) {
      return {
        category: "AUTH_REQUIRED",
        status: 401,
        message: "Instagram session unavailable — no shared fbinsta cookies file found. Import cookies in Settings.",
      };
    }
    if (cookieHealth.instagramSessionExpired) {
      return {
        category: "AUTH_REQUIRED",
        status: 401,
        message: "Instagram sessionid cookie has expired. Refresh your Instagram browser session and re-import cookies.",
      };
    }
    if (!cookieHealth.hasInstagramCookies || !cookieHealth.hasInstagramSession) {
      return {
        category: "AUTH_REQUIRED",
        status: 401,
        message: "Instagram authentication required — shared cookie file is missing active Instagram session cookies.",
      };
    }
    return {
      category: "AUTH_REQUIRED",
      status: 401,
      message: "Instagram authentication rejected or requires verification/checkpoint in browser.",
    };
  }

  if (/http error 404|not found|post.*unavailable|video unavailable|private|no media found/i.test(lower)) {
    return {
      category: "MEDIA_UNAVAILABLE",
      status: 404,
      message: "Instagram media is unavailable, deleted, or belongs to a private account.",
    };
  }

  if (/unsupported url|no suitable extractor/i.test(lower)) {
    return {
      category: "UNSUPPORTED_URL",
      status: 400,
      message: "Unsupported Instagram URL format.",
    };
  }

  if (/ffmpeg|ffprobe|postprocess|mux|merge/i.test(lower)) {
    return {
      category: "FFMPEG_ERROR",
      status: 500,
      message: "Media post-processing (FFmpeg) failed.",
    };
  }

  if (/timed out|timeout|econnreset|enotfound|econnrefused|network|socket|ssl|tls/i.test(lower)) {
    return {
      category: "NETWORK_ERROR",
      status: 502,
      message: "Network error while contacting Instagram.",
    };
  }

  if (/unable to extract|extractor|keyerror|jsondecodeerror|empty media response/i.test(lower)) {
    return {
      category: "EXTRACTOR_ERROR",
      status: 502,
      message: "Instagram extractor could not parse this post (platform response may have changed).",
    };
  }

  return {
    category: "DOWNLOAD_FAILED",
    status: 500,
    message: `Instagram download failed (exit ${exitCode}).`,
  };
}

/* ======================================================
   CREATE ZIP
====================================================== */
async function createZip(files, zipPath) {
  const archiver = (await import("archiver")).default;
  await new Promise((resolve, reject) => {
    const output  = fs.createWriteStream(zipPath);
    const archive = archiver("zip", { zlib: { level: 0 } });
    output.on("close", resolve);
    output.on("error", reject);
    archive.on("error", reject);
    archive.pipe(output);
    for (const f of files) archive.file(f, { name: path.basename(f) });
    archive.finalize();
  });
  return zipPath;
}

/* ======================================================
   CLOSE SSE
====================================================== */
function closeSSE(app) {
  if (app.locals.progressRes && !app.locals.progressRes.writableEnded) {
    app.locals.progressRes.write("data: 100\n\n");
    app.locals.progressRes.flush?.();
    app.locals.progressRes.end();
    app.locals.progressRes = null;
  }
  if (app.locals.logRes && !app.locals.logRes.writableEnded) {
    app.locals.logRes.end();
    app.locals.logRes = null;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ======================================================
   RUN PROCESS HELPER
====================================================== */
function runExtractorProcess(bin, args, { app, onStdoutLine }) {
  return new Promise((resolve) => {
    let proc;
    try {
      proc = spawn(bin, args, {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, PYTHONUTF8: "1" },
      });
    } catch (err) {
      return resolve({ code: -1, stderr: err.message, spawnError: err });
    }

    app.locals.currentProc = proc;
    let stderr = "";

    proc.stdout?.on("data", (chunk) => {
      const lines = chunk.toString().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        sendLog(app, line);
        onStdoutLine?.(line);
      }
    });

    proc.stderr?.on("data", (chunk) => {
      const msg = chunk.toString();
      stderr += msg;
      sendLog(app, msg);
    });

    proc.on("error", (err) => {
      app.locals.currentProc = null;
      resolve({ code: -1, stderr: stderr || err.message, spawnError: err });
    });

    proc.on("close", (code) => {
      app.locals.currentProc = null;
      resolve({ code: code ?? 1, stderr, spawnError: null });
    });
  });
}

/* ======================================================
   CAROUSEL / PHOTO POSTS → gallery-dl
====================================================== */
async function runGalleryDlOnce(url, netscapeCookiePath, tmpDir, app, { spawnFn = spawn } = {}) {
  const args = [
    ...(netscapeCookiePath ? ["--cookies", netscapeCookiePath] : []),
    "--user-agent", BROWSER_UA,
    "-o", "extractor.instagram.videos=true",
    "-d", tmpDir,
    "--filename", "{username}_{id}_{num}.{extension}",
    "--",
    url,
  ];

  let detectedUsername = "";
  const downloadedFiles = [];

  const result = await new Promise((resolve) => {
    let proc;
    try {
      proc = spawnFn("gallery-dl", args, {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      return resolve({ code: -1, stderr: err.message, spawnError: err });
    }

    app.locals.currentProc = proc;
    let stderr = "";

    proc.stdout?.on("data", (chunk) => {
      const lines = chunk.toString().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        sendLog(app, line);
        if (fs.existsSync(line) && isMediaFile(line)) {
          downloadedFiles.push(line);
          if (!detectedUsername) {
            const parts = line.split(path.sep);
            const igIdx = parts.indexOf("instagram");
            if (igIdx !== -1 && parts[igIdx + 1]) detectedUsername = parts[igIdx + 1];
          }
        }
      }
    });

    proc.stderr?.on("data", (d) => {
      const msg = d.toString();
      stderr += msg;
      sendLog(app, msg);
    });

    proc.on("error", (err) => {
      app.locals.currentProc = null;
      resolve({ code: -1, stderr: stderr || err.message, spawnError: err });
    });

    proc.on("close", (code) => {
      app.locals.currentProc = null;
      resolve({ code: code ?? 1, stderr, spawnError: null });
    });
  });

  const files = (downloadedFiles.length > 0 ? downloadedFiles : collectMediaFiles(tmpDir))
    .filter(isValidMediaFile);

  return { ...result, files, detectedUsername };
}

/* ======================================================
   REELS / IGTV / VIDEOS → yt-dlp (bundled YTDLP_BIN)
====================================================== */
async function runYtDlpOnce(url, mode, netscapeCookiePath, tmpDir, app, {
  spawnFn = spawn,
  ytdlpBin = YTDLP_BIN,
  ffmpegBin = FFMPEG_BIN,
} = {}) {
  const outputTemplate = path.join(
    tmpDir,
    "%(uploader)s_instagram_%(upload_date)s_%(id)s.%(ext)s"
  );

  const baseArgs = [
    "--no-config",
    "--no-playlist",
    "--restrict-filenames",
    "--newline",
    "--no-warnings",
    "--socket-timeout", "30",
    "--user-agent", BROWSER_UA,
    "--add-header", "Referer:https://www.instagram.com/",
    ...(ffmpegBin ? ["--ffmpeg-location", ffmpegBin] : []),
    ...(netscapeCookiePath ? ["--cookies", netscapeCookiePath] : []),
    "-o", outputTemplate,
  ];

  const args = mode === "audio"
    ? [...baseArgs, "-f", "ba/b/best", "-x", "--audio-format", "mp3", "--audio-quality", "0", "--", url]
    : [...baseArgs, "-f", "bv*+ba/b/best", "--merge-output-format", "mp4", "--", url];

  const result = await new Promise((resolve) => {
    let proc;
    try {
      proc = spawnFn(ytdlpBin, args, {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, PYTHONUTF8: "1" },
      });
    } catch (err) {
      return resolve({ code: -1, stderr: err.message, spawnError: err });
    }

    app.locals.currentProc = proc;
    let stderr = "";

    proc.stdout?.on("data", (d) => {
      const text = d.toString();
      sendLog(app, text);
      const m = text.match(/(\d{1,3}(?:\.\d+)?)%/);
      if (m && app.locals.progressRes && !app.locals.progressRes.writableEnded) {
        app.locals.progressRes.write(`data: ${m[1]}\n\n`);
        app.locals.progressRes.flush?.();
      }
    });

    proc.stderr?.on("data", (d) => {
      const msg = d.toString();
      stderr += msg;
      sendLog(app, msg);
    });

    proc.on("error", (err) => {
      app.locals.currentProc = null;
      resolve({ code: -1, stderr: stderr || err.message, spawnError: err });
    });

    proc.on("close", (code) => {
      app.locals.currentProc = null;
      resolve({ code: code ?? 1, stderr, spawnError: null });
    });
  });

  const files = collectMediaFiles(tmpDir).filter(isValidMediaFile);
  return { ...result, files };
}

/* ======================================================
   MAIN EXPORT
====================================================== */
export async function downloadInstagram({ url, mode = "video" }, res, app, cookiesPath, deps = {}) {
  app.locals.cancelRequested = false;

  const cleanUrl = normalizeInstagramUrl(url);
  if (!validateDownloadUrl(cleanUrl, INSTAGRAM_HOSTS)) {
    return res.status(400).json({ ok: false, error: "Unsupported Instagram URL" });
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "ig-"));
  const cookieHealth = inspectCookieHealth(cookiesPath);

  if (!cookieHealth.exists) {
    sendLog(app, "Instagram: no shared fbinsta cookie file found — public content only");
  } else {
    sendLog(app, `Instagram: cookie format=${cookieHealth.format}, igSession=${cookieHealth.hasInstagramSession ? "present" : "missing"}`);
    for (const issue of cookieHealth.issues) sendLog(app, `Instagram cookie note: ${issue}`);
  }

  const preparedCookies = prepareNetscapeCookieFile(cookiesPath, workDir);
  const netscapeCookiePath = preparedCookies.path;

  const carouselMode = isCarouselUrl(cleanUrl) && mode !== "audio";
  let lastClassified = null;
  let files = [];
  let detectedUsername = "";

  try {
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (app.locals.cancelRequested) {
        safeCleanup(workDir);
        return;
      }

      if (attempt > 0) {
        const waitMs = lastClassified?.retryAfterSec
          ? Math.min(lastClassified.retryAfterSec * 1000, 15000)
          : 2000 * Math.pow(2, attempt - 1);
        sendLog(app, `Instagram: retrying (${attempt}/${MAX_RETRIES}) after ${Math.round(waitMs / 1000)}s…`);
        await sleep(waitMs);
        if (app.locals.cancelRequested) {
          safeCleanup(workDir);
          return;
        }
      }

      if (carouselMode) {
        sendLog(app, "Instagram: carousel/photo → gallery-dl");
        const gRes = await runGalleryDlOnce(cleanUrl, netscapeCookiePath, workDir, app, deps);
        files = gRes.files;
        detectedUsername = gRes.detectedUsername;

        if (files.length > 0) break;

        lastClassified = classifyInstagramError(gRes.stderr, gRes.code, cookieHealth);
        // Fallback to yt-dlp if gallery-dl binary is missing or couldn't extract a video /p/ post
        if (gRes.spawnError || lastClassified.category === "EXTRACTOR_ERROR" || lastClassified.category === "DOWNLOAD_FAILED") {
          sendLog(app, "Instagram: gallery-dl returned no media — trying yt-dlp fallback…");
          const yRes = await runYtDlpOnce(cleanUrl, mode, netscapeCookiePath, workDir, app, deps);
          files = yRes.files;
          if (files.length > 0) break;
          lastClassified = classifyInstagramError(yRes.stderr || gRes.stderr, yRes.code, cookieHealth);
        }
      } else {
        sendLog(app, mode === "audio"
          ? "Instagram: extracting audio (yt-dlp)…"
          : "Instagram: downloading reel/video (yt-dlp)…"
        );
        const yRes = await runYtDlpOnce(cleanUrl, mode, netscapeCookiePath, workDir, app, deps);
        files = yRes.files;
        if (files.length > 0) break;
        lastClassified = classifyInstagramError(yRes.stderr, yRes.code, cookieHealth);
      }

      if (!RETRYABLE_CATEGORIES.has(lastClassified.category)) break;
    }

    if (app.locals.cancelRequested) {
      safeCleanup(workDir);
      return;
    }

    closeSSE(app);

    if (files.length === 0) {
      safeCleanup(workDir);
      const errInfo = lastClassified || { status: 500, message: "Instagram download failed" };
      sendLog(app, errInfo.message);
      if (!res.headersSent) {
        return res.status(errInfo.status).json({ ok: false, error: errInfo.message, category: errInfo.category });
      }
      return;
    }

    // Rename gallery-dl files to consistent naming scheme
    const finalFiles = carouselMode
      ? files.map((f, i) => {
          const ext = path.extname(f).slice(1).toLowerCase() || "jpg";
          const targetName = files.length === 1
            ? buildCarouselFileName(detectedUsername || "instagram", ext, null)
            : buildCarouselFileName(detectedUsername || "instagram", ext, i + 1);
          const targetPath = uniqueFilePath(path.dirname(f), targetName);
          try { fs.renameSync(f, targetPath); return targetPath; }
          catch { return f; }
        })
      : files;

    if (finalFiles.length === 1) {
      const outName = sanitizeFilename(path.basename(finalFiles[0]), "instagram_media.mp4");
      sendLog(app, `→ ${outName}`);
      return res.download(finalFiles[0], outName, () => safeCleanup(workDir));
    }

    const firstFile = path.basename(finalFiles[0]);
    const userFromFile = detectedUsername || firstFile.split("_instagram_")[0] || "instagram";
    const zipName = sanitizeFilename(`${safeName(userFromFile)}_instagram_${todayStr()}.zip`, "instagram_media.zip");
    const zipPath = uniqueFilePath(workDir, zipName);
    sendLog(app, `${finalFiles.length} files → ZIP: ${zipName}`);

    await createZip(finalFiles, zipPath);
    return res.download(zipPath, zipName, (err) => {
      if (err) console.warn("ZIP download error:", err.message);
      safeCleanup(workDir);
    });
  } catch (err) {
    closeSSE(app);
    safeCleanup(workDir);
    const safeMsg = redactSecrets(err?.message || "Instagram download failed");
    sendLog(app, `Instagram error: ${safeMsg}`);
    if (!res.headersSent) {
      return res.status(500).json({ ok: false, error: safeMsg });
    }
  }
}
