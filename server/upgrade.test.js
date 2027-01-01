import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  THEME_REGISTRY,
  applyThemeById,
  loadSavedThemeId,
} from "../public/themes.js";
import {
  TASK_STATUS,
  applyTaskUpdate,
  buildSubmissionKey,
  canTransitionTaskStatus,
  classifyActivityTone,
  createActivityEvent,
  createActivityTask,
  formatElapsed,
  formatFpsLabel,
  formatResolutionLabel,
  formatTimeOfDay,
  getAvailableFpsForSelection,
  getPendingQueuePosition,
  getStatusDisplay,
  hasActiveSubmissionKey,
  isActiveTaskStatus,
  isFinalizingLogLine,
  orderTasksForDisplay,
  parseProgressLogLine,
  resolveSelectedFormatMeta,
  sanitizeActivityTitle,
  sanitizeEventMessage,
  splitActivityMessageMeta,
} from "../public/activityModel.js";
import { buildFormatTiers } from "./youtube.js";
import {
  inspectCookieStatusForUI,
  prepareNetscapeCookieFile,
  validateCookieContentForPlatform,
  writeCookieMetadata,
  readCookieMetadata,
} from "./utils/cookieManager.js";
import {
  cleanupStaleCookieTempFiles,
  encryptCookiePayload,
  getCookieTempRoot,
  isEncryptedCookieBuffer,
  readSecureCookieText,
  setSecureStorageProvider,
  writeSecureCookieFile,
} from "./utils/secureCookieStore.js";

test("Appearance: curated dark and light themes apply immediately and persist", () => {
  const darkThemes = THEME_REGISTRY.filter((t) => t.category === "dark");
  const lightThemes = THEME_REGISTRY.filter((t) => t.category === "light");
  assert.ok(darkThemes.length >= 6);
  assert.ok(lightThemes.length >= 5);

  const attrs = {};
  const vars = {};
  const fakeRoot = {
    style: {
      colorScheme: "",
      setProperty(k, v) { vars[k] = v; },
    },
    setAttribute(k, v) { attrs[k] = v; },
  };
  const store = new Map();
  const fakeStorage = {
    getItem(k) { return store.get(k) ?? null; },
    setItem(k, v) { store.set(k, v); },
  };

  const applied = applyThemeById("dracula", fakeRoot, fakeStorage);
  assert.equal(applied.id, "dracula");
  assert.equal(attrs["data-theme"], "dark");
  assert.equal(attrs["data-theme-id"], "dracula");
  assert.equal(vars["--color-app-background"], "#1E1F29");
  assert.equal(loadSavedThemeId(fakeStorage), "dracula");

  const lightApplied = applyThemeById("openroot-light", fakeRoot, fakeStorage);
  assert.equal(lightApplied.id, "openroot-light");
  assert.equal(attrs["data-theme"], "light");
  assert.equal(loadSavedThemeId(fakeStorage), "openroot-light");
});

test("Cookies: YouTube and Shared Social domain validation, warnings, and secret isolation", () => {
  const ytCookies = ".youtube.com\tTRUE\t/\tTRUE\t9999999999\tSAPISID\tsecret_yt_token_xyz\n";
  const ytRes = validateCookieContentForPlatform("youtube", ytCookies);
  assert.equal(ytRes.valid, true);
  assert.equal(ytRes.format, "netscape");
  assert.equal(JSON.stringify(ytRes).includes("secret_yt_token_xyz"), false);
  assert.equal(JSON.stringify(ytRes).includes("SAPISID"), false);

  const badYt = validateCookieContentForPlatform("youtube", ".example.com\tTRUE\t/\tTRUE\t9999999999\tfoo\tbar\n");
  assert.equal(badYt.valid, false);

  const fbOnly = ".facebook.com\tTRUE\t/\tTRUE\t9999999999\tc_user\tsecret_fb_123\n";
  const fbRes = validateCookieContentForPlatform("fbinsta", fbOnly);
  assert.equal(fbRes.valid, true);
  assert.ok(fbRes.warnings.some((w) => w.includes("Instagram")));
  assert.equal(JSON.stringify(fbRes).includes("secret_fb_123"), false);

  const invalid = validateCookieContentForPlatform("fbinsta", "random invalid text");
  assert.equal(invalid.valid, false);
});

test("Cookies: honest UI status labels and metadata persistence never expose cookie values", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ck-ui-"));
  const metaPath = path.join(tmp, "cookie_meta.json");
  const missingStatus = inspectCookieStatusForUI(path.join(tmp, "missing.txt"), "youtube", null);
  assert.equal(missingStatus.statusLabel, "Not configured");

  const ytPath = path.join(tmp, "cookies_youtube.txt");
  fs.writeFileSync(ytPath, ".youtube.com\tTRUE\t/\tTRUE\t9999999999\tSID\tsuper_secret_sid\n");
  writeCookieMetadata(metaPath, "youtube", { updatedAt: "2026-12-31T10:00:00.000Z" });
  const meta = readCookieMetadata(metaPath);

  const okStatus = inspectCookieStatusForUI(ytPath, "youtube", meta.youtube);
  assert.equal(okStatus.statusLabel, "Configured");
  assert.equal(okStatus.lastUpdated, "2026-12-31T10:00:00.000Z");
  assert.equal(JSON.stringify(okStatus).includes("super_secret_sid"), false);
  assert.equal(JSON.stringify(okStatus).includes("SID"), false);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test("Download Activity: parses real progress/speed/ETA and sanitizes titles", () => {
  const task = createActivityTask({
    platform: "Instagram",
    title: "https://www.instagram.com/reel/Cx123/",
    qualityLabel: "1080p",
  });
  assert.equal(task.title, "Instagram Download");
  assert.equal(task.status, "Downloading");

  const parsed = parseProgressLogLine("[download]  42.5% of  125.40MiB at    5.12MiB/s ETA 00:14");
  assert.equal(parsed.progress, 42.5);
  assert.equal(parsed.totalSize, "125.40MiB");
  assert.equal(parsed.speed, "5.12MiB/s");
  assert.equal(parsed.eta, "00:14");

  assert.equal(sanitizeActivityTitle("C:\\Users\\test\\secret.mp4", "Fallback"), "Fallback");
  assert.equal(formatElapsed(1000, 66000), "01:05");
});

test("Packaging: package.json excludes cookie files, .env, and logs from release bundle", () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve("..", "package.json"), "utf8"));
  assert.ok(pkg.build.files.includes("!server/cookies*"));
  assert.ok(pkg.build.files.includes("!server/.env"));
  const serverExtra = pkg.build.extraResources.find((r) => r.from === "server");
  assert.ok(serverExtra.filter.includes("!cookies*"));
  assert.ok(serverExtra.filter.includes("!.env"));
});

