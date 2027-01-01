// youtube.js — Never-Fail Adaptive Media Extraction Engine
import path from "path";
import os   from "os";
import fs   from "fs";
import { spawnYtDlp } from "./utils/runYtDlp.js";
import { sendLog }     from "./utils/logStream.js";



/* ======================================================
   STRATEGY CONSTANTS
====================================================== */
const DEFAULT_CLIENT = "default";
const CLIENTS = ["default", "web", "tv", "android"];
const TRANSIENT_NETWORK_ERRORS = new Set(["NETWORK_ERROR", "RATE_LIMITED"]);
const RECOVERABLE_ERRORS = new Set(["HTTP_403", "NETWORK_ERROR", "RATE_LIMITED", "EXTRACTION_FAILED", "GENERIC_FAILURE", "UNKNOWN"]);

export function sanitizeDiagnosticUrl(rawUrl = "") {
  try {
    const u = new URL(String(rawUrl));
    const v = u.searchParams.get("v");
    return v ? `${u.origin}${u.pathname}?v=${v}` : `${u.origin}${u.pathname}`;
  } catch {
    return "[redacted-url]";
  }
}

export function mapYouTubeErrorCategory(type = "UNKNOWN") {
  switch (type) {
    case "HTTP_403":
      return "HTTP_403_ACCESS_DENIED";
    case "MEDIA_URL_EXPIRED":
      return "MEDIA_URL_EXPIRED";
    case "FORMAT_NOT_FOUND":
    case "FORMAT_UNAVAILABLE":
    case "QUALITY_MISMATCH":
      return "FORMAT_NOT_FOUND";
    case "FORMAT_NOT_DOWNLOADABLE":
      return "FORMAT_NOT_DOWNLOADABLE";
    case "NO_COMPATIBLE_AUDIO":
      return "NO_COMPATIBLE_AUDIO";
    case "AUTH_REQUIRED":
      return "YOUTUBE_PERMISSION_REQUIRED";
    case "RATE_LIMITED":
      return "YOUTUBE_RATE_LIMITED";
    case "NETWORK_ERROR":
      return "YOUTUBE_NETWORK_ERROR";
    case "FFMPEG_ERROR":
      return "YOUTUBE_FFMPEG_ERROR";
    case "EXTRACTION_FAILED":
      return "EXTRACTION_FAILED";
    case "VIDEO_UNAVAILABLE":
      return "YOUTUBE_VIDEO_UNAVAILABLE";
    default:
      return "YOUTUBE_DOWNLOAD_FAILED";
  }
}


// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// FIX #1 — buildFormatTiers now accepts allowAV1
//
// When allowAV1 = false → every video filter gets
// [vcodec!^=av01] so yt-dlp CANNOT pick AV1 even if it
// is the only format available at that resolution.
//
// When allowAV1 = true → no codec filter, yt-dlp picks
// freely (AV1 > VP9 > H.264 by bitrate efficiency).
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
export function buildFormatTiers(height, allowAV1 = true, forceH264 = false, bestQuality = false, targetFps = null, selectedFormatId = null, selectedAudioFormatId = null) {
  const validId = (v) => v && /^[a-zA-Z0-9._-]+$/.test(String(v));
  if (validId(selectedFormatId)) {
    if (validId(selectedAudioFormatId)) {
      return [`${selectedFormatId}+${selectedAudioFormatId}/${selectedFormatId}+ba/${selectedFormatId}`];
    }
    return [`${selectedFormatId}+ba/${selectedFormatId}+ba*/${selectedFormatId}`];
  }
  const noAV1 = allowAV1 ? "" : "[vcodec!^=av01]";
  const codec = forceH264 ? "[vcodec^=avc1]" : noAV1;
  const resolution = bestQuality ? `[height>=${height}]` : `[height=${height}]`;
  const fpsVal = targetFps !== null && targetFps !== undefined && targetFps !== "best"
    ? Number(targetFps)
    : null;
  const fpsFilter = fpsVal && Number.isFinite(fpsVal) && fpsVal > 0 ? `[fps=${fpsVal}]` : "";
  // Both split-stream and progressive fallbacks retain the same resolution,
  // FPS, and codec constraints. No selector is allowed to escape the chosen tier.
  return [`bv*${resolution}${fpsFilter}${codec}+ba/b${resolution}${fpsFilter}${codec}`];
}



