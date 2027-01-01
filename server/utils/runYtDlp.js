// utils/runYtDlp.js
import { spawn }                from "child_process";
import { existsSync, mkdirSync } from "fs";
import path                     from "path";
import os                       from "os";
import { fileURLToPath }        from "url";
import { YTDLP_BIN, FFMPEG_BIN } from "./binaryManager.js";
import { prepareNetscapeCookieFile } from "./cookieManager.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

/* ======================================================
   COOKIES
   Prefer Electron's user-data cookie file, with the legacy
   ~/.coevas location retained for existing installations.
   Cookies remain optional.
====================================================== */
const COOKIE_PATHS = [
  process.env.COEVAS_USER_DATA && path.join(process.env.COEVAS_USER_DATA, "cookies_youtube.enc"),
  process.env.COEVAS_USER_DATA && path.join(process.env.COEVAS_USER_DATA, "cookies_youtube.txt"),
  path.join(os.homedir(), ".coevas", "cookies_youtube.enc"),
  path.join(os.homedir(), ".coevas", "cookies_youtube.txt"),
].filter(Boolean);

function getCookieArgs(preferredPath = null, tempDir = null) {
  const candidates = preferredPath
    ? [preferredPath, ...COOKIE_PATHS]
    : COOKIE_PATHS;
  const cookiePath = [...new Set(candidates)].find(candidate => existsSync(candidate));
  if (cookiePath) {
    const prep = prepareNetscapeCookieFile(cookiePath, tempDir);
    if (prep.path) {
      console.log("[Cookies] Using configured YouTube cookie file");
      return ["--cookies", prep.path];
    }
  }
  console.log("[Cookies] No cookies file — proceeding without");
  return [];
}

/* ======================================================
   BASE ARGS — used for all downloads
====================================================== */
const BASE = [
  "--no-config",
  "--no-playlist",
  "--no-warnings",
  "--no-check-formats",
  "--socket-timeout",       "30",
  "--extractor-retries",    "5",
  "--retry-sleep",          "linear=1::3",
  "--retries",              "3",
  "--fragment-retries",     "5",
  "--concurrent-fragments", "3",
];

/* ======================================================
   BASE PROBE ARGS — minimal, for -J info extraction only
====================================================== */
const BASE_PROBE = [
  "--no-config",
  "--no-playlist",
  "--no-warnings",
  "--no-check-formats",
  "--ignore-errors",
  "--socket-timeout", "30",
];

const STRIP = new Set([
  "--no-config",
  "--no-playlist",
  "--no-warnings",
  "--no-check-formats",
  "--ignore-errors",
  "--extractor-retries",
  "--retry-sleep",
  "--retries",
  "--fragment-retries",
  "--concurrent-fragments",
]);

/* ======================================================
   SPAWN ENV
====================================================== */
const SPAWN_ENV = { ...process.env, PYTHONUTF8: "1" };

/* ======================================================
   STARTUP CHECK
====================================================== */
const check = spawn(YTDLP_BIN, ["--version"], {
  stdio: ["ignore", "pipe", "pipe"],
  env: SPAWN_ENV
});
check.stdout.on("data", d => console.log("[yt-dlp]", d.toString().trim()));
check.stderr.on("data", d => console.warn("[yt-dlp WARN]", d.toString().trim()));
check.on("error", e  => console.error("[yt-dlp ERROR] Binary not found:", e.message));

/* ======================================================
   CORE DOWNLOAD SPAWNER
====================================================== */
export function spawnYtDlp(client = "default", userArgs = [], opts = {}) {
  const { useCookies = true, cookiePath = null, cookieTempDir = null, ...spawnOpts } = opts;
  const clientArgs = client && client !== "default"
    ? ["--extractor-args", `youtube:player_client=${client}`]
    : [];
  const args = [
    ...BASE,
    ...clientArgs,
    ...(useCookies ? getCookieArgs(cookiePath, cookieTempDir) : []),
    "--ffmpeg-location", FFMPEG_BIN,
    ...userArgs.filter(a => !STRIP.has(a)),
  ];

  console.log(`[yt-dlp] client=${client || "default"} | bin=${YTDLP_BIN}`);
  return spawn(YTDLP_BIN, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env:   SPAWN_ENV,
    ...spawnOpts,
  });
}

/* ======================================================
   INFO PROBE SPAWNER — with cookies
====================================================== */
export function spawnYtDlpProbe(client = "default", userArgs = [], opts = {}) {
  const { useCookies = true, cookiePath = null, cookieTempDir = null, ...spawnOpts } = opts;
  const clientArgs = client && client !== "default"
    ? ["--extractor-args", `youtube:player_client=${client}`]
    : [];
  const args = [
    ...BASE_PROBE,
    ...clientArgs,
    ...(useCookies ? getCookieArgs(cookiePath, cookieTempDir) : []),
    ...userArgs,
  ];

  console.log(`[yt-dlp probe] client=${client || "default"}`);
  return spawn(YTDLP_BIN, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env:   SPAWN_ENV,
    ...spawnOpts,
  });
}

/* ======================================================
   INFO PROBE SPAWNER — no cookies
   Fallback when cookie-based probe returns null JSON
====================================================== */
export function spawnYtDlpProbeNoCookies(client = "default", userArgs = [], opts = {}) {
  const { useCookies: _useCookies, cookiePath: _cookiePath, ...spawnOpts } = opts;
  const clientArgs = client && client !== "default"
    ? ["--extractor-args", `youtube:player_client=${client}`]
    : [];
  const args = [
    ...BASE_PROBE,
    ...clientArgs,
    ...userArgs,
  ];

  console.log(`[yt-dlp probe/no-cookies] client=${client || "default"}`);
  return spawn(YTDLP_BIN, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env:   SPAWN_ENV,
    ...spawnOpts,
  });
}

/* ======================================================
   BACKWARD COMPATIBILITY
====================================================== */
export function startYtDlpInfo(userArgs = [], opts = {}) {
  return spawnYtDlpProbe("default", userArgs, opts);
}

export function startYtDlp(userArgs = [], opts = {}) {
  return spawnYtDlp("default", userArgs, opts);
}

export { getCookieArgs, BASE, BASE_PROBE, STRIP, SPAWN_ENV, FFMPEG_BIN };
