import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateDownloadUrl, isSafeHttpUrl } from "./utils/validateUrl.js";
import { buildCookieHeader, prepareNetscapeCookieFile, redactSecrets } from "./utils/cookieManager.js";
import { sendLog } from "./utils/logStream.js";
import { BASE, BASE_PROBE } from "./utils/runYtDlp.js";

test("URL validator blocks SSRF, localhost, private IPs, credentials, and non-HTTP protocols", () => {
  assert.equal(validateDownloadUrl("https://www.instagram.com/reel/abc/"), true);
  assert.equal(validateDownloadUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ"), true);
  assert.equal(validateDownloadUrl("https://www.facebook.com/reel/123"), true);
  assert.equal(validateDownloadUrl("https://www.threads.net/@user/post/abc"), true);

  assert.equal(validateDownloadUrl("file:///C:/Windows/win.ini"), false);
  assert.equal(validateDownloadUrl("http://127.0.0.1:3000/cookies/status"), false);
  assert.equal(validateDownloadUrl("http://localhost:39281/"), false);
  assert.equal(validateDownloadUrl("http://169.254.169.254/latest/meta-data/"), false);
  assert.equal(validateDownloadUrl("https://user:pass@www.youtube.com/watch?v=1"), false);
  assert.equal(validateDownloadUrl("https://evil.com/?instagram.com"), false);
});

test("isSafeHttpUrl enforces HTTPS and allowedHosts for updater/redirects", () => {
  assert.equal(
    isSafeHttpUrl("https://github.com/COMEONSOM/openroot-web/releases/download/v1.0/app.exe", {
      requireHttps: true,
      allowedHosts: ["github.com", "objects.githubusercontent.com"],
    }),
    true
  );
  assert.equal(
    isSafeHttpUrl("https://evil.com/?github.com", {
      requireHttps: true,
      allowedHosts: ["github.com", "objects.githubusercontent.com"],
    }),
    false
  );
  assert.equal(
    isSafeHttpUrl("http://github.com/foo", { requireHttps: true, allowedHosts: ["github.com"] }),
    false
  );
  assert.equal(isSafeHttpUrl("https://192.168.1.1/file.exe", { requireHttps: true }), false);
});

test("yt-dlp base arguments keep TLS certificate verification enabled", () => {
  assert.equal(BASE.includes("--no-check-certificates"), false);
  assert.equal(BASE_PROBE.includes("--no-check-certificates"), false);
});

test("redactSecrets and sendLog strip cookie and token values", () => {
  const raw = "Cookie: sessionid=super_secret_123; csrftoken=abc_456; Bearer tok_789";
  const redacted = redactSecrets(raw);
  assert.equal(redacted.includes("super_secret_123"), false);
  assert.equal(redacted.includes("abc_456"), false);
  assert.equal(redacted.includes("tok_789"), false);

  const written = [];
  const fakeApp = { locals: { logRes: { writableEnded: false, write(d) { written.push(d); } } } };
  sendLog(fakeApp, "Error with sessionid=mysecretvalue");
  assert.equal(written.length, 1);
  assert.equal(written[0].includes("mysecretvalue"), false);
});

test("Cookie manager converts JSON cookies to Netscape temp file and builds domain-filtered headers", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sec-cook-"));
  const jsonFile = path.join(tmp, "cookies_fbinsta.txt");
  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  fs.writeFileSync(jsonFile, JSON.stringify([
    { domain: ".instagram.com", name: "sessionid", value: "ig_val", path: "/", secure: true, expirationDate: futureExp },
    { domain: ".facebook.com", name: "c_user", value: "fb_val", path: "/", secure: true, expirationDate: futureExp },
    { domain: ".instagram.com", name: "old", value: "expired_val", path: "/", secure: true, expirationDate: 100 },
  ]));

  try {
    const prep = prepareNetscapeCookieFile(jsonFile, tmp);
    assert.equal(prep.isTemp, true);
    assert.ok(fs.existsSync(prep.path));
    const lines = fs.readFileSync(prep.path, "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
    assert.equal(lines.length, 3);
    assert.equal(lines[0].split("\t").length, 7);

    const fbHeader = buildCookieHeader(jsonFile, ["facebook.com", ".facebook.com"]);
    assert.equal(fbHeader, "c_user=fb_val");
    const igHeader = buildCookieHeader(jsonFile, ["instagram.com", ".instagram.com"]);
    assert.equal(igHeader, "sessionid=ig_val"); // expired cookie excluded
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