test("Encryption at rest: Windows DPAPI / safeStorage encrypts cookie files and decrypts only to temp Netscape", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "enc-ck-"));
  const encPath = path.join(tmp, "cookies_fbinsta.enc");
  const secretNetscape = "# Netscape HTTP Cookie File\n.instagram.com\tTRUE\t/\tTRUE\t9999999999\tsessionid\tsecret_session_value_abc\n";

  setSecureStorageProvider({
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(Buffer.from(s, "utf8").toString("base64"), "utf8"),
    decryptString: (b) => Buffer.from(b.toString("utf8"), "base64").toString("utf8"),
  });

  try {
    writeSecureCookieFile(encPath, secretNetscape);
    const rawOnDisk = fs.readFileSync(encPath);
    assert.equal(isEncryptedCookieBuffer(rawOnDisk), true);
    assert.equal(rawOnDisk.toString("utf8").includes("secret_session_value_abc"), false);

    const decrypted = readSecureCookieText(encPath);
    assert.equal(decrypted.includes("secret_session_value_abc"), true);

    const prep = prepareNetscapeCookieFile(encPath, tmp);
    assert.equal(prep.isTemp, true);
    assert.ok(prep.path.endsWith(".cookies_netscape.tmp"));
    assert.equal(fs.readFileSync(prep.path, "utf8").includes("secret_session_value_abc"), true);
  } finally {
    setSecureStorageProvider(null);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Encryption at rest: fails safely when secure storage is unavailable", () => {
  setSecureStorageProvider({
    isEncryptionAvailable: () => false,
    encryptString: () => { throw new Error("should not run"); },
    decryptString: () => { throw new Error("should not run"); },
  });
  try {
    assert.throws(() => encryptCookiePayload("secret"), /Secure storage unavailable/);
  } finally {
    setSecureStorageProvider(null);
  }
});

test("Windows temp cookie file: NTFS ACL restricts to current user and cleanup stays inside coevas-cookies", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "other-app-"));
  const unrelatedFile = path.join(tmp, "keep_me.txt");
  fs.writeFileSync(unrelatedFile, "unrelated");

  const encDir = fs.mkdtempSync(path.join(os.tmpdir(), "enc-acl-"));
  const encPath = path.join(encDir, "cookies_youtube.enc");
  setSecureStorageProvider({
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(Buffer.from(s, "utf8").toString("base64"), "utf8"),
    decryptString: (b) => Buffer.from(b.toString("utf8"), "base64").toString("utf8"),
  });

  try {
    writeSecureCookieFile(encPath, "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t9999999999\tSID\txyz\n");
    const prep = prepareNetscapeCookieFile(encPath, null);
    assert.equal(prep.isTemp, true);
    assert.equal(prep.path.startsWith(getCookieTempRoot()), true);

    if (process.platform === "win32") {
      const acl = execFileSync("icacls", [prep.path], { encoding: "utf8", windowsHide: true });
      const user = process.env.USERNAME || os.userInfo().username;
      assert.ok(acl.toLowerCase().includes(user.toLowerCase()));
      assert.equal(/\\Users:|Everyone:/i.test(acl), false);
    }

    cleanupStaleCookieTempFiles();
    assert.equal(fs.existsSync(prep.path), false);
    assert.equal(fs.existsSync(unrelatedFile), true);
  } finally {
    setSecureStorageProvider(null);
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(encDir, { recursive: true, force: true });
  }
});

test("L-Shaped Workspace: task-aware Inspector, FIFO execution order, duplicate guard, and Settings General", () => {
  const html     = fs.readFileSync(path.resolve("..", "public", "index.html"), "utf8");
  const css      = fs.readFileSync(path.resolve("..", "public", "style.css"), "utf8");
  const tokensCss = fs.readFileSync(path.resolve("..", "public", "tokens.css"), "utf8");
  const appJs    = fs.readFileSync(path.resolve("..", "public", "app.js"), "utf8");
  const mainJs   = fs.readFileSync(path.resolve("..", "electron", "main.js"), "utf8");

  // Topbar: redundant Bottom Dock & Inspector buttons removed; panel collapse controls preserved
  assert.equal(html.includes('id="toggleBottomDockTopBtn"'), false);
  assert.equal(html.includes('id="toggleRightDockTopBtn"'), false);
  assert.ok(html.includes('id="collapseRightDockBtn"'));
  assert.ok(html.includes('id="collapseBottomDockBtn"'));

  // Square-grid background removed from .app-shell
  const appShellRule = css.split(".app-shell {")[1].split("}")[0];
  assert.equal(appShellRule.includes("background-image"), false);

  // Native menu bar hidden & migrated to Settings -> General (File/Edit/View/Window)
  assert.ok(mainJs.includes("Menu.setApplicationMenu(null)"));
  assert.ok(mainJs.includes("win.setMenu(null)"));
  assert.ok(mainJs.includes("win.removeMenu()"));
  assert.ok(mainJs.includes("context-menu"));
  assert.ok(mainJs.includes("page-title-updated"));
  assert.ok(html.includes("<title></title>"));
  assert.ok(html.includes('id="settingsTabGeneral"'));
  assert.ok(html.includes('data-app-cmd="new-download"'));
  assert.ok(html.includes('data-win-action="undo"'));
  assert.ok(html.includes('data-win-action="reload"'));
  assert.ok(html.includes('data-win-action="minimize"'));

  // Duplicate guard & queued cancellation
  const k1 = buildSubmissionKey({ url: "https://www.youtube.com/watch?v=abc", mode: "video", quality: "2160", allowAV1: false });
  const k2 = buildSubmissionKey({ url: "https://www.youtube.com/watch?v=abc", mode: "audio", quality: "2160", allowAV1: false });
  assert.notEqual(k1, k2);
  const tQueued = { id: "1", submissionKey: k1, status: "Queued" };
  assert.equal(hasActiveSubmissionKey([tQueued], k1), true);
  assert.equal(hasActiveSubmissionKey([tQueued], k2), false);
  assert.equal(hasActiveSubmissionKey([{ id: "1", submissionKey: k1, status: "Canceled" }], k1), false);
  assert.ok(appJs.includes("cancelTaskById"));
  assert.ok(appJs.includes("syncDownloadButtonState"));

  // Execution order & per-task mediaMeta isolation
  const t1 = createActivityTask({ platform: "YouTube", title: "Video A", qualityLabel: "Best (2160p)", mediaMeta: { title: "Video A", resolution: "2160p" } });
  const t2 = createActivityTask({ platform: "YouTube", title: "Audio B", qualityLabel: "Audio MP3", mediaMeta: { title: "Audio B", resolution: "Audio" } });
  const t3 = createActivityTask({ platform: "Instagram", title: "Reel C", qualityLabel: "1080p" });
  t1.status = "Downloading";
  t2.status = "Queued";
  t3.status = "Queued";
  const ordered = orderTasksForDisplay([t3, t2, t1]);
  assert.deepEqual(ordered.map((t) => t.id), [t1.id, t2.id, t3.id]);
  assert.equal(t1.mediaMeta.resolution, "2160p");
  assert.equal(t2.mediaMeta.resolution, "Audio");
  assert.ok(appJs.includes("e.stopPropagation()"));
  assert.ok(appJs.includes("renderMediaSummaryFromMeta(sel.mediaMeta)"));

  // Sensitive URLs / cookie paths / CLI flags are stripped from Activity events
  assert.equal(sanitizeEventMessage("Using --cookies C:\\secret\\cookies_fbinsta.txt"), null);
  assert.equal(sanitizeEventMessage("Fetching https://www.instagram.com/reel/123/"), null);
  const evt = createActivityEvent({ platform: "Instagram", message: "Download started (1080p)" });
  assert.equal(evt.message, "Download started (1080p)");
  assert.notEqual(formatTimeOfDay(evt.timestamp), "—");

  // Activity terminal console: continuous lines (no individual cards) + semantic theme tokens
  assert.ok(tokensCss.includes("--activity-text:"));
  assert.ok(tokensCss.includes("--activity-muted:"));
  assert.ok(tokensCss.includes("--activity-platform:"));
  assert.ok(tokensCss.includes("--activity-success:"));
  assert.ok(tokensCss.includes("--activity-warning:"));
  assert.ok(tokensCss.includes("--activity-error:"));
  assert.ok(css.includes(".activity-console"));
  assert.ok(css.includes(".activity-line"));
  assert.ok(appJs.includes("buildActivityLineElement"));
  assert.ok(appJs.includes("msg.textContent = main"));

  assert.equal(classifyActivityTone("Completed: Video (7.38 MB)"), "success");
  assert.equal(classifyActivityTone("Queued download canceled by user"), "warning");
  assert.equal(classifyActivityTone("Download failed: HTTP 403"), "error");
  assert.equal(classifyActivityTone("Download started (1080p)"), "command");
  assert.equal(classifyActivityTone("Extracting metadata"), "info");
  assert.equal(classifyActivityTone("Unrecognized custom line"), "default");

  const split = splitActivityMessageMeta("Completed: Song (7.38 MB)");
  assert.equal(split.main, "Completed: Song");
  assert.equal(split.meta, " (7.38 MB)");
});

