import fs from "fs";
import path from "path";
import electronUpdater from "electron-updater";

export const GITHUB_OWNER = "COMEONSOM";
export const GITHUB_REPO = "openroot-coevas-terminal";
export const RELEASES_BASE_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;

export function parseSemver(version = "0.0.0") {
  const clean = String(version || "").trim().replace(/^v/i, "");
  const [core, pre = ""] = clean.split("-", 2);
  const parts = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
  return {
    major: parts[0] || 0,
    minor: parts[1] || 0,
    patch: parts[2] || 0,
    prerelease: pre.trim(),
  };
}

export function compareSemver(a = "0.0.0", b = "0.0.0") {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (const key of ["major", "minor", "patch"]) {
    if (pa[key] > pb[key]) return 1;
    if (pa[key] < pb[key]) return -1;
  }
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  return 0;
}

export function isMsixPackageEnvironment({
  windowsStore = Boolean(process.windowsStore),
  execPath = process.execPath,
  existsSync = fs.existsSync,
} = {}) {
  if (windowsStore) return true;
  if (/\\WindowsApps\\/i.test(String(execPath || ""))) return true;
  try {
    const manifestPath = path.join(path.dirname(String(execPath || "")), "AppxManifest.xml");
    if (manifestPath && existsSync(manifestPath)) return true;
  } catch {}
  return false;
}

export function detectUpdateEligibility({
  isPackaged = false,
  windowsStore = Boolean(process.windowsStore),
  execPath = process.execPath,
  existsSync = fs.existsSync,
} = {}) {
  if (!isPackaged) {
    return {
      eligible: false,
      channel: "development",
      reason: "Automatic updates are disabled in development mode.",
    };
  }
  if (isMsixPackageEnvironment({ windowsStore, execPath, existsSync })) {
    return {
      eligible: false,
      channel: "msix-store",
      reason: "Updates for Microsoft Store (MSIX) installations are managed by Microsoft Store.",
    };
  }
  return {
    eligible: true,
    channel: "nsis-github",
    reason: null,
  };
}

export function formatUpdaterError(err) {
  const msg = String(err?.message || err || "");
  const lower = msg.toLowerCase();
  if (/enotfound|eai_again|etimedout|econnrefused|econnreset|err_internet_disconnected|network|socket/.test(lower)) {
    return "No internet connection. Update checking will be available again when you reconnect.";
  }
  if (/429|rate limit/.test(lower)) {
    return "GitHub update service is temporarily rate-limited. Please try again later.";
  }
  if (/404|latest\.yml|cannot find|no published versions/.test(lower)) {
    return "Update information is temporarily unavailable. Please try again later.";
  }
  if (/sha512|checksum|integrity|digest/.test(lower)) {
    return "Downloaded update failed integrity verification. Please retry the download.";
  }
  if (/enospc|no space|disk/.test(lower)) {
    return "Insufficient disk space to download the update.";
  }
  return "Update operation failed. You can retry later.";
}

export function isValidReleaseNotesUrl(rawUrl = "") {
  try {
    const u = new URL(String(rawUrl));
    return u.protocol === "https:"
      && u.hostname.toLowerCase() === "github.com"
      && u.pathname.startsWith(`/${GITHUB_OWNER}/${GITHUB_REPO}/releases`);
  } catch {
    return false;
  }
}