/* ======================================================
   ERROR CLASSIFIER
====================================================== */
export function classifyError(stderr = "", code) {
  if (/HTTP\s+Error\s+403|HTTP\s+403|403\s+Forbidden/i.test(stderr)) return "HTTP_403";
  if (stderr.includes("Requested format is not available")) return "FORMAT_UNAVAILABLE";
  if (stderr.includes("Sign in to confirm") ||
      stderr.includes("age-restricted") ||
      stderr.includes("confirm you're not a bot"))            return "AUTH_REQUIRED";
  if (stderr.includes("Private video") ||
      stderr.includes("Video unavailable") ||
      stderr.includes("removed"))                           return "VIDEO_UNAVAILABLE";
  if (stderr.includes("HTTP Error 429") ||
      stderr.includes("Too Many Requests"))                 return "RATE_LIMITED";
  if (/timed out|ECONNRESET|ENOTFOUND|EAI_AGAIN|Connection reset|Remote end closed|Unable to download webpage/i.test(stderr)) {
    return "NETWORK_ERROR";
  }
  if (/ffmpeg|ffprobe|Postprocessing|Merger/i.test(stderr)) return "FFMPEG_ERROR";
  if (stderr.includes("Unable to extract") ||
      stderr.includes("extraction"))                        return "EXTRACTION_FAILED";
  if (code === 1)                                           return "GENERIC_FAILURE";
  return "UNKNOWN";
}



/* ======================================================
   FILE UTILITIES
====================================================== */
function collectOutputFiles(tmpDir) {
  try {
    return fs.readdirSync(tmpDir)
      .filter(f => !f.endsWith(".part") && !f.endsWith(".ytdl"))
      .map(f => path.join(tmpDir, f))
      .filter(f => fs.statSync(f).isFile())
      .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
  } catch {
    return [];
  }
}

function pickBestFile(files, isAudio) {
  if (isAudio) {
    return files.find(f => f.endsWith(".mp3")) ||
           files.find(f => f.endsWith(".m4a")) ||
           files[0] || null;
  }
  return files.find(f => f.endsWith(".mp4"))  ||
         files.find(f => f.endsWith(".webm")) ||
         files[0] || null;
}

function isValidFile(file) {
  try {
    return !!file && fs.existsSync(file) && fs.statSync(file).size > 1024;
  } catch {
    return false;
  }
}



/* ======================================================
   CORE SPAWNER
====================================================== */
export function outputHeight(file) {
  const matches = [...path.basename(file).matchAll(/\[(\d{2,5})x(\d{2,5})\]/g)];
  return matches.length ? Number(matches[matches.length - 1][2]) : null;
}

export function validateOutputResolution(file, { minHeight = null, exactHeight = null } = {}) {
  const height = outputHeight(file);
  if (minHeight && (!height || height < minHeight)) return { valid: false, height };
  if (exactHeight && height !== exactHeight) return { valid: false, height };
  return { valid: true, height };
}