test("Configure Options: persistent hero button survives progress ticks and opens config on single click", async () => {
  const vm = await import("node:vm");
  const appJs = fs.readFileSync(path.resolve("..", "public", "app.js"), "utf8");

  // Ensure renderRightDock never wipes heroEl.innerHTML on progress ticks
  const renderRightDockBody = appJs.split("function renderRightDock() {")[1].split("\nfunction ")[0];
  assert.equal(renderRightDockBody.includes("heroEl.innerHTML"), false);
  assert.ok(renderRightDockBody.includes("ensureActivityHeroDom(heroEl)"));

  // Build minimal DOM tree to run ensureActivityHeroDom, renderRightDock, and setInspectorView
  function makeEl(tag, id = "") {
    const el = {
      tagName: tag.toUpperCase(),
      id,
      className: "",
      style: {},
      children: [],
      listeners: {},
      _innerHTML: "",
      set innerHTML(v) { this._innerHTML = v; if (v === "") this.children = []; },
      get innerHTML() { return this._innerHTML; },
      setAttribute(k, v) { if (k === "style") this.style.cssText = v; else this[k] = v; },
      appendChild(c) { this.children.push(c); return c; },
      contains(target) {
        if (this === target) return true;
        return this.children.some((c) => c.contains(target));
      },
      addEventListener(type, fn) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(fn);
      },
      dispatchClick() {
        const evt = { stopPropagation() {}, preventDefault() {} };
        for (const fn of this.listeners.click || []) fn(evt);
      },
    };
    return el;
  }

  const elements = new Map([
    ["activityHero", makeEl("div", "activityHero")],
    ["inspectorIdle", makeEl("div", "inspectorIdle")],
    ["inspectorLoading", makeEl("div", "inspectorLoading")],
    ["inspectorLoadingText", makeEl("div", "inspectorLoadingText")],
    ["inspectorMediaSummary", makeEl("div", "inspectorMediaSummary")],
    ["inspectorConfig", makeEl("div", "inspectorConfig")],
    ["activitySection", makeEl("div", "activitySection")],
    ["backToProgressBtn", makeEl("button", "backToProgressBtn")],
    ["activityCount", makeEl("span", "activityCount")],
    ["mediaPreviewRow", makeEl("div", "mediaPreviewRow")],
    ["mediaThumb", makeEl("img", "mediaThumb")],
    ["mediaTitle", makeEl("div", "mediaTitle")],
    ["mediaPlatformTag", makeEl("div", "mediaPlatformTag")],
  ]);

  const heroEl = elements.get("activityHero");
  const extractFn = (name) => {
    const start = appJs.indexOf(`function ${name}(`);
    let depth = 0, i = appJs.indexOf("{", start);
    for (; i < appJs.length; i++) {
      if (appJs[i] === "{") depth++;
      else if (appJs[i] === "}") { depth--; if (depth === 0) break; }
    }
    return appJs.slice(start, i + 1);
  };

  const sandbox = {
    document: {
      createElement: (tag) => makeEl(tag),
      getElementById: (id) => elements.get(id) || null,
    },
    currentInspectorView: "progress",
    hasMediaSummary: true,
    currentMediaDraft: { platform: "YouTube", title: "Test Video", resolution: "1080p", estimatedSize: "40 MB" },
    sourceInfo: { platform: "youtube", title: "Test Video" },
    activityTasks: [{
      id: "task-1",
      platform: "YouTube",
      title: "Test Video",
      qualityLabel: "1080p",
      status: "Downloading",
      progress: 12,
      speed: "3.1 MiB/s",
      downloaded: "5 MiB",
      totalSize: "40 MiB",
      eta: "00:11",
      startedAt: 1000,
      mediaMeta: { platform: "YouTube", title: "Test Video", resolution: "1080p", estimatedSize: "40 MB" },
    }],
    selectedTaskId: "task-1",
    activityHeroRefs: null,
    fileResolution: makeEl("strong"),
    fileFps: makeEl("strong"),
    fileSize: makeEl("strong"),
    fileInfo: makeEl("div"),
    applyCodecBadge: () => {},
    syncModeUI: () => {},
    TASK_STATUS,
    isActiveTaskStatus,
    getStatusDisplay,
    getPendingQueuePosition,
    orderTasksForDisplay,
    formatElapsed,
    cancelTaskById: () => {},
    submitDownloadSnapshot: () => {},
  };

  const script = [
    extractFn("createHeroKvRow"),
    extractFn("ensureActivityHeroDom"),
    extractFn("renderMediaSummaryFromMeta"),
    extractFn("setInspectorView"),
    extractFn("renderRightDock"),
  ].join("\n");

  vm.runInNewContext(script, sandbox);

  // Tick 1: initial progress render
  sandbox.renderRightDock();
  const btnAtTick1 = sandbox.activityHeroRefs.configBtn;
  assert.equal(btnAtTick1.style.display, "inline-flex");
  assert.equal(sandbox.activityHeroRefs.pctEl.textContent, "12%");

  // Tick 2 & 3: simulate rapid yt-dlp progress updates while user clicks
  sandbox.activityTasks[0].progress = 45;
  sandbox.activityTasks[0].speed = "4.8 MiB/s";
  sandbox.renderRightDock();
  sandbox.activityTasks[0].progress = 78;
  sandbox.renderRightDock();

  // Button DOM node must be identical across progress ticks (never detached)
  assert.equal(sandbox.activityHeroRefs.configBtn, btnAtTick1);
  assert.equal(sandbox.activityHeroRefs.pctEl.textContent, "78%");

  // Single click opens Configuration immediately while download stays active
  btnAtTick1.dispatchClick();
  assert.equal(sandbox.currentInspectorView, "config");
  assert.equal(elements.get("inspectorConfig").style.display, "flex");
  assert.equal(elements.get("activitySection").style.display, "none");
  assert.equal(elements.get("backToProgressBtn").style.display, "inline-flex");
  assert.equal(sandbox.activityTasks[0].status, "Downloading");
  assert.equal(sandbox.activityTasks[0].progress, 78);

  // Back navigation returns to progress with task intact
  sandbox.setInspectorView("progress");
  assert.equal(sandbox.currentInspectorView, "progress");
  assert.equal(elements.get("activitySection").style.display, "flex");
  assert.equal(elements.get("inspectorConfig").style.display, "none");
});

