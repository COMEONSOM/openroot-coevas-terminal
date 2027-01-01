import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import {
  classifyInstagramError,
  downloadInstagram,
  isCarouselUrl,
  normalizeInstagramUrl,
  sanitizeFilename,
} from "./instagram.js";
import { inspectCookieHealth, prepareNetscapeCookieFile } from "./utils/cookieManager.js";

function makeApp() {
  return {
    locals: { cancelRequested: false, progressRes: null, logRes: null, currentProc: null },
  };
}

function makeMockRes() {
  const res = {
    statusCode: 200,
    headersSent: false,
    jsonBody: null,
    downloaded: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.headersSent = true; this.jsonBody = body; return this; },
    download(filePath, fileName, cb) {
      this.headersSent = true;
      this.downloaded = { filePath, fileName, size: fs.existsSync(filePath) ? fs.statSync(filePath).size : 0 };
      if (cb) cb(null);
    },
  };
  return res;
}

function makeFakeSpawn({
  exitCode = 0,
  stderr = "",
  stdoutLines = [],
  createFiles = [],
  spawnError = null,
} = {}) {
  const calls = [];
  const spawnFn = (bin, args, opts) => {
    calls.push({ bin, args, opts });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    setImmediate(() => {
      if (spawnError) {
        child.emit("error", spawnError);
        return;
      }
      for (const f of createFiles) {
        const resolved = typeof f === "function" ? f(args) : f;
        fs.mkdirSync(path.dirname(resolved.path), { recursive: true });
        fs.writeFileSync(resolved.path, resolved.content ?? Buffer.alloc(1024, 1));
      }
      for (const line of stdoutLines) child.stdout.write(`${line}\n`);
      if (stderr) child.stderr.write(`${stderr}\n`);
      child.stdout.end();
      child.stderr.end();
      child.emit("close", exitCode);
    });
    return child;
  };
  return { spawnFn, calls };
}

test("Instagram URL recognition and normalization", () => {
  assert.equal(isCarouselUrl("https://www.instagram.com/p/Cx12345/"), true);
  assert.equal(isCarouselUrl("https://instagr.am/p/Cx12345/"), true);
  assert.equal(isCarouselUrl("https://www.instagram.com/stories/user/12345/"), true);
  assert.equal(isCarouselUrl("https://www.instagram.com/reel/Cx12345/"), false);
  assert.equal(
    normalizeInstagramUrl("https://www.instagram.com/reel/Cx12345/?igsh=abc123&utm_source=ig#frag"),
    "https://www.instagram.com/reel/Cx12345/"
  );
});