export function spawnAttempt({ client, formatStr, extraArgs = [], url, tmpDir, attemptDir = tmpDir,
  app, isAudio, useCookies = true, noContinue = false, minHeight = null, exactHeight = null,
  spawnProcess = spawnYtDlp }) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(attemptDir, { recursive: true });
    const outTmpl = isAudio
      ? path.join(attemptDir, "%(title).80s [%(id)s].%(ext)s")
      : path.join(attemptDir, "%(title).80s [%(resolution)s] [%(format_id)s] [%(id)s].%(ext)s");

    const args = [
      "--newline", "--progress",
      "--no-playlist", "--no-config",
      "-f", formatStr,
      "--merge-output-format", "mp4",
      "-o", outTmpl,
      ...(noContinue ? ["--no-continue"] : []),
      ...extraArgs,
      url
    ];

    let stderr  = "";
    let settled = false;
    let stage = "metadata";
    let formatId = null;
    let protocol = null;

    const proc = spawnProcess(client, args, { useCookies, cookieTempDir: attemptDir });
    if (!proc) return reject({ type: "SPAWN_FAILED", message: "Failed to spawn yt-dlp", stage });

    app.locals.currentProc = proc;

    proc.stdout.on("data", chunk => {
      chunk.toString().split("\n").filter(Boolean).forEach(line => {
        if (/Downloading m3u8/i.test(line)) protocol = "m3u8";
        const fmtMatch = line.match(/Downloading\s+\d+\s+format\(s\):\s*(\S+)/i);
        if (fmtMatch) {
          formatId = fmtMatch[1];
          stage = "transfer";
          if (!protocol) protocol = "https";
        } else if (/\[download\]/i.test(line)) {
          stage = "transfer";
        } else if (/\[(Merger|ExtractAudio|ffmpeg)\]/i.test(line)) {
          stage = "postprocess";
        }
        sendLog(app, line);
        const m = line.match(/\[download\]\s+([\d.]+)%/);
        if (m) {
          const pr = app.locals.progressRes;
          if (pr && !pr.writableEnded) {
            pr.write(`data: ${parseFloat(m[1])}\n\n`);
            if (typeof pr.flush === "function") pr.flush();
          }
        }
      });
    });

    proc.stderr.on("data", chunk => {
      chunk.toString().split("\n").filter(Boolean).forEach(line => {
        if (
          line.includes("frame=")     || line.includes("fps=")   ||
          line.includes("time=")      || line.includes("bitrate=") ||
          line.includes("speed=")     || line.includes("Deno")   ||
          line.includes("nsig")       || line.includes("EJS")    ||
          line.includes("Extracting") || line.includes("JS player")
        ) return;
        stderr += line + "\n";
        sendLog(app, `⚠ ${line}`);
      });
    });

    proc.on("error", err => reject({ type: "SPAWN_FAILED", message: err.message }));

    proc.on("close", code => {
      if (settled) return;
      settled = true;
      app.locals.currentProc = null;

      if (app.locals.cancelRequested) return reject({ type: "CANCELLED" });

      const file = pickBestFile(collectOutputFiles(attemptDir), isAudio);
      if (isValidFile(file)) {
        if (!isAudio) {
          const result = validateOutputResolution(file, { minHeight, exactHeight });
          if (!result.valid) {
            return reject({ type: "QUALITY_MISMATCH", message: `Output ${result.height || "unknown"}p does not meet the selected resolution` });
          }
        }
        return resolve(file);
      }

      const errType = classifyError(stderr, code);
      reject({
        type: errType,
        category: mapYouTubeErrorCategory(errType),
        stage,
        formatId,
        protocol,
        httpStatus: errType === "HTTP_403" ? 403 : errType === "RATE_LIMITED" ? 429 : null,
        message: stderr.slice(0, 300),
        code,
      });
    });
  });
}