test("Task Lifecycle & Synchronization: canonical transitions, stale event protection, queue isolation, and badge accuracy", () => {
  const appJs = fs.readFileSync(path.resolve("..", "public", "app.js"), "utf8");

  // 1. addActivityTask must NEVER overwrite activeTaskId when queuing a 2nd task
  const addFnBody = appJs.split("function addActivityTask(task) {")[1].split("\n}")[0];
  assert.equal(addFnBody.includes("activeTaskId ="), false);

  // 2. setStatus must not hardcode "READY" for all info messages
  const setStatusBody = appJs.split("function setStatus(")[1].split("\nfunction ")[0];
  assert.ok(setStatusBody.includes("badgeLabel"));
  assert.ok(appJs.includes('setStatus("Analyzing media URL…", "info", "ANALYZING")'));
  assert.ok(appJs.includes('setStatus(`Extracting ${platformName} metadata…`, "info", "EXTRACTING")'));

  // 3. Canonical lifecycle transitions & stale-event protection
  const video = createActivityTask({
    platform: "YouTube",
    title: "4K Video",
    qualityLabel: "Best (2160p)",
    status: TASK_STATUS.QUEUED,
  });
  const audio = createActivityTask({
    platform: "YouTube",
    title: "4K Video",
    qualityLabel: "Audio MP3",
    status: TASK_STATUS.QUEUED,
  });

  // Queue positions reflect actual pending queue order
  assert.equal(getPendingQueuePosition([video, audio], video.id), 1);
  assert.equal(getPendingQueuePosition([video, audio], audio.id), 2);

  // Video starts downloading; audio remains queued at Position #1
  assert.equal(applyTaskUpdate(video, { status: TASK_STATUS.DOWNLOADING, progress: 47, speed: "4.2MiB/s" }, 10), true);
  assert.equal(getPendingQueuePosition([video, audio], video.id), null);
  assert.equal(getPendingQueuePosition([video, audio], audio.id), 1);
  assert.equal(audio.progress, 0);
  assert.equal(audio.speed, null);

  // Finalizing log detection (FFmpeg / Merger / ExtractAudio)
  assert.equal(isFinalizingLogLine('[Merger] Merging formats into "video.mp4"'), true);
  assert.equal(isFinalizingLogLine("[ExtractAudio] Destination: audio.mp3"), true);
  assert.equal(isFinalizingLogLine("[download]  47.0% of 100MiB at 4.2MiB/s ETA 00:12"), false);

  // Transition to Finalizing clears speed/eta and holds 100% until validated completion
  assert.equal(applyTaskUpdate(video, { status: TASK_STATUS.FINALIZING }, 20), true);
  assert.equal(video.progress, 100);
  assert.equal(video.speed, null);
  assert.equal(video.eta, null);
  assert.equal(isActiveTaskStatus(video.status), true);

  // Stale progress event (older seq or late Downloading tick) cannot regress Finalizing or Completed
  assert.equal(applyTaskUpdate(video, { progress: 65, speed: "2.0MiB/s" }, 15), false);
  assert.equal(applyTaskUpdate(video, { status: TASK_STATUS.DOWNLOADING, progress: 80 }, 21), false);
  assert.equal(video.status, TASK_STATUS.FINALIZING);

  // Complete video, then verify delayed progress event cannot overwrite Completed
  assert.equal(applyTaskUpdate(video, { status: TASK_STATUS.COMPLETED, finishedAt: Date.now() }, 30), true);
  assert.equal(applyTaskUpdate(video, { status: TASK_STATUS.DOWNLOADING, progress: 99 }, 31), false);
  assert.equal(video.status, TASK_STATUS.COMPLETED);

  // Cancel Requested -> Canceled cannot be reverted to Downloading
  assert.equal(canTransitionTaskStatus(TASK_STATUS.DOWNLOADING, TASK_STATUS.CANCEL_REQUESTED), true);
  assert.equal(applyTaskUpdate(audio, { status: TASK_STATUS.DOWNLOADING, progress: 15 }, 1), true);
  assert.equal(applyTaskUpdate(audio, { status: TASK_STATUS.CANCEL_REQUESTED }, 2), true);
  assert.equal(getStatusDisplay(audio.status).badge, "CANCELLING");
  assert.equal(applyTaskUpdate(audio, { progress: 25 }, 3), false);
  assert.equal(applyTaskUpdate(audio, { status: TASK_STATUS.CANCELED, finishedAt: Date.now() }, 4), true);
  assert.equal(getStatusDisplay(audio.status).badge, "CANCELLED");
  assert.equal(applyTaskUpdate(audio, { status: TASK_STATUS.DOWNLOADING }, 5), false);

  // Display ordering: Active (Downloading/Finalizing) -> Queued (FIFO) -> Terminal
  const tDone = createActivityTask({ platform: "YouTube", title: "Done", status: TASK_STATUS.COMPLETED });
  const tFinal = createActivityTask({ platform: "YouTube", title: "Final", status: TASK_STATUS.FINALIZING });
  const tQ = createActivityTask({ platform: "YouTube", title: "Wait", status: TASK_STATUS.QUEUED });
  const ordered = orderTasksForDisplay([tDone, tQ, tFinal]);
  assert.deepEqual(ordered.map((t) => t.id), [tFinal.id, tQ.id, tDone.id]);
});