test("Reel download uses bundled yt-dlp, ffmpeg-location, -- separator, and Netscape-converted JSON cookies", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ig-test-"));
  const cookieFile = path.join(tmp, "cookies_fbinsta.txt");
  const futureExp = Math.floor(Date.now() / 1000) + 86400;
  fs.writeFileSync(cookieFile, JSON.stringify([
    { domain: ".instagram.com", name: "sessionid", value: "fake_session_val", path: "/", secure: true, expirationDate: futureExp },
  ]));

  const { spawnFn, calls } = makeFakeSpawn({
    exitCode: 0,
    stdoutLines: ["[download] 100.0%"],
    createFiles: [(args) => {
      const tpl = args[args.indexOf("-o") + 1];
      return { path: tpl.replace("%(uploader)s", "alice").replace("%(upload_date)s", "20261231").replace("%(id)s", "Reel1") .replace("%(ext)s", "mp4") };
    }],
  });

  const res = makeMockRes();
  const app = makeApp();
  try {
    await downloadInstagram(
      { url: "https://www.instagram.com/reel/Reel1/?igsh=xyz", mode: "video" },
      res,
      app,
      cookieFile,
      { spawnFn, ytdlpBin: "C:\\mock\\yt-dlp.exe", ffmpegBin: "C:\\mock\\ffmpeg.exe" }
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].bin, "C:\\mock\\yt-dlp.exe");
    assert.ok(calls[0].args.includes("--ffmpeg-location"));
    assert.ok(calls[0].args.includes("--cookies"));
    assert.ok(calls[0].args.includes("--"));
    assert.equal(calls[0].opts.shell, false);
    assert.equal(res.downloaded?.fileName, "alice_instagram_20261231_Reel1.mp4");
    assert.ok(res.downloaded?.size >= 256);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Carousel post with multiple images creates a ZIP via gallery-dl", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ig-car-"));
  const cookieFile = path.join(tmp, "cookies_fbinsta.txt");
  fs.writeFileSync(cookieFile, "# Netscape HTTP Cookie File\n.instagram.com\tTRUE\t/\tTRUE\t9999999999\tsessionid\tfake\n");

  const { spawnFn, calls } = makeFakeSpawn({
    exitCode: 0,
    createFiles: [
      (args) => ({ path: path.join(args[args.indexOf("-d") + 1], "instagram", "bob", "bob_1_1.jpg") }),
      (args) => ({ path: path.join(args[args.indexOf("-d") + 1], "instagram", "bob", "bob_1_2.jpg") }),
    ],
  });

  const res = makeMockRes();
  try {
    await downloadInstagram(
      { url: "https://www.instagram.com/p/Post1/", mode: "video" },
      res,
      makeApp(),
      cookieFile,
      { spawnFn }
    );
    assert.equal(calls[0].bin, "gallery-dl");
    assert.match(res.downloaded?.fileName || "", /\.zip$/);
    assert.ok(res.downloaded?.size > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Missing or malformed cookie file does not pass invalid --cookies flag and classifies auth failure", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ig-nocook-"));
  const badCookie = path.join(tmp, "bad.txt");
  fs.writeFileSync(badCookie, "not valid cookies at all");

  const { spawnFn, calls } = makeFakeSpawn({
    exitCode: 1,
    stderr: "ERROR: login_required: You need to log in",
  });

  const res = makeMockRes();
  try {
    await downloadInstagram(
      { url: "https://www.instagram.com/reel/Priv1/", mode: "video" },
      res,
      makeApp(),
      badCookie,
      { spawnFn, ytdlpBin: "yt-dlp" }
    );
    assert.equal(calls.length, 1); // No infinite retries on AUTH_REQUIRED
    assert.equal(calls[0].args.includes("--cookies"), false);
    assert.equal(res.statusCode, 401);
    assert.equal(res.jsonBody?.category, "AUTH_REQUIRED");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Expired sessionid and missing Instagram domain entries are detected without exposing values", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ig-health-"));
  const fbOnly = path.join(tmp, "fb.txt");
  fs.writeFileSync(fbOnly, ".facebook.com\tTRUE\t/\tTRUE\t9999999999\tc_user\tsecret_user_123\n");
  const h1 = inspectCookieHealth(fbOnly);
  assert.equal(h1.hasFacebookSession, true);
  assert.equal(h1.hasInstagramCookies, false);
  assert.equal(JSON.stringify(h1).includes("secret_user_123"), false);

  const expiredIg = path.join(tmp, "exp.txt");
  fs.writeFileSync(expiredIg, ".instagram.com\tTRUE\t/\tTRUE\t1000\tsessionid\tsecret_sess_999\n");
  const h2 = inspectCookieHealth(expiredIg);
  assert.equal(h2.instagramSessionExpired, true);
  assert.equal(h2.hasInstagramSession, false);
  assert.equal(JSON.stringify(h2).includes("secret_sess_999"), false);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("Error classifier distinguishes rate limit, unavailable, FFmpeg, network, and unsupported URL", () => {
  assert.equal(classifyInstagramError("HTTP Error 429: Too Many Requests Retry-After: 5", 1).category, "RATE_LIMITED");
  assert.equal(classifyInstagramError("HTTP Error 404: Not Found", 1).category, "MEDIA_UNAVAILABLE");
  assert.equal(classifyInstagramError("ffmpeg exited with code 1 during merge", 1).category, "FFMPEG_ERROR");
  assert.equal(classifyInstagramError("socket ECONNRESET", 1).category, "NETWORK_ERROR");
  assert.equal(classifyInstagramError("Unsupported URL: https://instagram.com/bad", 1).category, "UNSUPPORTED_URL");
});

test("Invalid HTML output file disguised as mp4 is rejected", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ig-html-"));
  const { spawnFn } = makeFakeSpawn({
    exitCode: 0,
    createFiles: [(args) => {
      const tpl = args[args.indexOf("-o") + 1];
      return {
        path: tpl.replace("%(uploader)s", "u").replace("%(upload_date)s", "20261231").replace("%(id)s", "x").replace("%(ext)s", "mp4"),
        content: Buffer.from("<!DOCTYPE html><html><body>Login</body></html>".repeat(10)),
      };
    }],
  });
  const res = makeMockRes();
  try {
    await downloadInstagram(
      { url: "https://www.instagram.com/reel/X1/", mode: "video" },
      res,
      makeApp(),
      path.join(tmp, "missing.txt"),
      { spawnFn, ytdlpBin: "yt-dlp" }
    );
    assert.equal(res.downloaded, null);
    assert.equal(res.statusCode, 500);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Filename sanitization removes Windows-invalid characters and traversal", () => {
  assert.equal(sanitizeFilename("..\\..\\evil<file>:name?.mp4"), "evil_file__name_.mp4");
});