/* ======================================================
   VIDEO STRATEGY ENGINE
   FIX #2 — allowAV1 accepted and passed to buildFormatTiers
====================================================== */
export async function runVideoStrategies({ url, targetHeight, bestQuality, forceH264,
  allowAV1, targetFps = null, selectedFormatId = null, selectedAudioFormatId = null,
  selectedProtocol = null, selectedVideoCodec = null, selectedAudioCodec = null, extractionSnapshotId = null,
  playerClient = DEFAULT_CLIENT, useCookies = true, tmpDir, app,
  attempt = spawnAttempt, retryDelayMs = 1500 }) {
  if (!Number.isInteger(targetHeight) || targetHeight <= 0) {
    return { failure: true, type: "QUALITY_UNKNOWN", category: "FORMAT_NOT_FOUND" };
  }

  const fpsSuffix = targetFps && Number.isFinite(Number(targetFps)) ? ` @ ${targetFps} FPS` : "";
  const label = (bestQuality ? `Best (minimum ${targetHeight}p)` : `${targetHeight}p`) + fpsSuffix;
  const formatStr = buildFormatTiers(targetHeight, allowAV1, forceH264, bestQuality, targetFps, selectedFormatId, selectedAudioFormatId)[0];
  const initialClient = playerClient || DEFAULT_CLIENT;
  let lastError = { type: "UNKNOWN" };
  let refreshedMetadata = false;

  const buildDiag = (errObj, clientUsed, retryAttempt, refreshed) => ({
    client: clientUsed,
    quality: label,
    formatStr,
    stage: errObj?.stage || "unknown",
    formatId: errObj?.formatId || (selectedFormatId ? (selectedAudioFormatId ? `${selectedFormatId}+${selectedAudioFormatId}` : selectedFormatId) : null),
    selectedVideoFormatId: selectedFormatId || null,
    selectedAudioFormatId: selectedAudioFormatId || null,
    fps: targetFps || null,
    videoCodec: selectedVideoCodec || null,
    audioCodec: selectedAudioCodec || null,
    protocol: errObj?.protocol || selectedProtocol || null,
    extractionSnapshotId: extractionSnapshotId || null,
    httpStatus: errObj?.httpStatus || null,
    retryAttempt,
    refreshedMetadata: refreshed,
    url: sanitizeDiagnosticUrl(url),
  });

  const runOne = async ({ client, attemptDir, noContinue, attemptLabel }) => {
    sendLog(app, `Trying [${client}] ${label} (${attemptLabel}) | -f "${formatStr}"`);
    return attempt({
      client, formatStr, url, tmpDir, attemptDir,
      app, isAudio: false, useCookies, noContinue,
      minHeight: targetHeight, exactHeight: bestQuality ? null : targetHeight,
    });
  };

  // Attempt 1: Initial download using probed/default client
  if (app.locals.cancelRequested) return null;
  try {
    const file = await runOne({ client: initialClient, attemptDir: tmpDir, noContinue: false, attemptLabel: "initial" });
    if (isValidFile(file)) {
      sendLog(app, `Success: [${initialClient}] ${label} | -f "${formatStr}"`);
      return file;
    }
  } catch (err) {
    lastError = err || lastError;
    if (err.type === "CANCELLED") return null;
    if (err.type === "VIDEO_UNAVAILABLE") return "VIDEO_UNAVAILABLE";
    if (!RECOVERABLE_ERRORS.has(err.type)) {
      if (err.type === "AUTH_REQUIRED") sendLog(app, "Login required — check the configured YouTube cookies");
      return {
        failure: true,
        type: err.type || "UNKNOWN",
        category: mapYouTubeErrorCategory(err.type),
        diagnostics: buildDiag(err, initialClient, 1, false),
      };
    }

    sendLog(app, `↩ [${initialClient}] initial → ${err.type || "UNKNOWN"}`);

    // HTTP 403 policy: never resume a 403-tainted .part file or loop identically on the same client.
    // Allow at most 1 clean fresh-restart using yt-dlp's maintained default client, then stop if still 403.
    if (err.type === "HTTP_403") {
      if (app.locals.cancelRequested) return null;
      refreshedMetadata = true;
      const refreshClient = DEFAULT_CLIENT;
      try {
        const file = await runOne({
          client: refreshClient,
          attemptDir: path.join(tmpDir, "fresh-restart"),
          noContinue: true,
          attemptLabel: "fresh metadata refresh",
        });
        if (isValidFile(file)) {
          sendLog(app, `Success: [${refreshClient}] ${label} | -f "${formatStr}"`);
          return file;
        }
      } catch (refreshErr) {
        lastError = refreshErr || lastError;
        if (refreshErr.type === "CANCELLED") return null;
        if (refreshErr.type === "VIDEO_UNAVAILABLE") return "VIDEO_UNAVAILABLE";
        sendLog(app, `↩ [${refreshClient}] fresh metadata refresh → ${refreshErr.type || "UNKNOWN"}`);
      }

      const finalType = lastError.type || "HTTP_403";
      return {
        failure: true,
        type: finalType,
        category: mapYouTubeErrorCategory(finalType),
        diagnostics: buildDiag({ ...lastError, httpStatus: lastError.httpStatus || 403, stage: lastError.stage || err.stage || "transfer" }, refreshClient, 2, true),
      };
    }
  }

  // Transient network / rate-limit bounded retries with exponential backoff
  const transientAttempts = [
    { attemptDir: tmpDir, noContinue: false, label: "resume", delay: retryDelayMs },
    { attemptDir: path.join(tmpDir, "fresh-restart"), noContinue: true, label: "fresh restart", delay: retryDelayMs * 2 },
  ];

  for (let i = 0; i < transientAttempts.length; i++) {
    if (app.locals.cancelRequested) return null;
    const step = transientAttempts[i];
    if (step.delay > 0 && (TRANSIENT_NETWORK_ERRORS.has(lastError.type) || lastError.type === "RATE_LIMITED")) {
      sendLog(app, `Waiting ${Math.round(step.delay / 1000)}s before ${step.label}…`);
      await sleep(step.delay);
    }
    if (app.locals.cancelRequested) return null;
    try {
      const file = await runOne({ client: initialClient, attemptDir: step.attemptDir, noContinue: step.noContinue, attemptLabel: step.label });
      if (isValidFile(file)) {
        sendLog(app, `Success: [${initialClient}] ${label} | -f "${formatStr}"`);
        return file;
      }
    } catch (err) {
      lastError = err || lastError;
      if (err.type === "CANCELLED") return null;
      if (err.type === "VIDEO_UNAVAILABLE") return "VIDEO_UNAVAILABLE";
      sendLog(app, `↩ [${initialClient}] ${step.label} → ${err.type || "UNKNOWN"}`);
      if (!RECOVERABLE_ERRORS.has(err.type)) break;
      if (err.type === "HTTP_403") break;
    }
  }

  const finalType = lastError.type || "UNKNOWN";
  return {
    failure: true,
    type: finalType,
    category: mapYouTubeErrorCategory(finalType),
    diagnostics: buildDiag(lastError, initialClient, 3, refreshedMetadata),
  };
}