test("Unified Task Selection: Main Workspace, Right Inspector, and Cancel action follow selectedTaskId", async () => {
  const vm = await import("node:vm");
  const appJs = fs.readFileSync(path.resolve("..", "public", "app.js"), "utf8");

  function makeEl(tag, id = "") {
    const classes = new Set();
    return {
      tagName: tag.toUpperCase(),
      id,
      className: "",
      style: {},
      dataset: {},
      children: [],
      listeners: {},
      textContent: "",
      title: "",
      _innerHTML: "",
      set innerHTML(v) { this._innerHTML = v; if (v === "") this.children = []; },
      get innerHTML() { return this._innerHTML; },
      classList: {
        add: (...cs) => cs.forEach((c) => classes.add(c)),
        remove: (...cs) => cs.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      setAttribute(k, v) { if (k === "style") this.style.cssText = v; else this[k] = v; },
      appendChild(c) { this.children.push(c); return c; },
      contains(target) {
        if (this === target) return true;
        return this.children.some((c) => c.contains(target));
      },
      addEventListener() {},
    };
  }

  const elements = new Map([
    ["statusWrap", makeEl("div", "statusWrap")],
    ["statusBadge", makeEl("span", "statusBadge")],
    ["activityHero", makeEl("div", "activityHero")],
    ["inspectorIdle", makeEl("div", "inspectorIdle")],
    ["inspectorLoading", makeEl("div", "inspectorLoading")],
    ["inspectorLoadingText", makeEl("div", "inspectorLoadingText")],
    ["inspectorMediaSummary", makeEl("div", "inspectorMediaSummary")],
    ["inspectorConfig", makeEl("div", "inspectorConfig")],
    ["activitySection", makeEl("div", "activitySection")],
    ["backToProgressBtn", makeEl("button", "backToProgressBtn")],
    ["activityCount", makeEl("span", "activityCount")],
    ["mediaPreviewRow", makeEl("div", "mediaPreviewRow")],
    ["mediaThumb", makeEl("img", "mediaThumb")],
    ["mediaTitle", makeEl("div", "mediaTitle")],
    ["mediaPlatformTag", makeEl("div", "mediaPlatformTag")],
  ]);

  const extractFn = (name) => {
    const start = appJs.indexOf(`function ${name}(`);
    let depth = 0, i = appJs.indexOf("{", start);
    for (; i < appJs.length; i++) {
      if (appJs[i] === "{") depth++;
      else if (appJs[i] === "}") { depth--; if (depth === 0) break; }
    }
    return appJs.slice(start, i + 1);
  };

  const taskA = createActivityTask({
    id: "task-a",
    platform: "YouTube",
    title: "4K Video",
    qualityLabel: "Best (2160p)",
    status: TASK_STATUS.DOWNLOADING,
    mediaMeta: { platform: "YouTube", title: "4K Video", resolution: "2160p", estimatedSize: "200 MB" },
  });
  taskA.progress = 31;
  taskA.submissionKey = "https://youtube.com/watch?v=1::video::2160";

  const taskB = createActivityTask({
    id: "task-b",
    platform: "YouTube",
    title: "4K Video",
    qualityLabel: "Audio MP3",
    status: TASK_STATUS.QUEUED,
    mediaMeta: { platform: "YouTube", title: "4K Video", resolution: "Audio", estimatedSize: "5 MB" },
  });
  taskB.submissionKey = "https://youtube.com/watch?v=1::audio::audio";

  const sandbox = {
    document: {
      createElement: (tag) => makeEl(tag),
      getElementById: (id) => elements.get(id) || null,
    },
    btn: makeEl("button", "download"),
    cancelBtn: makeEl("button", "cancel"),
    status: makeEl("div", "status"),
    currentInspectorView: "progress",
    hasMediaSummary: true,
    currentMediaDraft: null,
    sourceInfo: { platform: "youtube", title: "4K Video" },
    activityTasks: [taskB, taskA],
    activeTaskId: "task-a",
    selectedTaskId: "task-b",
    draftStatusActive: false,
    activityHeroRefs: null,
    fileResolution: makeEl("strong"),
    fileFps: makeEl("strong"),
    fileSize: makeEl("strong"),
    fileInfo: makeEl("div"),
    applyCodecBadge: () => {},
    getCurrentSubmissionConfig: () => ({ submissionKey: taskB.submissionKey }),
    TASK_STATUS,
    applyTaskUpdate,
    isActiveTaskStatus,
    getStatusDisplay,
    getPendingQueuePosition,
    orderTasksForDisplay,
    formatElapsed,
    cancelTaskById: () => {},
    submitDownloadSnapshot: () => {},
    renderBottomDock: () => {},
  };

  const script = [
    extractFn("setStatus"),
    extractFn("syncDownloadButtonState"),
    extractFn("createHeroKvRow"),
    extractFn("ensureActivityHeroDom"),
    extractFn("renderMediaSummaryFromMeta"),
    extractFn("setInspectorView"),
    extractFn("selectTask"),
    extractFn("updateActivityTask"),
    extractFn("renderRightDock"),
    extractFn("renderMainWorkspaceForSelectedTask"),
    extractFn("renderActivityPanel"),
  ].join("\n");

  vm.runInNewContext(script, sandbox);

  // Scenario B: Select Task A (Downloading 31%) -> Main Workspace + Inspector + CancelBtn all switch to Task A
  sandbox.selectTask("task-a");
  assert.equal(elements.get("statusBadge").textContent, "DOWNLOADING");
  assert.ok(sandbox.status.textContent.includes("Best (2160p)"));
  assert.ok(sandbox.status.textContent.includes("31%"));
  assert.equal(sandbox.status.textContent.includes("Added to Queue"), false);
  assert.equal(sandbox.cancelBtn.textContent, "Cancel Download");
  assert.equal(sandbox.cancelBtn.dataset.targetTaskId, "task-a");
  assert.equal(sandbox.activityHeroRefs.badgeEl.textContent, "DOWNLOADING");
  assert.equal(sandbox.activityHeroRefs.pctEl.textContent, "31%");

  // Scenario C: Select Task B (Queued Position #1) -> Main Workspace + Inspector + CancelBtn all switch to Task B
  sandbox.selectTask("task-b");
  assert.equal(elements.get("statusBadge").textContent, "QUEUED");
  assert.ok(sandbox.status.textContent.includes("Audio MP3"));
  assert.ok(sandbox.status.textContent.includes("Position #1"));
  assert.equal(sandbox.cancelBtn.textContent, "Cancel Queued Download");
  assert.equal(sandbox.cancelBtn.dataset.targetTaskId, "task-b");
  assert.equal(sandbox.activityHeroRefs.badgeEl.textContent, "QUEUED");
  assert.equal(sandbox.activityHeroRefs.queuePos.val.textContent, "#1");

  // Scenario D: Switch back to Task A, background update raises Task A to 47%
  sandbox.selectTask("task-a");
  sandbox.updateActivityTask("task-a", { progress: 47 });
  assert.equal(elements.get("statusBadge").textContent, "DOWNLOADING");
  assert.ok(sandbox.status.textContent.includes("47%"));
  assert.equal(sandbox.activityHeroRefs.pctEl.textContent, "47%");
  assert.equal(taskB.status, TASK_STATUS.QUEUED);
  assert.equal(taskB.progress, 0);

  // Scenario E: New URL draft active -> background progress on Task A must not overwrite draft status
  sandbox.draftStatusActive = true;
  sandbox.setStatus("Analyzing media URL…", "info", "ANALYZING");
  sandbox.updateActivityTask("task-a", { progress: 62 });
  assert.equal(elements.get("statusBadge").textContent, "ANALYZING");
  assert.equal(sandbox.activityHeroRefs.pctEl.textContent, "62%");
});

test("Idle State: initial empty workspace displays IDLE instead of WORKING", async () => {
  const vm = await import("node:vm");
  const html = fs.readFileSync(path.resolve("..", "public", "index.html"), "utf8");
  const appJs = fs.readFileSync(path.resolve("..", "public", "app.js"), "utf8");

  assert.ok(html.includes('<span id="statusBadge" class="status-badge info">IDLE</span>'));
  assert.ok(html.includes('<div id="status" class="status-text">Paste a link</div>'));
  assert.equal(appJs.includes('"WORKING"'), false);

  const extractFn = (name) => {
    const start = appJs.indexOf(`function ${name}(`);
    let depth = 0, i = appJs.indexOf("{", start);
    for (; i < appJs.length; i++) {
      if (appJs[i] === "{") depth++;
      else if (appJs[i] === "}") { depth--; if (depth === 0) break; }
    }
    return appJs.slice(start, i + 1);
  };

  const statusBadge = { textContent: "", classList: { add() {}, remove() {} } };
  const statusWrap = { classList: { add() {}, remove() {} } };
  const statusEl = { textContent: "", style: {} };
  const btnEl = { disabled: false, style: {} };

  const sandbox = {
    document: {
      getElementById: (id) => (id === "statusBadge" ? statusBadge : id === "statusWrap" ? statusWrap : null),
    },
    status: statusEl,
    btn: btnEl,
  };

  vm.runInNewContext([extractFn("setStatus"), extractFn("disableDownload")].join("\n"), sandbox);

  // Initial empty state
  sandbox.disableDownload(true, "Paste a link");
  assert.equal(statusEl.textContent, "Paste a link");
  assert.equal(statusBadge.textContent, "IDLE");

  // Unsubmitted valid URL -> READY TO ANALYZE (not DOWNLOADING or WORKING)
  sandbox.setStatus("Waiting…", "info", "READY TO ANALYZE");
  assert.equal(statusBadge.textContent, "READY TO ANALYZE");

  // Analysis active -> ANALYZING
  sandbox.setStatus("Analyzing media URL…", "info", "ANALYZING");
  assert.equal(statusBadge.textContent, "ANALYZING");

  // Reset back to idle -> IDLE
  sandbox.disableDownload(true, "Paste a link", "IDLE");
  assert.equal(statusEl.textContent, "Paste a link");
  assert.equal(statusBadge.textContent, "IDLE");
});

test("MSIX Packaging: manifests, assets, Store identity guard, and secret exclusions are valid", () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve("..", "package.json"), "utf8"));
  assert.ok(pkg.devDependencies["@microsoft/winappcli"]);
  assert.ok(pkg.scripts["build:msix:dev"]);
  assert.ok(pkg.scripts["build:msix:store"]);
  assert.ok(pkg.scripts["check:msix"]);

  const devManifest = fs.readFileSync(path.resolve("..", "msix", "dev", "Package.appxmanifest"), "utf8");
  assert.ok(devManifest.includes('xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"'));
  assert.ok(devManifest.includes('Executable="CoevasTerminal.exe"'));
  assert.ok(devManifest.includes("runFullTrust"));
  assert.ok(devManifest.includes('Publisher="CN=OpenrootSystems.Dev"'));

  const storeTpl = fs.readFileSync(path.resolve("..", "msix", "store", "Package.appxmanifest.template"), "utf8");
  assert.ok(storeTpl.includes('xmlns:uap="http://schemas.microsoft.com/appx/manifest/uap/windows10"'));
  assert.ok(storeTpl.includes("__IDENTITY_NAME__"));
  assert.equal(storeTpl.includes("OpenrootSystems.CoevasTerminal.Dev"), false);

  const exampleId = JSON.parse(fs.readFileSync(path.resolve("..", "config", "msix.store-identity.example.json"), "utf8"));
  assert.ok(exampleId.identityName.includes("REPLACE_WITH"));
  assert.equal(exampleId.processorArchitecture, "x64");

  const gitignore = fs.readFileSync(path.resolve("..", ".gitignore"), "utf8");
  assert.ok(gitignore.includes("*.pfx"));
  assert.ok(gitignore.includes("*.msix"));
  assert.ok(gitignore.includes("artifacts/"));
  assert.ok(gitignore.includes("config/msix.store-identity.json"));
});

