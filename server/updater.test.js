import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import {
  compareSemver,
  createUpdateManager,
  detectUpdateEligibility,
  formatUpdaterError,
  isValidReleaseNotesUrl,
} from "../electron/updater.js";

function makeMockAutoUpdater() {
  const emitter = new EventEmitter();
  emitter.checkCalls = 0;
  emitter.downloadCalls = 0;
  emitter.installCalls = [];
  emitter.checkForUpdates = async () => {
    emitter.checkCalls += 1;
    return { updateInfo: null };
  };
  emitter.downloadUpdate = async () => {
    emitter.downloadCalls += 1;
    return [];
  };
  emitter.quitAndInstall = (isSilent, isForceRunAfter) => {
    emitter.installCalls.push({ isSilent, isForceRunAfter });
  };
  return emitter;
}

function makeFakeWindow() {
  const sent = [];
  return {
    sent,
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel, payload) => sent.push({ channel, payload }),
    },
  };
}

test("Updater: version comparison, error formatting, and release-notes URL validation", () => {
  assert.equal(compareSemver("1.10.1", "1.10.0"), 1);
  assert.equal(compareSemver("1.10.0", "1.10.1"), -1);
  assert.equal(compareSemver("1.10.1", "1.10.1"), 0);
  assert.equal(compareSemver("1.10.1", "1.10.1-beta.1"), 1);

  assert.match(formatUpdaterError(new Error("getaddrinfo ENOTFOUND github.com")), /No internet connection/i);
  assert.match(formatUpdaterError(new Error("SHA512 checksum mismatch")), /integrity verification/i);
  assert.match(formatUpdaterError(new Error("HTTP 404 Cannot find latest.yml")), /temporarily unavailable/i);

  assert.equal(isValidReleaseNotesUrl("https://github.com/COMEONSOM/openroot-coevas-terminal/releases/tag/v1.10.1"), true);
  assert.equal(isValidReleaseNotesUrl("https://evil.example.com/releases"), false);
});

test("Updater: development builds and MSIX Store installations never trigger GitHub NSIS updater", async () => {
  const devElig = detectUpdateEligibility({ isPackaged: false });
  assert.equal(devElig.eligible, false);
  assert.equal(devElig.channel, "development");

  const msixStoreFlag = detectUpdateEligibility({ isPackaged: true, windowsStore: true, execPath: "C:\\App\\CoevasTerminal.exe", existsSync: () => false });
  assert.equal(msixStoreFlag.eligible, false);
  assert.equal(msixStoreFlag.channel, "msix-store");

  const msixManifest = detectUpdateEligibility({ isPackaged: true, windowsStore: false, execPath: "C:\\WindowsApps\\Openroot\\CoevasTerminal.exe", existsSync: () => true });
  assert.equal(msixManifest.eligible, false);
  assert.equal(msixManifest.channel, "msix-store");

  const mockUpdater = makeMockAutoUpdater();
  const mgr = createUpdateManager({
    app: { isPackaged: false, getVersion: () => "1.10.0" },
    autoUpdater: mockUpdater,
  });
  assert.equal(mgr.scheduleStartupCheck(1), null);
  const st = await mgr.checkForUpdates({ manual: true });
  assert.equal(st.eligible, false);
  assert.equal(mockUpdater.checkCalls, 0);
});

test("Updater: full NSIS lifecycle (available -> later -> download -> progress -> downloaded -> quitAndInstall)", async () => {
  const mockUpdater = makeMockAutoUpdater();
  const win = makeFakeWindow();
  let beforeInstallCalled = 0;

  const mgr = createUpdateManager({
    app: { isPackaged: true, getVersion: () => "1.10.0" },
    autoUpdater: mockUpdater,
    getWindows: () => [win],
    eligibilityOverride: { eligible: true, channel: "nsis-github", reason: null },
    onBeforeInstall: async () => { beforeInstallCalled += 1; },
  });

  assert.equal(mockUpdater.autoDownload, false);
  assert.equal(mockUpdater.autoInstallOnAppQuit, false);
  assert.equal(mockUpdater.allowPrerelease, false);
  assert.equal(mockUpdater.allowDowngrade, false);

  // Test A: No update available
  await mgr.checkForUpdates({ manual: true });
  mockUpdater.emit("update-not-available", { version: "1.10.0" });
  assert.equal(mgr.getState().status, "not-available");

  // Test B: Update available
  await mgr.checkForUpdates({ manual: true });
  mockUpdater.emit("update-available", { version: "1.10.1" });
  assert.equal(mgr.getState().status, "available");
  assert.equal(mgr.getState().latestVersion, "1.10.1");
  assert.equal(mockUpdater.downloadCalls, 0);

  // Test C: User selects Later
  const dismissed = mgr.dismissNotification();
  assert.equal(dismissed.dismissed, true);
  assert.equal(mockUpdater.downloadCalls, 0);

  // Test D & E: User selects Download Update + progress
  const dlPromise = mgr.downloadUpdate();
  assert.equal(mockUpdater.downloadCalls, 1);
  // Duplicate download blocked
  const dupDl = await mgr.downloadUpdate();
  assert.equal(dupDl.ok, false);
  await dlPromise;

  mockUpdater.emit("download-progress", { percent: 45.2, transferred: 120000000, total: 270000000, bytesPerSecond: 5000000 });
  assert.equal(mgr.getState().status, "downloading");
  assert.equal(Math.round(mgr.getState().progress.percent), 45);
  assert.ok(win.sent.some((m) => m.channel === "updater:progress" && Math.round(m.payload.percent) === 45));

  // Test F: Download completed
  mockUpdater.emit("update-downloaded", { version: "1.10.1" });
  assert.equal(mgr.getState().status, "downloaded");

  // Test G: Restart & Install runs once and blocks duplicates
  const inst1 = await mgr.installUpdate();
  const inst2 = await mgr.installUpdate();
  assert.equal(inst1.ok, true);
  assert.equal(inst2.ok, false);
  assert.equal(beforeInstallCalled, 1);
  assert.deepEqual(mockUpdater.installCalls, [{ isSilent: false, isForceRunAfter: true }]);
});

test("Updater: network error handling & GitHub publish configuration in package.json", async () => {
  const mockUpdater = makeMockAutoUpdater();
  mockUpdater.checkForUpdates = async () => {
    throw new Error("getaddrinfo ENOTFOUND api.github.com");
  };
  const mgr = createUpdateManager({
    app: { isPackaged: true, getVersion: () => "1.10.0" },
    autoUpdater: mockUpdater,
    eligibilityOverride: { eligible: true, channel: "nsis-github", reason: null },
  });

  const st = await mgr.checkForUpdates({ manual: true });
  assert.equal(st.status, "error");
  assert.match(st.error, /No internet connection/i);

  const pkg = JSON.parse(fs.readFileSync(path.resolve("..", "package.json"), "utf8"));
  assert.ok(pkg.dependencies["electron-updater"]);
  assert.equal(pkg.build.publish[0].provider, "github");
  assert.equal(pkg.build.publish[0].owner, "COMEONSOM");
  assert.equal(pkg.build.publish[0].repo, "openroot-coevas-terminal");
  assert.equal(pkg.build.publish[0].channel, "latest");

  const preload = fs.readFileSync(path.resolve("..", "electron", "preload.js"), "utf8");
  assert.ok(preload.includes("updater:check"));
  assert.ok(preload.includes("updater:download"));
  assert.ok(preload.includes("updater:install"));
  assert.equal(preload.includes("setFeedURL"), false);
});