/* ======================================================
   AUDIO STRATEGY ENGINE (unchanged)
====================================================== */
async function runAudioStrategies({ url, tmpDir, app }) {
  const audioFormats = ["ba", "ba/b", "b"];

  for (const client of CLIENTS) {
    if (app.locals.cancelRequested) return null;

    for (const formatStr of audioFormats) {
      if (app.locals.cancelRequested) return null;

      sendLog(app, `Trying audio [${client}] | -f "${formatStr}"`);

      try {
        const file = await spawnAttempt({
          client, formatStr,
          extraArgs: ["-x", "--audio-format", "mp3", "--audio-quality", "0"],
          url, tmpDir, app, isAudio: true
        });

        if (isValidFile(file)) {
          sendLog(app, `Audio success: [${client}] -f "${formatStr}"`);
          return file;
        }
      } catch (err) {
        if (err.type === "CANCELLED")         return null;
        if (err.type === "VIDEO_UNAVAILABLE") return "VIDEO_UNAVAILABLE";
        if (err.type === "RATE_LIMITED") {
          sendLog(app, "Rate limited — waiting 3s...");
          await sleep(3000);
        }
        sendLog(app, `↩ Audio [${client}] "${formatStr}" → ${err.type}`);
      }
    }
    sendLog(app, `⟶ Audio [${client}] exhausted — trying next client`);
  }

  return null;
}