test("Selected Quality Sync: Media Inspector, currentMediaDraft, and yt-dlp format stay synchronized", () => {
  const mb = (n) => Math.round(n * 1024 * 1024);
  const sourceInfo = {
    platform: "youtube",
    maxHeight: 2160,
    maxHeightAV1: 2160,
    maxHeightNoAV1: 2160,
    bestCodec: "VP9",
    bestCodecAV1: "AV1",
    codec: "VP9",
    availableHeights: [720, 1080, 2160],
    availableHeightsNoAV1: [720, 1080, 2160],
    h264Heights: [720, 1080],
    codecByHeight: { 2160: "VP9", 1080: "VP9", 720: "VP9" },
    sizeByHeight: { 2160: mb(226.24), 1080: mb(90), 720: mb(45) },
    formatCatalog: {
      audio: { formatId: "140", height: null, vcodec: "MP3", ext: "mp3", bytes: mb(4.5), isApprox: true },
      noAv1: {
        2160: { formatId: "313+140", height: 2160, vcodec: "VP9", ext: "webm", bytes: mb(226.24), isApprox: false },
        1080: { formatId: "248+140", height: 1080, vcodec: "VP9", ext: "webm", bytes: mb(88.5), isApprox: true },
        720:  { formatId: "247+140", height: 720, vcodec: "VP9", ext: "webm", bytes: mb(42.0), isApprox: true },
      },
      h264: {
        1080: { formatId: "137+140", height: 1080, vcodec: "H.264", ext: "mp4", bytes: mb(74.5), isApprox: false },
        720:  { formatId: "136+140", height: 720, vcodec: "H.264", ext: "mp4", bytes: mb(38.0), isApprox: false },
      },
      av1: {},
    },
  };

  // Test A: Initial 4K VP9 -> switch to h264-1080 updates resolution, codec, and size
  const best4k = resolveSelectedFormatMeta(sourceInfo, { mode: "video", quality: "best", allowAV1: false });
  assert.equal(best4k.resolution, "4K (2160p)");
  assert.equal(best4k.codec, "VP9");
  assert.equal(best4k.estimatedSize, "226.24 MB");

  const h264_1080 = resolveSelectedFormatMeta(sourceInfo, { mode: "video", quality: "h264-1080", allowAV1: false });
  assert.equal(h264_1080.resolution, "1080p");
  assert.equal(h264_1080.codec, "H.264");
  assert.equal(h264_1080.estimatedSize, "74.50 MB");
  assert.equal(h264_1080.formatId, "137+140");

  // Test B: Switch to 720p
  const vp9_720 = resolveSelectedFormatMeta(sourceInfo, { mode: "video", quality: "720", allowAV1: false });
  assert.equal(vp9_720.resolution, "720p");
  assert.equal(vp9_720.codec, "VP9");
  assert.equal(vp9_720.estimatedSize, "~42.00 MB");

  // Test C: Audio mode uses actual audio stream estimate, not video ratio
  const audioOnly = resolveSelectedFormatMeta(sourceInfo, { mode: "audio", quality: "best", allowAV1: false });
  assert.equal(audioOnly.resolution, "Audio only");
  assert.equal(audioOnly.codec, "MP3");
  assert.equal(audioOnly.estimatedSize, "~4.50 MB");

  // Test D: Missing filesize metadata -> "Estimate unavailable"
  const missingSizeInfo = {
    ...sourceInfo,
    sizeByHeight: {},
    formatCatalog: {
      audio: { formatId: null, height: null, vcodec: "MP3", ext: "mp3", bytes: null, isApprox: true },
      noAv1: {},
      h264: { 1080: { formatId: "137+140", height: 1080, vcodec: "H.264", ext: "mp4", bytes: null, isApprox: true } },
      av1: {},
    },
  };
  const noSize = resolveSelectedFormatMeta(missingSizeInfo, { mode: "video", quality: "h264-1080", allowAV1: false });
  assert.equal(noSize.resolution, "1080p");
  assert.equal(noSize.codec, "H.264");
  assert.equal(noSize.estimatedSize, "Estimate unavailable");

  // Test F: Backend yt-dlp format selector for h264-1080 enforces height=1080 and avc1
  const tiers = buildFormatTiers(1080, false, true, false);
  assert.ok(tiers[0].includes("[height=1080]"));
  assert.ok(tiers[0].includes("avc1"));
  assert.equal(tiers[0].includes("2160"), false);

  // Ensure app.js updates currentMediaDraft inside syncModeUI & syncs on config view
  const appJs = fs.readFileSync(path.resolve("..", "public", "app.js"), "utf8");
  const syncModeBody = appJs.split("function syncModeUI() {")[1].split("\nfunction ")[0];
  assert.ok(syncModeBody.includes("resolveSelectedFormatMeta"));
  assert.ok(syncModeBody.includes("currentMediaDraft = {"));
});