export function createUpdateManager({
  app,
  autoUpdater,
  getWindows = () => [],
  onBeforeInstall = null,
  eligibilityOverride = null,
} = {}) {
  const currentVersion = app?.getVersion ? app.getVersion() : "0.0.0";
  const eligibility = eligibilityOverride || detectUpdateEligibility({
    isPackaged: Boolean(app?.isPackaged),
    windowsStore: Boolean(process.windowsStore),
    execPath: process.execPath,
  });
  const updater = autoUpdater !== undefined
    ? autoUpdater
    : (eligibility.eligible ? electronUpdater.autoUpdater : null);

  const state = {
    status: eligibility.eligible ? "idle" : "unsupported",
    currentVersion,
    latestVersion: null,
    releaseDate: null,
    releaseNotesUrl: RELEASES_BASE_URL,
    progress: { percent: 0, bytesPerSecond: 0, transferred: 0, total: 0 },
    error: null,
    dismissed: false,
    channel: eligibility.channel,
    eligible: eligibility.eligible,
    reason: eligibility.reason,
  };

  let isChecking = false;
  let isDownloading = false;
  let isInstalling = false;
  let startupChecked = false;
  let dismissedVersion = null;

  function broadcast(channel, payload) {
    for (const win of getWindows()) {
      try {
        if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
          win.webContents.send(channel, payload);
        }
      } catch {}
    }
  }

  function emitStatus(patch = {}) {
    Object.assign(state, patch);
    const snapshot = getState();
    broadcast("updater:status", snapshot);
    return snapshot;
  }

  function getState() {
    return {
      ...state,
      progress: { ...state.progress },
    };
  }

  if (updater) {
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;
    updater.logger = {
      info: () => {},
      warn: (m) => console.warn("[Updater]", String(m || "").slice(0, 200)),
      error: (m) => console.error("[Updater]", String(m || "").slice(0, 200)),
    };

    if (typeof updater.on === "function") {
      updater.on("checking-for-update", () => {
        emitStatus({ status: "checking", error: null });
      });

      updater.on("update-available", (info = {}) => {
        isChecking = false;
        const latestVersion = String(info.version || "").trim() || null;
        if (latestVersion && compareSemver(latestVersion, currentVersion) <= 0) {
          emitStatus({ status: "not-available", latestVersion: currentVersion, error: null });
          return;
        }
        const tagUrl = latestVersion
          ? `${RELEASES_BASE_URL}/tag/v${encodeURIComponent(latestVersion)}`
          : RELEASES_BASE_URL;
        emitStatus({
          status: "available",
          latestVersion,
          releaseDate: info.releaseDate || null,
          releaseNotesUrl: tagUrl,
          error: null,
          dismissed: Boolean(latestVersion && dismissedVersion === latestVersion),
        });
      });

      updater.on("update-not-available", () => {
        isChecking = false;
        emitStatus({
          status: "not-available",
          latestVersion: currentVersion,
          error: null,
          dismissed: false,
        });
      });

      updater.on("download-progress", (p = {}) => {
        const progress = {
          percent: Math.min(100, Math.max(0, Number(p.percent) || 0)),
          bytesPerSecond: Number(p.bytesPerSecond) || 0,
          transferred: Number(p.transferred) || 0,
          total: Number(p.total) || 0,
        };
        state.status = "downloading";
        state.progress = progress;
        broadcast("updater:progress", progress);
        emitStatus({ status: "downloading", progress, error: null });
      });

      updater.on("update-downloaded", (info = {}) => {
        isDownloading = false;
        const latestVersion = String(info.version || state.latestVersion || "").trim() || null;
        emitStatus({
          status: "downloaded",
          latestVersion,
          progress: { ...state.progress, percent: 100 },
          error: null,
          dismissed: false,
        });
      });

      updater.on("error", (err) => {
        isChecking = false;
        isDownloading = false;
        emitStatus({
          status: "error",
          error: formatUpdaterError(err),
        });
      });
    }
  }

  async function checkForUpdates({ manual = false } = {}) {
    if (!eligibility.eligible || !updater) {
      return getState();
    }
    if (isChecking || isDownloading || state.status === "downloaded") {
      return getState();
    }
    if (manual) {
      dismissedVersion = null;
      state.dismissed = false;
    }
    isChecking = true;
    emitStatus({ status: "checking", error: null });
    try {
      await updater.checkForUpdates();
    } catch (err) {
      isChecking = false;
      emitStatus({ status: "error", error: formatUpdaterError(err) });
    } finally {
      isChecking = false;
    }
    return getState();
  }

  async function downloadUpdate() {
    if (!eligibility.eligible || !updater) {
      return { ok: false, error: eligibility.reason, state: getState() };
    }
    if (isDownloading) {
      return { ok: false, error: "Update download is already in progress.", state: getState() };
    }
    if (state.status === "downloaded") {
      return { ok: true, state: getState() };
    }
    if (state.status !== "available" && state.status !== "error") {
      return { ok: false, error: "No downloadable update is currently available.", state: getState() };
    }
    isDownloading = true;
    emitStatus({
      status: "downloading",
      progress: { percent: 0, bytesPerSecond: 0, transferred: 0, total: 0 },
      error: null,
      dismissed: false,
    });
    try {
      await updater.downloadUpdate();
      return { ok: true, state: getState() };
    } catch (err) {
      isDownloading = false;
      const msg = formatUpdaterError(err);
      emitStatus({ status: "error", error: msg });
      return { ok: false, error: msg, state: getState() };
    }
  }

  async function installUpdate() {
    if (!eligibility.eligible || !updater) {
      return { ok: false, error: eligibility.reason };
    }
    if (isInstalling) {
      return { ok: false, error: "Installation already in progress." };
    }
    if (state.status !== "downloaded") {
      return { ok: false, error: "Update has not finished downloading yet." };
    }
    isInstalling = true;
    try {
      if (typeof onBeforeInstall === "function") {
        await onBeforeInstall();
      }
      updater.quitAndInstall(false, true);
      return { ok: true };
    } catch (err) {
      isInstalling = false;
      const msg = formatUpdaterError(err);
      emitStatus({ status: "error", error: msg });
      return { ok: false, error: msg };
    }
  }

  function dismissNotification() {
    if (state.latestVersion) {
      dismissedVersion = state.latestVersion;
    }
    return emitStatus({ dismissed: true });
  }

  function scheduleStartupCheck(delayMs = 5000) {
    if (!eligibility.eligible || startupChecked) return null;
    startupChecked = true;
    const timer = setTimeout(() => {
      checkForUpdates({ manual: false }).catch(() => {});
    }, delayMs);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  }

  return {
    getState,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    dismissNotification,
    scheduleStartupCheck,
  };
}