/* ======================================================
   MAIN EXPORT
====================================================== */
export async function downloadYouTube({
  url, quality, fps = null, selectedFormatId = null, selectedAudioFormatId = null,
  selectedProtocol = null, selectedVideoCodec = null, selectedAudioCodec = null, extractionSnapshotId = null,
  allowAV1, mode, bestHeight, playerClient, useCookies,
}, res, app) {
  const isAudio = mode === "audio";
  const isBest = !isAudio && (!quality || quality === "best");
  const forceH264 = String(quality).startsWith("h264-");
  let targetHeight = null;
  if (isBest) {
    const parsed = Number(bestHeight);
    if (Number.isInteger(parsed) && parsed > 0) targetHeight = parsed;
  } else if (!isAudio) {
    const parsed = parseInt(String(quality).replace("h264-", ""), 10);
    if (Number.isInteger(parsed) && parsed > 0) targetHeight = parsed;
  }

  if (!isAudio && !targetHeight) {
    return res.status(422).json({
      ok: false,
      error: "Could not verify the highest available resolution for this codec preference. Reanalyze the video and try again.",
    });
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-"));
  app.locals.cancelRequested = false;
  sendLog(app, `▶ Starting YouTube ${isAudio ? "audio" : "video"} download`);
  sendLog(app, `Target: ${isAudio ? "Audio" : isBest ? `Best (minimum ${targetHeight}p)` : `${targetHeight}p`} | AV1: ${allowAV1 ? "allowed" : "blocked"}`);

  let resultFile = null;
  if (isAudio) {
    resultFile = await runAudioStrategies({ url, tmpDir, app });
  } else {
    resultFile = await runVideoStrategies({
      url, targetHeight, bestQuality: isBest, forceH264,
      allowAV1: forceH264 ? false : !!allowAV1,
      targetFps: fps, selectedFormatId, selectedAudioFormatId,
      selectedProtocol, selectedVideoCodec, selectedAudioCodec, extractionSnapshotId,
      playerClient, useCookies: useCookies !== false, tmpDir, app,
    });
  }

  if (app.locals.cancelRequested) {
    sendLog(app, "Download cancelled");
    safeCleanup(tmpDir);
    return;
  }

  if (resultFile === "VIDEO_UNAVAILABLE") {
    sendLog(app, "Video unavailable or removed");
    safeCleanup(tmpDir);
    finishProgress(app);
    if (!res.headersSent) return res.status(404).json({ ok: false, error: "Video unavailable or removed" });
    return;
  }

  if (resultFile?.failure) {
    safeCleanup(tmpDir);
    finishProgress(app);
    const diag = resultFile.diagnostics;
    if (diag) {
      sendLog(
        app,
        `[Diagnostics] category=${resultFile.category || "UNKNOWN"} client=${diag.client} stage=${diag.stage} format=${diag.formatId || "not_reported"} videoId=${diag.selectedVideoFormatId || "none"} audioId=${diag.selectedAudioFormatId || "none"} fps=${diag.fps || "none"} protocol=${diag.protocol || "unknown"} snapshot=${diag.extractionSnapshotId || "none"} attempt=${diag.retryAttempt} refreshed=${diag.refreshedMetadata}`
      );
    }
    const error = resultFile.type === "HTTP_403"
      ? `YouTube denied access to the ${isBest ? `Best quality (minimum ${targetHeight}p)` : `${targetHeight}p`} stream (HTTP 403 / ${resultFile.category || "YOUTUBE_ACCESS_RESTRICTED"}). No lower-resolution file was substituted. Try refreshing cookies in Settings or selecting a lower resolution.`
      : resultFile.type === "AUTH_REQUIRED"
        ? "YouTube requires sign-in or authorization for this video (YOUTUBE_PERMISSION_REQUIRED). Update YouTube cookies in Settings if you are authorized to access it."
        : `The selected ${isBest ? `Best quality (minimum ${targetHeight}p)` : `${targetHeight}p`} stream could not be downloaded (${resultFile.category || resultFile.type || "unknown error"}). No lower-resolution file was substituted.`;
    sendLog(app, error);
    if (!res.headersSent) return res.status(502).json({ ok: false, error, category: resultFile.category || null });
    return;
  }

  if (isValidFile(resultFile)) {
    finishProgress(app);
    return streamFile(resultFile, tmpDir, isAudio, res, app);
  }

  safeCleanup(tmpDir);
  finishProgress(app);
  const error = "The selected video quality could not be downloaded. No lower-resolution file was substituted.";
  sendLog(app, error);
  if (!res.headersSent) return res.status(502).json({ ok: false, error });
}


/* ======================================================
   HELPERS
====================================================== */
function streamFile(file, tmpDir, isAudio, res, app) {
  const fileName = path.basename(file);
  const fileSize = fs.statSync(file).size;
  const ext      = path.extname(file).toLowerCase();
  const mimeType = isAudio
    ? "audio/mpeg"
    : ext === ".webm" ? "video/webm" : "video/mp4";

  sendLog(app, `Streaming: ${fileName} (${(fileSize / 1024 / 1024).toFixed(2)} MB)`);

  if (res.headersSent) { safeCleanup(tmpDir); return; }

  res.setHeader("Content-Type",        mimeType);
  res.setHeader("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
  res.setHeader("Content-Length",      fileSize);
  res.setHeader("Cache-Control",       "no-store");

  const stream = fs.createReadStream(file);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
  res.on("finish", () => {
    safeCleanup(tmpDir);
    sendLog(app, "Cleaned up temp files");
  });
}

function safeCleanup(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

function finishProgress(app) {
  const pr = app.locals.progressRes;
  if (pr && !pr.writableEnded) {
    pr.write("data: 100\n\n");
    if (typeof pr.flush === "function") pr.flush();
    pr.end();
    app.locals.progressRes = null;
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