test("Clear URL Button: clears input, aborts pending probe, preserves active download, and refocuses", () => {
  const html = fs.readFileSync(path.resolve("..", "public", "index.html"), "utf8");
  const css  = fs.readFileSync(path.resolve("..", "public", "style.css"), "utf8");
  const appJs = fs.readFileSync(path.resolve("..", "public", "app.js"), "utf8");

  assert.ok(html.includes('id="clearUrlBtn"'));
  assert.ok(html.includes('aria-label="Clear URL"'));
  assert.ok(css.includes(".url-input-wrap"));
  assert.ok(css.includes(".url-clear-btn"));
  assert.ok(css.includes("padding-right: 36px"));
  const clearHoverRule = css.split(".url-clear-btn:hover {")[1].split("}")[0];
  assert.ok(clearHoverRule.includes("background: transparent"));
  assert.ok(clearHoverRule.includes("border: none"));
  assert.ok(clearHoverRule.includes("text-shadow:"));

  const clearFn = appJs.split("function clearTargetUrlInput() {")[1].split(/\r?\n\}\r?\n/)[0];
  assert.ok(clearFn.includes("probeRequestSeq += 1"));
  assert.ok(clearFn.includes("probeAbortController.abort()"));
  assert.ok(clearFn.includes('urlInput.value = ""'));
  assert.ok(clearFn.includes("urlInput?.focus()"));
  assert.equal(clearFn.includes("cancelTaskById"), false);
  assert.ok(appJs.includes("if (reqSeq !== probeRequestSeq || urlInput?.value.trim() !== url)"));
});

test("Dynamic 8K/5760p & High-FPS Discovery: supports 4320p, >4320p, 120/144/fractional FPS, and real formatId", () => {
  const mb = (n) => Math.round(n * 1024 * 1024);
  const source8k = {
    platform: "youtube",
    maxHeight: 5760,
    maxHeightAV1: 5760,
    maxHeightNoAV1: 4320,
    bestCodec: "VP9",
    bestCodecAV1: "AV1",
    availableHeights: [1080, 1440, 2160, 4320, 5760],
    availableHeightsNoAV1: [1080, 1440, 2160, 4320],
    formatCatalog: {
      audio: { formatId: "251", height: null, fps: null, vcodec: "MP3", ext: "mp3", bytes: mb(6), isApprox: true },
      variantsByHeight: {
        noAv1: {
          4320: [
            { formatId: "571-120", height: 4320, fps: 120, vcodec: "VP9", ext: "webm", bytes: mb(950), isApprox: true },
            { formatId: "571-60",  height: 4320, fps: 60,  vcodec: "VP9", ext: "webm", bytes: mb(620), isApprox: false },
          ],
          2160: [
            { formatId: "313-144", height: 2160, fps: 144,    vcodec: "VP9", ext: "webm", bytes: mb(410), isApprox: true },
            { formatId: "313-59",  height: 2160, fps: 59.94,  vcodec: "VP9", ext: "webm", bytes: mb(220), isApprox: false },
          ],
        },
        av1: {
          5760: [
            { formatId: "702", height: 5760, fps: 119.88, vcodec: "AV1", ext: "mp4", bytes: mb(1400), isApprox: true },
          ],
        },
        h264: {},
      },
    },
  };

  // Test D & E: Dynamic FPS discovery per resolution (no rounding of fractional FPS)
  assert.deepEqual(getAvailableFpsForSelection(source8k, { quality: "4320", allowAV1: false }), [120, 60]);
  assert.deepEqual(getAvailableFpsForSelection(source8k, { quality: "2160", allowAV1: false }), [144, 59.94]);
  assert.deepEqual(getAvailableFpsForSelection(source8k, { quality: "5760", allowAV1: true }), [119.88]);

  // Best Available is resolution-first: selects 5760p @ 119.88 FPS (enforcing AV1) even when allowAV1 is false
  const bestResFirst = resolveSelectedFormatMeta(source8k, { mode: "video", quality: "best", fps: "best", allowAV1: false });
  assert.equal(bestResFirst.resolution, "5760p");
  assert.equal(bestResFirst.fpsLabel, "119.88 FPS");
  assert.equal(bestResFirst.formatId, "702");
  assert.equal(bestResFirst.av1Required, true);
  assert.equal(bestResFirst.effectiveAllowAV1, true);

  // Manual 4320p @ 60 FPS selects exact formatId & size without forcing AV1
  const manual4320_60 = resolveSelectedFormatMeta(source8k, { mode: "video", quality: "4320", fps: "60", allowAV1: false });
  assert.equal(manual4320_60.formatId, "571-60");
  assert.equal(manual4320_60.estimatedSize, "620.00 MB");
  assert.equal(manual4320_60.av1Required, false);

  // Backend yt-dlp format selector uses explicit video+audio formatIds or fps filter without 2160p cap
  const [explicitTier] = buildFormatTiers(4320, false, false, false, 120, "571-120", "251");
  assert.equal(explicitTier, "571-120+251/571-120+ba/571-120");
  const [fpsTier] = buildFormatTiers(5760, true, false, false, 119.88, null);
  assert.match(fpsTier, /height=5760/);
  assert.match(fpsTier, /fps=119\.88/);
});

test("Intelligent AV1 Enforcement: auto-enables/locks when required, preserves userAllowAV1, and restores on switch", () => {
  const mb = (n) => Math.round(n * 1024 * 1024);
  const catalog = {
    platform: "youtube",
    maxHeight: 4320,
    maxHeightAV1: 4320,
    maxHeightNoAV1: 2160,
    availableHeights: [1440, 2160, 4320],
    availableHeightsNoAV1: [1440, 2160],
    formatCatalog: {
      audio: { formatId: "251", height: null, fps: null, vcodec: "MP3", ext: "mp3", bytes: mb(6), isApprox: true },
      variantsByHeight: {
        av1: {
          4320: [{ formatId: "571", height: 4320, fps: 60, vcodec: "AV1", ext: "mp4", bytes: mb(788.12), isApprox: true }],
          2160: [{ formatId: "401", height: 2160, fps: 60, vcodec: "AV1", ext: "mp4", bytes: mb(190), isApprox: true }],
        },
        noAv1: {
          4320: [{ formatId: "313-30", height: 4320, fps: 30, vcodec: "H.264", ext: "mp4", bytes: mb(520), isApprox: false }],
          2160: [{ formatId: "299-120", height: 2160, fps: 120, vcodec: "H.264", ext: "mp4", bytes: mb(310), isApprox: false },
                 { formatId: "299-60", height: 2160, fps: 60, vcodec: "H.264", ext: "mp4", bytes: mb(220), isApprox: false }],
          1440: [{ formatId: "271", height: 1440, fps: 60, vcodec: "H.264", ext: "mp4", bytes: mb(110), isApprox: false }],
        },
        h264: {},
      },
    },
  };

  // Test D: 4320p60 is AV1-only -> av1Required=true; 4320p30 has H.264 -> av1Required=false
  const res4320_60 = resolveSelectedFormatMeta(catalog, { mode: "video", quality: "4320", fps: "60", allowAV1: false });
  assert.equal(res4320_60.available, true);
  assert.equal(res4320_60.av1Required, true);
  assert.equal(res4320_60.effectiveAllowAV1, true);
  assert.equal(res4320_60.codec, "AV1");
  assert.equal(res4320_60.formatId, "571");

  const res4320_30 = resolveSelectedFormatMeta(catalog, { mode: "video", quality: "4320", fps: "30", allowAV1: false });
  assert.equal(res4320_30.available, true);
  assert.equal(res4320_30.av1Required, false);
  assert.equal(res4320_30.effectiveAllowAV1, false);
  assert.equal(res4320_30.codec, "H.264");
  assert.equal(res4320_30.formatId, "313-30");

  // Test C & E: 2160p60 has both AV1 and H.264 -> user preference (false) restored, H.264 preferred
  const res2160_60 = resolveSelectedFormatMeta(catalog, { mode: "video", quality: "2160", fps: "60", allowAV1: false });
  assert.equal(res2160_60.av1Required, false);
  assert.equal(res2160_60.effectiveAllowAV1, false);
  assert.equal(res2160_60.codec, "H.264");
  assert.equal(res2160_60.formatId, "299-60");

  // Test F: Best Available prioritizes 4320p60 AV1 over 2160p120 H.264 even with allowAV1=false
  const best = resolveSelectedFormatMeta(catalog, { mode: "video", quality: "best", fps: "best", allowAV1: false });
  assert.equal(best.resolution, "8K (4320p)");
  assert.equal(best.fpsLabel, "60 FPS");
  assert.equal(best.av1Required, true);
  assert.equal(best.formatId, "571");

  // Test G: Absent resolution (5760p) never fabricates availability
  const absent = resolveSelectedFormatMeta(catalog, { mode: "video", quality: "5760", fps: "best", allowAV1: false });
  assert.equal(absent.available, false);
  assert.equal(absent.codec, "Unavailable");
  assert.equal(absent.formatId, null);

  // Verify UI lock badge, notice, and non-destructive userAllowAV1 wiring
  const html = fs.readFileSync(path.resolve("..", "public", "index.html"), "utf8");
  const appJs = fs.readFileSync(path.resolve("..", "public", "app.js"), "utf8");
  assert.ok(html.includes('id="av1RequiredBadge"'));
  assert.ok(html.includes('id="av1Notice"'));
  assert.ok(appJs.includes("let userAllowAV1"));
  assert.ok(appJs.includes("let isAv1Locked"));
  assert.ok(appJs.includes("syncAv1LockUI(resolved)"));
  assert.ok(appJs.includes("AV1 cannot be disabled because the selected resolution and frame rate are only available in AV1 for this video."));
});
