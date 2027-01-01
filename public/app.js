// =====================================================
// COEVAS CONTROL SURFACE — app.js
// PRODUCTION BUILD — All platforms + full error handling
// =====================================================


import { THEME_REGISTRY, applyThemeById, loadSavedThemeId } from "./themes.js";
import {
  TASK_STATUS,
  applyTaskUpdate,
  buildSubmissionKey,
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
} from "./activityModel.js";

const btn              = document.getElementById("download");
const cancelBtn        = document.getElementById("cancel");
const status           = document.getElementById("status");

const progress         = document.getElementById("progress");
const bar              = document.getElementById("bar");
const percentText      = document.getElementById("percent");

const logsBox          = document.getElementById("logs");
const fileInfo         = document.getElementById("fileInfo");

const fileResolution   = document.getElementById("fileResolution");
const fileFps          = document.getElementById("fileFps");
const fileSize         = document.getElementById("fileSize");
const codecBadge       = document.getElementById("codecBadge");

const urlInput         = document.getElementById("url");
const clearUrlBtn      = document.getElementById("clearUrlBtn");
const qualitySelect    = document.getElementById("quality");
const fpsSelect        = document.getElementById("fpsSelect");
const fpsRow           = document.getElementById("fpsRow");
const maxQualityToggle = document.getElementById("maxQuality");

const modeSelect       = document.getElementById("mode");
const platformIcon     = document.getElementById("platformIcon");
const platformText     = document.getElementById("platformText");
const carouselNote     = document.getElementById("carouselNote");

let logSource          = null;
let progressSource     = null;
let isRunning          = false;
let sourceInfo         = null;
let probeDebounceTimer = null;
let probeAbortController = null;
let probeRequestSeq    = 0;
let userAllowAV1       = Boolean(maxQualityToggle?.checked);
let isAv1Locked        = false;

const av1RequiredBadge = document.getElementById("av1RequiredBadge");
const av1Notice        = document.getElementById("av1Notice");

function preferredBestHeight(info, allowAV1 = true) {
  if (!info) return null;
  const av1H = info.maxHeightAV1 ?? info.maxHeight ?? 0;
  const noAv1H = info.maxHeightNoAV1 ?? info.maxHeight ?? 0;
  const maxAny = Math.max(av1H, noAv1H);
  if (maxAny > 0) return maxAny;
  return allowAV1 ? (info.maxHeightAV1 ?? info.maxHeight ?? null) : (info.maxHeightNoAV1 ?? info.maxHeight ?? null);
}

const qualityRow    = qualitySelect?.closest(".field")  || qualitySelect?.parentElement;
const av1ToggleWrap = maxQualityToggle?.closest(".toggle") || maxQualityToggle?.parentElement;


/* =====================================================
   PLATFORM DETECT
===================================================== */
function detectPlatform(url) {
  const u = (url || "").toLowerCase();

  if (u.includes("youtube.com")   || u.includes("youtu.be"))
    return { name: "YouTube",   icon: "/icons/youtube.svg",   type: "youtube" };

  if (u.includes("facebook.com")  || u.includes("fb.watch"))
    return { name: "Facebook",  icon: "/icons/facebook.svg",  type: "meta" };

  if (u.includes("instagram.com") || u.includes("instagr.am"))
    return { name: "Instagram", icon: "/icons/instagram.svg", type: "meta" };

  if (u.includes("threads.net")   || u.includes("threads.com"))
    return { name: "Threads",   icon: "/icons/threads.svg",   type: "meta" };

  // ✅ matches all Terabox domains — same order as server.js
  if (
    u.includes("teraboxapp.com") ||
    u.includes("terabox.app")    ||
    u.includes("terabox.com")    ||
    u.includes("1024tera.com")
  )
    return { name: "Terabox", icon: "/icons/terabox.svg", type: "terabox" };

  return { name: "Paste a link", icon: "/icons/default.svg", type: "unknown" };
}


/* =====================================================
   META TYPE DETECT
===================================================== */
function detectMetaType(url) {
  const u = (url || "").toLowerCase();
  if (u.includes("/reel/") || u.includes("/video/") || u.includes("/tv/")) return "video";
  if (u.includes("/p/"))    return "carousel";
  if (u.includes("/post/")) return isThreadsUrl(url) ? "carousel" : "video";
  return "unknown";
}


/* =====================================================
   IS THREADS?
===================================================== */
function isThreadsUrl(url) {
  const u = (url || "").toLowerCase();
  return u.includes("threads.net") || u.includes("threads.com");
}


/* =====================================================
   MODE DROPDOWN CONTROL
===================================================== */
function updateModeOptions() {
  if (!modeSelect) return;

  const url      = urlInput.value.trim();
  const { type } = detectPlatform(url);

  for (const opt of modeSelect.options) {
    opt.disabled      = false;
    opt.style.opacity = "1";
  }

  // Terabox treated like YouTube — no carousel mode
  if (type === "youtube" || type === "terabox") {
    for (const opt of modeSelect.options) {
      if (opt.value === "carousel") {
        opt.disabled      = true;
        opt.style.opacity = "0.4";
      }
    }
    if (modeSelect.value === "carousel") modeSelect.value = "video";
    return;
  }

  if (type === "meta") {
    const metaType = detectMetaType(url);

    if (metaType === "video") {
      for (const opt of modeSelect.options) {
        if (opt.value === "carousel") {
          opt.disabled      = true;
          opt.style.opacity = "0.4";
        }
      }
      if (modeSelect.value === "carousel") modeSelect.value = "video";
      return;
    }

    if (metaType === "carousel") {
      for (const opt of modeSelect.options) {
        if (opt.value === "video" || opt.value === "audio") {
          opt.disabled      = true;
          opt.style.opacity = "0.4";
        }
      }
      modeSelect.value = "carousel";
      return;
    }

    if (modeSelect.value === "carousel") modeSelect.value = "video";
  }
}


/* =====================================================
   AUDIO / VIDEO UI SYNC — reflects selected quality
===================================================== */
function syncFpsOptions() {
  if (!fpsSelect) return;
  const mode     = modeSelect?.value || "video";
  const quality  = qualitySelect?.value || "best";
  const allowAV1 = Boolean(maxQualityToggle?.checked);
  const fpsList  = (mode === "video" && sourceInfo?.platform === "youtube")
    ? getAvailableFpsForSelection(sourceInfo, { quality, allowAV1 })
    : [];

  const prevVal = fpsSelect.value;
  fpsSelect.innerHTML = "";

  const bestOpt = document.createElement("option");
  bestOpt.value = "best";
  bestOpt.text  = fpsList.length > 0
    ? `Highest Available (${formatFpsLabel(fpsList[0])})`
    : "Highest Available FPS";
  fpsSelect.appendChild(bestOpt);

  for (const f of fpsList) {
    const opt = document.createElement("option");
    opt.value = String(f);
    opt.text  = formatFpsLabel(f);
    fpsSelect.appendChild(opt);
  }

  const hasPrev = prevVal && [...fpsSelect.options].some((o) => o.value === prevVal);
  fpsSelect.value = hasPrev ? prevVal : "best";
  fpsSelect.disabled = fpsList.length === 0;
  fpsSelect.style.opacity = fpsList.length === 0 ? "0.6" : "1";
}

function syncAv1LockUI(resolved) {
  const required = Boolean(resolved?.av1Required);
  isAv1Locked = required;

  if (maxQualityToggle) {
    if (required) {
      maxQualityToggle.checked = true;
      maxQualityToggle.setAttribute("aria-disabled", "true");
      maxQualityToggle.dataset.locked = "true";
    } else {
      maxQualityToggle.checked = userAllowAV1;
      maxQualityToggle.removeAttribute("aria-disabled");
      delete maxQualityToggle.dataset.locked;
    }
  }

  if (av1RequiredBadge) {
    av1RequiredBadge.style.display = required ? "inline-flex" : "none";
  }

  if (av1Notice) {
    if (required) {
      av1Notice.textContent = `AV1 is required for ${resolved.resolution} on this video. This resolution is only available in AV1 format, so AV1 cannot be disabled while this quality is selected.`;
      av1Notice.style.display = "block";
    } else if (resolved && resolved.available === false) {
      av1Notice.textContent = "No compatible downloadable format is available for this resolution and frame rate. Choose another available option.";
      av1Notice.style.display = "block";
    } else {
      av1Notice.textContent = "";
      av1Notice.style.display = "none";
    }
  }
}

function syncModeUI() {
  const mode     = modeSelect?.value || "video";
  const quality  = qualitySelect?.value || "best";
  const fps      = fpsSelect?.value || "best";
  const isAudio  = mode === "audio";
  const showFps  = !isAudio && sourceInfo?.platform === "youtube";

  if (isAudio) {
    if (qualityRow)    qualityRow.style.display    = "none";
    if (fpsRow)        fpsRow.style.display        = "none";
    if (av1ToggleWrap) av1ToggleWrap.style.display = "none";
    syncAv1LockUI(null);
  } else {
    if (qualityRow)    qualityRow.style.display    = "";
    if (fpsRow)        fpsRow.style.display        = showFps ? "" : "none";
    if (av1ToggleWrap) av1ToggleWrap.style.display = "";
  }

  if (!sourceInfo) {
    if (!isAudio) syncAv1LockUI(null);
    return;
  }

  const resolved = resolveSelectedFormatMeta(sourceInfo, { mode, quality, fps, allowAV1: userAllowAV1 });
  syncAv1LockUI(resolved);

  if (fileResolution) fileResolution.textContent = resolved.resolution;
  if (fileFps)        fileFps.textContent        = resolved.fpsLabel || "Not reported";
  applyCodecBadge(resolved.codec);
  if (fileSize) fileSize.textContent = resolved.estimatedSize;

  if (currentMediaDraft) {
    currentMediaDraft = {
      ...currentMediaDraft,
      resolution: resolved.resolution,
      fpsLabel: resolved.fpsLabel || "Not reported",
      fps: resolved.fps || null,
      codec: resolved.codec,
      estimatedSize: resolved.estimatedSize,
      formatId: resolved.formatId || null,
    };
  }
}


/* =====================================================
   UI HELPERS
===================================================== */
function updatePlatformBadge() {
  const { name, icon } = detectPlatform(urlInput.value);
  if (platformIcon) platformIcon.src         = icon;
  if (platformText) platformText.textContent = name;
}

function setStatus(msg, type = "info", badgeLabel = null) {
  if (!status) return;
  status.textContent = msg;
  status.style.color =
    type === "error"   ? "var(--color-danger)" :
    type === "success" ? "var(--color-success)" :
    "var(--color-text-secondary)";

  const wrap = document.getElementById("statusWrap");
  if (wrap) {
    wrap.classList.remove("state-info", "state-success", "state-error");
    wrap.classList.add(type === "error" ? "state-error" : type === "success" ? "state-success" : "state-info");
  }

  const badge = document.getElementById("statusBadge");
  if (badge) {
    badge.classList.remove("info", "success", "error");
    badge.classList.add(type === "error" ? "error" : type === "success" ? "success" : "info");
    badge.textContent = badgeLabel || (type === "error" ? "FAILED" : type === "success" ? "READY" : "IDLE");
  }
}

function disableDownload(disabled, reason = "", badgeLabel = "IDLE") {
  if (!btn) return;
  btn.disabled      = disabled;
  btn.style.opacity = disabled ? "0.6" : "1";
  btn.style.cursor  = disabled ? "not-allowed" : "pointer";
  if (disabled && reason) setStatus(reason, "info", badgeLabel);
}

function resetUI() {
  isRunning = false;
  if (progress) progress.style.display = "none";
  if (progressSource) { progressSource.close(); progressSource = null; }
  if (logSource)      { logSource.close();      logSource      = null; }
  syncDownloadButtonState();
}

function appendLog(line) {
  if (!logsBox) return;
  logsBox.textContent += line + "\n";
  logsBox.scrollTop    = logsBox.scrollHeight;
}


/* =====================================================
   FORMAT BYTES
===================================================== */
function formatBytes(bytes) {
  if (!bytes || !Number.isFinite(bytes)) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0, n = bytes;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(2)} ${units[i]}`;
}


/* =====================================================
   FILENAME FROM CONTENT-DISPOSITION
===================================================== */
function getFilenameFromResponse(response, fallback = "download") {
  try {
    const cd = response.headers.get("Content-Disposition") || "";
    if (!cd) return fallback;
    const utf8  = cd.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8)   return decodeURIComponent(utf8[1].trim());
    const plain = cd.match(/filename="?([^";]+)"?/i);
    if (plain)  return plain[1].trim();
  } catch {}
  return fallback;
}


/* =====================================================
   CODEC BADGE
===================================================== */
function applyCodecBadge(label) {
  if (!codecBadge) return;
  codecBadge.textContent = label || "Auto";
  codecBadge.className   = "codec-badge " + (
    label === "AV1"        ? "av1"     :
    label === "VP9"        ? "vp9"     :
    label === "H.264"      ? "h264"    :
    label === "MP3"        ? "h264"    :
    label === "gallery-dl" ? "gallery" :
    "h264"
  );
}


/* =====================================================
   CAROUSEL NOTE
===================================================== */
function showCarouselNote(msg) {
  if (!carouselNote) return;
  carouselNote.textContent   = msg;
  carouselNote.style.display = "block";
}

function hideCarouselNote() {
  if (!carouselNote) return;
  carouselNote.style.display = "none";
}


/* =====================================================
   INPUT HANDLER — debounced probe
===================================================== */
function syncClearUrlButton() {
  if (!clearUrlBtn || !urlInput) return;
  clearUrlBtn.style.display = urlInput.value.length > 0 ? "inline-flex" : "none";
}

function clearTargetUrlInput() {
  probeRequestSeq += 1;
  clearTimeout(probeDebounceTimer);
  if (probeAbortController) {
    try { probeAbortController.abort(); } catch {}
    probeAbortController = null;
  }

  if (urlInput) urlInput.value = "";
  syncClearUrlButton();
  sourceInfo = null;
  hasMediaSummary = false;
  currentMediaDraft = null;
  draftStatusActive = false;

  if (fileInfo) fileInfo.style.display = "none";
  hideCarouselNote();
  updatePlatformBadge();
  updateModeOptions();
  syncFpsOptions();

  if (activityTasks.length > 0) {
    setInspectorView("progress");
    renderActivityPanel();
  } else {
    setInspectorView("idle");
    disableDownload(true, "Paste a link", "IDLE");
  }

  urlInput?.focus();
}

clearUrlBtn?.addEventListener("click", (e) => {
  e.preventDefault();
  e.stopPropagation();
  clearTargetUrlInput();
});

urlInput?.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && urlInput.value.length > 0) {
    e.preventDefault();
    e.stopPropagation();
    clearTargetUrlInput();
  }
});

urlInput?.addEventListener("paste", () => {
  setTimeout(syncClearUrlButton, 0);
});

urlInput.addEventListener("input", () => {
  syncClearUrlButton();
  updatePlatformBadge();
  updateModeOptions();

  if (fileInfo) fileInfo.style.display = "none";
  hideCarouselNote();

  const url = urlInput.value.trim();

  if (!url) {
    clearTimeout(probeDebounceTimer);
    if (probeAbortController) {
      try { probeAbortController.abort(); } catch {}
      probeAbortController = null;
    }
    probeRequestSeq += 1;
    sourceInfo = null;
    hasMediaSummary = false;
    currentMediaDraft = null;
    draftStatusActive = false;
    disableDownload(true, "Paste a link", "IDLE");
    return;
  }

  if (!url.startsWith("http://") && !url.startsWith("https://")) {
    disableDownload(true);
    setStatus("URL must start with https://", "error", "FAILED");
    return;
  }

  clearTimeout(probeDebounceTimer);
  disableDownload(true);
  draftStatusActive = true;
  setStatus("Waiting…", "info", "READY TO ANALYZE");
  probeDebounceTimer = setTimeout(() => probeSource(url), 500);
});


/* =====================================================
   MODE CHANGE HANDLER
===================================================== */
if (modeSelect) {
  modeSelect.addEventListener("change", () => {
    updateModeOptions();
    syncFpsOptions();
    if (sourceInfo && fileInfo?.style.display !== "none") {
      syncModeUI();
    }
  });
}


/* =====================================================
   QUALITY CHANGE HANDLER — updates file info card
===================================================== */
if (qualitySelect) {
  qualitySelect.addEventListener("change", () => {
    if (!sourceInfo || modeSelect?.value === "audio") return;
    syncFpsOptions();
    syncModeUI();
  });
}

if (fpsSelect) {
  fpsSelect.addEventListener("change", () => {
    if (!sourceInfo || modeSelect?.value === "audio") return;
    syncModeUI();
  });
}


/* =====================================================
   AV1 TOGGLE HANDLER — updates codec badge
===================================================== */
if (maxQualityToggle) {
  const notifyAv1Locked = (e) => {
    if (!isAv1Locked) return false;
    e.preventDefault();
    e.stopPropagation();
    maxQualityToggle.checked = true;
    if (av1Notice) {
      av1Notice.textContent = "AV1 cannot be disabled because the selected resolution and frame rate are only available in AV1 for this video.";
      av1Notice.style.display = "block";
    }
    return true;
  };

  maxQualityToggle.addEventListener("click", (e) => {
    notifyAv1Locked(e);
  });

  maxQualityToggle.addEventListener("change", (e) => {
    if (notifyAv1Locked(e)) return;
    userAllowAV1 = Boolean(maxQualityToggle.checked);
    if (!sourceInfo || modeSelect?.value !== "video") return;
    populateYouTubeQualityOptions(sourceInfo);
    syncFpsOptions();
    syncModeUI();
  });
}


/* =====================================================
   SOURCE PROBE
===================================================== */
async function probeSource(url) {
  const reqSeq = ++probeRequestSeq;
  if (probeAbortController) {
    try { probeAbortController.abort(); } catch {}
  }
  const controller = new AbortController();
  probeAbortController = controller;

  sourceInfo = null;
  hasMediaSummary = false;
  if (fileInfo) fileInfo.style.display = "none";
  hideCarouselNote();
  disableDownload(true);
  draftStatusActive = true;
  setStatus("Analyzing media URL…", "info", "ANALYZING");

  const { name: platformName, type } = detectPlatform(url);

  if (type === "unknown") {
    setInspectorView(activityTasks.length > 0 ? "progress" : "idle");
    setStatus("Unsupported platform — YouTube, Instagram, Facebook, Threads, Terabox only", "error", "FAILED");
    disableDownload(true);
    return;
  }

  setStatus(`Extracting ${platformName} metadata…`, "info", "EXTRACTING");
  setInspectorView("extracting", `Extracting ${platformName} metadata and available formats…`);
  addActivityEvent({ platform: platformName, message: "Media extraction started", tone: "info" });

  let data;
  try {
    const timeout    = setTimeout(() => controller.abort(), 20000);

    const res = await fetch("/info", {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ url }),
      signal:  controller.signal
    });

    clearTimeout(timeout);
    data = await res.json().catch(() => null);

    if (!res.ok || !data || data.ok === false) {
      throw new Error(data?.error || `Server error ${res.status}`);
    }

  } catch (err) {
    if (reqSeq !== probeRequestSeq || (err.name === "AbortError" && !urlInput?.value.trim())) {
      return;
    }
    setInspectorView(activityTasks.length > 0 ? "progress" : "idle");
    if (err.name === "AbortError") {
      setStatus("Probe timed out — server may be busy", "error", "FAILED");
    } else {
      setStatus(`${err.message}`, "error", "FAILED");
    }
    disableDownload(true);
    return;
  }

  if (reqSeq !== probeRequestSeq || urlInput?.value.trim() !== url) {
    return;
  }

  sourceInfo = data;

  // Populate Media Preview in Right Sidebar
  const previewRow = document.getElementById("mediaPreviewRow");
  const thumbEl    = document.getElementById("mediaThumb");
  const titleEl    = document.getElementById("mediaTitle");
  const platTagEl  = document.getElementById("mediaPlatformTag");
  if (previewRow && titleEl && platTagEl) {
    previewRow.style.display = "flex";
    platTagEl.textContent = platformName.toUpperCase();
    const displayTitle = data.title || `${platformName} Media`;
    titleEl.textContent = displayTitle;
    titleEl.title = displayTitle;
    if (thumbEl) {
      if (data.thumbnail) {
        thumbEl.src = data.thumbnail;
        thumbEl.style.display = "block";
      } else {
        thumbEl.style.display = "none";
      }
    }
  }

  // ── YouTube ──────────────────────────────────────────
  if (type === "youtube") {
    if (qualitySelect) {
      qualitySelect.disabled      = false;
      qualitySelect.style.opacity = "1";
    }
    populateYouTubeQualityOptions(data);
    syncFpsOptions();

  // ── Meta (Instagram / Facebook / Threads) ────────────
  } else if (type === "meta") {
    if (qualitySelect) {
      qualitySelect.disabled      = true;
      qualitySelect.style.opacity = "0.5";
    }

    const isCarousel = data.type === "carousel";
    const isThreads  = isThreadsUrl(url);

    if (isCarousel) {
      if (fileResolution) fileResolution.textContent = "Auto (All media)";
      applyCodecBadge("gallery-dl");
      if (fileSize) fileSize.textContent = "Auto";

      const platform = isThreads ? "Threads" : "Instagram";
      showCarouselNote(`${platform} post — all photos & videos will be downloaded`);

      if (modeSelect) modeSelect.value = "carousel";

    } else {
      if (fileResolution) fileResolution.textContent = "Auto (Highest)";
      applyCodecBadge(data.codec || "Auto");
      if (fileSize) fileSize.textContent = data.size || "Auto";

      if (isThreads) {
        showCarouselNote("Threads post — video or images will be auto-detected");
      }
    }

  // ── Terabox ──────────────────────────────────────────
  } else if (type === "terabox") {
    if (qualitySelect) {
      qualitySelect.disabled      = true;
      qualitySelect.style.opacity = "0.5";
    }

    if (fileResolution) fileResolution.textContent = "Auto (Server provides)";
    applyCodecBadge(data.codec || "Auto");
    if (fileSize) fileSize.textContent = data.size || "Auto";
  }

  const noteMsg = data.note ? `${data.note}` : "Media analysis completed";
  setStatus(noteMsg, "success", "READY");

  if (fileInfo) fileInfo.style.display = "grid";

  hasMediaSummary = true;
  currentMediaDraft = {
    thumbnail: data.thumbnail || null,
    title: data.title || `${platformName} Media`,
    platform: platformName,
    resolution: fileResolution?.textContent || "Auto",
    codec: codecBadge?.textContent || "Auto",
    estimatedSize: fileSize?.textContent || "Auto",
  };
  syncModeUI();
  renderMediaSummaryFromMeta(currentMediaDraft);
  setInspectorView("config");
  addActivityEvent({ platform: platformName, message: "Media extraction completed", tone: "success" });
  disableDownload(false);
  syncDownloadButtonState();
}


/* =====================================================
   SSE: LOGS
===================================================== */
function startLogs() {
  if (logSource) { logSource.close(); logSource = null; }

  if (logsBox) {
    logsBox.style.display = "block";
    logsBox.textContent   = "";
  }

  logSource = new EventSource("/logs");

  logSource.onopen = () => appendLog("— log stream connected —");

  logSource.onmessage = (e) => {
    const line = (e.data || "").replace(/\\n/g, "\n");
    appendLog(line);
    if (activeTaskId) {
      const activeTask = activityTasks.find((t) => t.id === activeTaskId);
      if (!activeTask || (activeTask.status !== TASK_STATUS.DOWNLOADING && activeTask.status !== TASK_STATUS.FINALIZING) || activeTask._canceled) return;
      if (isFinalizingLogLine(line)) {
        if (activeTask.status === TASK_STATUS.DOWNLOADING) {
          updateActivityTask(activeTaskId, { status: TASK_STATUS.FINALIZING, progress: 100 });
          setStatus(`Finalizing ${activeTask.platform} · ${activeTask.qualityLabel}…`, "info", "FINALIZING");
        }
        const cleanMsg = sanitizeEventMessage(line);
        if (cleanMsg) {
          addActivityEvent({ platform: activeTask.platform, message: cleanMsg, tone: "info" });
        }
        return;
      }
      const parsed = parseProgressLogLine(line);
      if (Object.keys(parsed).length > 0) {
        if (activeTask.status === TASK_STATUS.DOWNLOADING) {
          updateActivityTask(activeTaskId, parsed);
        }
      } else {
        const cleanMsg = sanitizeEventMessage(line);
        if (cleanMsg) {
          addActivityEvent({ platform: activeTask.platform, message: cleanMsg, tone: "info" });
        }
      }
    }
  };

  logSource.onerror = () => {
    if (logSource?.readyState === EventSource.CLOSED) {
      appendLog("— log stream closed —");
    }
  };
}


/* =====================================================
   SSE: PROGRESS
===================================================== */
function openProgress() {
  if (progressSource) { progressSource.close(); progressSource = null; }

  if (progress)    progress.style.display     = "block";
  if (bar)         bar.style.width            = "0%";
  if (percentText) percentText.textContent    = "0%";

  progressSource = new EventSource("/progress");

  progressSource.onmessage = (e) => {
    const p = Number(e.data);
    if (!isNaN(p) && p >= 0) {
      if (bar)         bar.style.width         = `${p}%`;
      if (percentText) percentText.textContent = `${Math.round(p)}%`;
      if (activeTaskId) {
        const activeTask = activityTasks.find((t) => t.id === activeTaskId);
        if (activeTask && activeTask.status === TASK_STATUS.DOWNLOADING && !activeTask._canceled) {
          updateActivityTask(activeTaskId, { progress: p });
        }
      }
    }
  };

  progressSource.onerror = () => {};
}


/* =====================================================
   CAROUSEL / MULTI-FILE DOWNLOAD HANDLER
   Used for: Instagram carousel, Threads, Terabox files
===================================================== */
async function handleCarouselResponse(data) {
  if (!data.files || data.files.length === 0) {
    throw new Error("No files returned from server");
  }

  const total = data.files.length;
  setStatus(`${total} file(s) ready — saving…`, "info", "FINALIZING");

  let saved  = 0;
  let failed = 0;

  for (let i = 0; i < total; i++) {
    const f   = data.files[i];
    const url = `/serve?file=${encodeURIComponent(f.path)}`;

    setStatus(`Saving ${i + 1}/${total}: ${f.name}`, "info", "FINALIZING");

    try {
      const r = await fetch(url);

      if (!r.ok) {
        console.warn(`/serve failed for ${f.name}: HTTP ${r.status}`);
        failed++;
        continue;
      }

      const blob = await r.blob();
      if (blob.size === 0) {
        console.warn(`Empty file: ${f.name}`);
        failed++;
        continue;
      }

      const a    = document.createElement("a");
      a.href     = URL.createObjectURL(blob);
      a.download = f.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);

      saved++;

      if (i < total - 1) await new Promise(r => setTimeout(r, 700));

    } catch (err) {
      console.error(`File error: ${f.name}`, err);
      failed++;
    }
  }

  if (saved === 0) {
    throw new Error(`All ${total} files failed to download`);
  }

  const msg = failed > 0
    ? `${saved}/${total} downloaded (${failed} failed)`
    : `${total} file(s) downloaded`;

  setStatus(msg, failed > 0 ? "info" : "success");
}


/* =====================================================
   TASK-AWARE DUPLICATE GUARD & CANCELLATION
===================================================== */
function populateYouTubeQualityOptions(data) {
  if (!qualitySelect || !data) return;
  const heightsList = data.availableHeights?.length
    ? data.availableHeights
    : (data.availableHeightsNoAV1 || []);
  const maxH = preferredBestHeight(data, true);
  const bestMeta = resolveSelectedFormatMeta(data, { mode: "video", quality: "best", fps: "best", allowAV1: userAllowAV1 });
  const prevVal = qualitySelect.value;

  qualitySelect.innerHTML = "";
  const bestOpt = document.createElement("option");
  bestOpt.value = "best";
  bestOpt.text  = maxH ? `Best (${formatResolutionLabel(maxH)} · ${bestMeta.codec})` : "Best Available";
  qualitySelect.appendChild(bestOpt);

  for (const h of [...heightsList].reverse()) {
    if (h === maxH) continue;
    const opt = document.createElement("option");
    opt.value = String(h);
    opt.text  = formatResolutionLabel(h);
    qualitySelect.appendChild(opt);
  }

  if (data.h264Heights?.length) {
    const sep    = document.createElement("option");
    sep.disabled = true;
    sep.text     = "── H.264 Compat ──";
    qualitySelect.appendChild(sep);

    for (const h of [...data.h264Heights].reverse()) {
      const opt = document.createElement("option");
      opt.value = `h264-${h}`;
      opt.text  = `${formatResolutionLabel(h)} · H.264`;
      qualitySelect.appendChild(opt);
    }
  }

  const hasPrev = prevVal && [...qualitySelect.options].some((o) => o.value === prevVal && !o.disabled);
  qualitySelect.value = hasPrev ? prevVal : "best";
}

function getCurrentSubmissionConfig() {
  const url      = urlInput?.value.trim() || "";
  const quality  = qualitySelect?.value || "best";
  const fps      = fpsSelect?.value || "best";
  const mode     = modeSelect?.value || "video";
  const bestHeight = quality === "best" && sourceInfo?.platform === "youtube"
    ? preferredBestHeight(sourceInfo, true)
    : null;
  const resolved = sourceInfo
    ? resolveSelectedFormatMeta(sourceInfo, { mode, quality, fps, allowAV1: userAllowAV1 })
    : null;
  const allowAV1 = Boolean(resolved?.effectiveAllowAV1 ?? (isAv1Locked || userAllowAV1));
  const submissionKey = url
    ? buildSubmissionKey({ url, mode, quality, fps, allowAV1, bestHeight })
    : null;
  return {
    url,
    quality,
    fps: fps !== "best" ? Number(fps) : (resolved?.fps || null),
    fpsSetting: fps,
    selectedFormatId: resolved?.formatId || null,
    selectedAudioFormatId: resolved?.audioFormatId || null,
    selectedProtocol: resolved?.protocol || null,
    selectedVideoCodec: resolved?.codec || null,
    selectedAudioCodec: resolved?.audioCodec || null,
    extractionSnapshotId: sourceInfo?.extractionSnapshotId || null,
    allowAV1,
    mode,
    bestHeight,
    submissionKey,
  };
}

function syncDownloadButtonState() {
  if (!btn || !cancelBtn) return;
  const { submissionKey } = getCurrentSubmissionConfig();
  const matching = submissionKey
    ? activityTasks.find((t) => t.submissionKey === submissionKey && (t.status === TASK_STATUS.QUEUED || t.status === TASK_STATUS.DOWNLOADING || t.status === TASK_STATUS.FINALIZING))
    : null;

  if (matching) {
    btn.style.display = "none";
  } else {
    btn.style.display = "inline-flex";
  }

  const ordered = orderTasksForDisplay(activityTasks);
  const sel = activityTasks.find((t) => t.id === selectedTaskId) || ordered[0] || null;
  const selCancellable = sel && (sel.status === TASK_STATUS.QUEUED || sel.status === TASK_STATUS.DOWNLOADING || sel.status === TASK_STATUS.FINALIZING);

  if (!draftStatusActive && selCancellable) {
    cancelBtn.style.display = "inline-flex";
    cancelBtn.textContent = sel.status === TASK_STATUS.QUEUED ? "Cancel Queued Download" : "Cancel Download";
    cancelBtn.dataset.targetTaskId = sel.id;
  } else if (matching && draftStatusActive) {
    cancelBtn.style.display = "inline-flex";
    cancelBtn.textContent = matching.status === TASK_STATUS.QUEUED ? "Cancel Queued Download" : "Cancel Download";
    cancelBtn.dataset.targetTaskId = matching.id;
  } else {
    cancelBtn.style.display = "none";
    delete cancelBtn.dataset.targetTaskId;
  }
}

async function cancelTaskById(taskId) {
  const t = activityTasks.find((item) => item.id === taskId);
  if (!t) return;

  if (t.status === TASK_STATUS.QUEUED) {
    const idx = pendingJobs.findIndex((j) => j.task.id === taskId);
    if (idx !== -1) pendingJobs.splice(idx, 1);
    updateActivityTask(taskId, { status: TASK_STATUS.CANCELED, progress: 0, finishedAt: Date.now() });
    addActivityEvent({ platform: t.platform, message: "Queued download canceled by user", tone: "warning" });
    setStatus(`Cancelled queued: ${t.platform} · ${t.qualityLabel}`, "info", "CANCELLED");
    syncDownloadButtonState();
    return;
  }

  if ((t.status === TASK_STATUS.DOWNLOADING || t.status === TASK_STATUS.FINALIZING) && t.id === activeTaskId) {
    t._canceled = true;
    updateActivityTask(taskId, { status: TASK_STATUS.CANCEL_REQUESTED });
    setStatus(`Cancelling ${t.platform} · ${t.qualityLabel}…`, "info", "CANCELLING");
    try {
      await fetch("/cancel", { method: "POST" });
    } catch (e) {
      console.warn("Cancel fetch failed:", e.message);
    }
    updateActivityTask(taskId, { status: TASK_STATUS.CANCELED, finishedAt: Date.now() });
    addActivityEvent({ platform: t.platform, message: "Download canceled by user", tone: "warning" });
    activeTaskId = null;
    setStatus(`Cancelled: ${t.platform} · ${t.qualityLabel}`, "info", "CANCELLED");
    resetUI();
    processDownloadQueue();
  }
}

if (cancelBtn) {
  cancelBtn.onclick = async () => {
    const targetId = cancelBtn.dataset.targetTaskId || activeTaskId;
    if (targetId) await cancelTaskById(targetId);
  };
}


/* =====================================================
   SEQUENTIAL DOWNLOAD QUEUE & SUBMISSION
===================================================== */
const pendingJobs = [];

async function runSingleJob({ task, payload }) {
  if (task.status === TASK_STATUS.CANCELED || task._canceled) return;
  isRunning = true;
  activeTaskId = task.id;
  updateActivityTask(task.id, { status: TASK_STATUS.DOWNLOADING, progress: 0, startedAt: Date.now() });
  addActivityEvent({ platform: task.platform, message: `Download started (${task.qualityLabel})`, tone: "info" });
  syncDownloadButtonState();

  const isCarousel = payload.mode === "carousel";
  startLogs();
  if (!isCarousel) openProgress();
  setStatus(`${task.platform} · ${task.title} · ${task.qualityLabel}`, "info", "DOWNLOADING");

  await new Promise(r => setTimeout(r, 250));
  if (task._canceled) { resetUI(); return; }

  try {
    const controller = new AbortController();
    const timeout    = setTimeout(() => controller.abort(), 30 * 60 * 1000);

    let res;
    try {
      res = await fetch("/download", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify(payload),
        signal:  controller.signal
      });
    } finally {
      clearTimeout(timeout);
    }

    if (task._canceled) return;

    if (!res.ok) {
      let errMsg = `Server error ${res.status}`;
      try {
        const errData = await res.json();
        errMsg = errData?.error || errMsg;
      } catch {}
      throw new Error(errMsg);
    }

    const contentType = res.headers.get("Content-Type") || "";
    const isJsonResp  = contentType.includes("application/json");

    if (isJsonResp) {
      const data = await res.json();
      if (task._canceled) return;
      if (!data.ok) throw new Error(data.error || "Download failed");

      if ((data.type === "carousel" || data.type === "files") && data.files) {
        updateActivityTask(task.id, { status: TASK_STATUS.FINALIZING, progress: 100 });
        setStatus(`Finalizing ${data.count} media file(s)…`, "info", "FINALIZING");
        await handleCarouselResponse(data);
        if (!task._canceled) {
          updateActivityTask(task.id, { status: TASK_STATUS.COMPLETED, progress: 100, finishedAt: Date.now() });
          addActivityEvent({ platform: task.platform, message: `Completed (${data.count} file(s))`, tone: "success" });
          setStatus(`Completed: ${task.platform} · ${task.title} (${data.count} file(s))`, "success", "COMPLETED");
        }
      } else {
        throw new Error(data.error || "Unexpected JSON response");
      }
    } else {
      const ct  = res.headers.get("Content-Type") || "";
      const ext = payload.mode === "audio" ? "mp3" : ct.includes("webm") ? "webm" : "mp4";
      const filename = getFilenameFromResponse(res, `download.${ext}`);

      if (!task._canceled && task.status === TASK_STATUS.DOWNLOADING) {
        updateActivityTask(task.id, { status: TASK_STATUS.FINALIZING, progress: 100 });
        setStatus(`Finalizing ${task.platform} · ${task.qualityLabel}…`, "info", "FINALIZING");
      }

      const blob = await res.blob();
      if (task._canceled) return;
      if (blob.size === 0) {
        throw new Error("Received empty file — post may be private or unavailable");
      }

      const a    = document.createElement("a");
      a.href     = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 15000);

      updateActivityTask(task.id, {
        status: TASK_STATUS.COMPLETED,
        progress: 100,
        title: sanitizeActivityTitle(filename, task.title),
        totalSize: formatBytes(blob.size),
        downloaded: formatBytes(blob.size),
        finishedAt: Date.now(),
      });
      addActivityEvent({
        platform: task.platform,
        message: `Completed: ${sanitizeActivityTitle(filename, task.title)} (${formatBytes(blob.size)})`,
        tone: "success",
      });
      setStatus(`Completed: ${task.platform} · ${sanitizeActivityTitle(filename, task.title)} (${formatBytes(blob.size)})`, "success", "COMPLETED");
    }
  } catch (err) {
    if (task._canceled) return;
    if (err.name === "AbortError") {
      updateActivityTask(task.id, { status: TASK_STATUS.FAILED, error: "Request timed out", finishedAt: Date.now() });
      addActivityEvent({ platform: task.platform, message: "Download failed: Request timed out", tone: "error" });
      setStatus(`Failed: ${task.platform} · Request timed out`, "error", "FAILED");
    } else {
      updateActivityTask(task.id, { status: TASK_STATUS.FAILED, error: err.message || "Download failed", finishedAt: Date.now() });
      addActivityEvent({ platform: task.platform, message: `Download failed: ${err.message || "Error"}`, tone: "error" });
      setStatus(`Failed: ${task.platform} · ${err.message || "Download failed"}`, "error", "FAILED");
    }
    console.error("Download error:", err);
  } finally {
    if (activeTaskId === task.id) activeTaskId = null;
    resetUI();
  }
}

async function processDownloadQueue() {
  if (isRunning || pendingJobs.length === 0) return;
  const next = pendingJobs.shift();
  if (next.task.status === "Canceled" || next.task._canceled) {
    return processDownloadQueue();
  }
  await runSingleJob(next);
  if (pendingJobs.length > 0) {
    await processDownloadQueue();
  }
}

function submitDownloadSnapshot({ url, quality, fps = null, selectedFormatId = null, selectedAudioFormatId = null, selectedProtocol = null, selectedVideoCodec = null, selectedAudioCodec = null, extractionSnapshotId = null, allowAV1, mode, bestHeight, playerClient, useCookies, platformName, title, qualityLabel }) {
  const submissionKey = buildSubmissionKey({ url, mode, quality, fps: fps || "best", allowAV1, bestHeight });
  if (hasActiveSubmissionKey(activityTasks, submissionKey)) {
    setStatus("This media and configuration is already queued or downloading.", "info");
    syncDownloadButtonState();
    return false;
  }

  const resolvedMeta = sourceInfo
    ? resolveSelectedFormatMeta(sourceInfo, { mode, quality, fps: fps || "best", allowAV1: userAllowAV1 })
    : null;

  const mediaMeta = currentMediaDraft
    ? {
        ...currentMediaDraft,
        ...(resolvedMeta ? {
          resolution: resolvedMeta.resolution,
          fpsLabel: resolvedMeta.fpsLabel || "—",
          fps: resolvedMeta.fps || null,
          codec: resolvedMeta.codec,
          estimatedSize: resolvedMeta.estimatedSize,
          formatId: resolvedMeta.formatId || null,
        } : {}),
      }
    : {
        thumbnail: null,
        title,
        platform: platformName,
        resolution: resolvedMeta?.resolution || "Auto",
        fpsLabel: resolvedMeta?.fpsLabel || "—",
        fps: resolvedMeta?.fps || null,
        codec: resolvedMeta?.codec || "Auto",
        estimatedSize: resolvedMeta?.estimatedSize || "Estimate unavailable",
      };

  const task = createActivityTask({
    platform: platformName,
    title,
    qualityLabel,
    mediaMeta,
    status: TASK_STATUS.QUEUED,
  });
  task.submissionKey = submissionKey;
  draftStatusActive = false;
  addActivityTask(task);

  const snapshot = { url, quality, fps, selectedFormatId, selectedAudioFormatId, selectedProtocol, selectedVideoCodec, selectedAudioCodec, extractionSnapshotId, allowAV1, mode, bestHeight, playerClient, useCookies, platformName, title: task.title, qualityLabel };
  task._snapshot = snapshot;
  pendingJobs.push({ task, payload: { url, quality, fps, selectedFormatId, selectedAudioFormatId, selectedProtocol, selectedVideoCodec, selectedAudioCodec, extractionSnapshotId, allowAV1, mode, bestHeight, playerClient, useCookies }, snapshot });

  if (isRunning) {
    const queuePos = getPendingQueuePosition(activityTasks, task.id) || pendingJobs.length;
    addActivityEvent({ platform: platformName, message: `Queued (${qualityLabel} · Position #${queuePos})`, tone: "info" });
    setStatus(`Added to Queue: ${platformName} · ${qualityLabel} · Position #${queuePos}`, "info", "QUEUED");
  }
  setInspectorView("progress");
  syncDownloadButtonState();
  processDownloadQueue();
  return true;
}

btn.onclick = () => {
  if (btn.disabled) return;

  const { url, quality, fps, selectedFormatId, selectedAudioFormatId, selectedProtocol, selectedVideoCodec, selectedAudioCodec, extractionSnapshotId, allowAV1, mode, bestHeight } = getCurrentSubmissionConfig();

  if (!url) {
    setStatus("Enter a valid URL", "error", "FAILED");
    return;
  }

  const { name: platformName, type } = detectPlatform(url);
  if (type === "unknown") {
    setStatus("Unsupported platform", "error", "FAILED");
    return;
  }

  const fpsTag = fps ? ` · ${formatFpsLabel(fps)}` : "";
  const qualityLabel = mode === "audio"
    ? "Audio MP3"
    : mode === "carousel"
      ? "Carousel ZIP"
      : (quality === "best"
          ? `${bestHeight ? `Best (${formatResolutionLabel(bestHeight)})` : "Best"}${fpsTag}`
          : `${quality.startsWith("h264-") ? `${formatResolutionLabel(quality.replace("h264-", ""))} · H.264` : formatResolutionLabel(quality)}${fpsTag}`);

  submitDownloadSnapshot({
    url, quality, fps, selectedFormatId, selectedAudioFormatId, selectedProtocol, selectedVideoCodec, selectedAudioCodec, extractionSnapshotId, allowAV1, mode, bestHeight,
    playerClient: sourceInfo?.platform === "youtube" ? sourceInfo.playerClient : undefined,
    useCookies: sourceInfo?.platform === "youtube" ? sourceInfo.useCookies : undefined,
    platformName,
    title: sourceInfo?.title || `${platformName} Download`,
    qualityLabel,
  });
};


/* =====================================================
   LIVE DOWNLOAD ACTIVITY PANEL
===================================================== */
const activityTasks = [];
let activeTaskId = null;
let selectedTaskId = null;
let draftStatusActive = false;

function addActivityTask(task) {
  activityTasks.unshift(task);
  if (activityTasks.length > 15) activityTasks.pop();
  selectedTaskId = task.id;
  renderActivityPanel();
}

const activityEvents = [];
const DOCK_STATE_KEY = "coevas-dock-state";

function loadDockState() {
  try {
    const raw = localStorage.getItem(DOCK_STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        rightCollapsed: Boolean(parsed.rightCollapsed),
        bottomCollapsed: Boolean(parsed.bottomCollapsed),
        bottomTab: ["queue", "activity", "details"].includes(parsed.bottomTab) ? parsed.bottomTab : "queue",
      };
    }
  } catch {}
  return { rightCollapsed: false, bottomCollapsed: false, bottomTab: "queue" };
}

let dockState = loadDockState();

function saveDockState() {
  try { localStorage.setItem(DOCK_STATE_KEY, JSON.stringify(dockState)); } catch {}
}

function applyDockState() {
  const grid = document.getElementById("workspaceGrid");
  const bottomDock = document.getElementById("bottomDock");
  const colRightBtn = document.getElementById("collapseRightDockBtn");
  const colBottomBtn = document.getElementById("collapseBottomDockBtn");

  if (grid) grid.classList.toggle("right-collapsed", dockState.rightCollapsed);
  if (bottomDock) bottomDock.classList.toggle("collapsed", dockState.bottomCollapsed);
  if (colRightBtn) colRightBtn.textContent = dockState.rightCollapsed ? "SHOW" : "HIDE";
  if (colBottomBtn) colBottomBtn.textContent = dockState.bottomCollapsed ? "EXPAND" : "COLLAPSE";

  document.querySelectorAll(".dock-tab").forEach((b) => {
    const isActive = b.getAttribute("data-dock-tab") === dockState.bottomTab;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-selected", isActive ? "true" : "false");
  });

  const panes = {
    queue: document.getElementById("bottomTabQueue"),
    activity: document.getElementById("bottomTabActivity"),
    details: document.getElementById("bottomTabDetails"),
  };
  for (const [k, el] of Object.entries(panes)) {
    if (el) el.style.display = k === dockState.bottomTab ? "flex" : "none";
  }
}

let currentInspectorView = "idle";
let hasMediaSummary = false;
let currentMediaDraft = null;

function renderMediaSummaryFromMeta(meta) {
  if (!meta) return;
  const previewRow = document.getElementById("mediaPreviewRow");
  const thumbEl    = document.getElementById("mediaThumb");
  const titleEl    = document.getElementById("mediaTitle");
  const platTagEl  = document.getElementById("mediaPlatformTag");

  if (previewRow && titleEl && platTagEl) {
    previewRow.style.display = "flex";
    platTagEl.textContent = String(meta.platform || "MEDIA").toUpperCase();
    const displayTitle = meta.title || "Media";
    titleEl.textContent = displayTitle;
    titleEl.title = displayTitle;
    if (thumbEl) {
      if (meta.thumbnail) {
        thumbEl.src = meta.thumbnail;
        thumbEl.style.display = "block";
      } else {
        thumbEl.style.display = "none";
      }
    }
  }

  if (fileResolution) fileResolution.textContent = meta.resolution || "—";
  if (fileFps)        fileFps.textContent        = meta.fpsLabel || "—";
  if (fileSize) fileSize.textContent = meta.estimatedSize || "—";
  if (meta.codec) applyCodecBadge(meta.codec);
  if (fileInfo) fileInfo.style.display = "grid";
}

function selectTask(taskId) {
  selectedTaskId = taskId;
  draftStatusActive = false;
  setInspectorView("progress");
  renderActivityPanel();
}

function setInspectorView(view, loadingMessage = "") {
  currentInspectorView = view;
  const idleEl    = document.getElementById("inspectorIdle");
  const loadEl    = document.getElementById("inspectorLoading");
  const loadTxt   = document.getElementById("inspectorLoadingText");
  const summaryEl = document.getElementById("inspectorMediaSummary");
  const configEl  = document.getElementById("inspectorConfig");
  const actEl     = document.getElementById("activitySection");
  const backBtn   = document.getElementById("backToProgressBtn");
  const badgeEl   = document.getElementById("activityCount");

  if (idleEl)    idleEl.style.display    = view === "idle" ? "block" : "none";
  if (loadEl)    loadEl.style.display    = view === "extracting" ? "block" : "none";
  if (loadTxt && loadingMessage) loadTxt.textContent = loadingMessage;

  if (view === "config") {
    if (sourceInfo) syncModeUI();
    if (currentMediaDraft) renderMediaSummaryFromMeta(currentMediaDraft);
  }

  const selTask = activityTasks.find((t) => t.id === selectedTaskId) || activityTasks[0];
  if (view === "progress" && selTask?.mediaMeta) {
    renderMediaSummaryFromMeta(selTask.mediaMeta);
  }
  const showSummary = (view === "config" && hasMediaSummary) || (view === "progress" && Boolean(selTask?.mediaMeta || hasMediaSummary));
  if (summaryEl) summaryEl.style.display = showSummary ? "flex" : "none";
  if (configEl)  configEl.style.display  = view === "config" ? "flex" : "none";
  if (actEl)     actEl.style.display     = view === "progress" ? "flex" : "none";
  if (backBtn)   backBtn.style.display   = (view === "config" && activityTasks.length > 0) ? "inline-flex" : "none";

  if (badgeEl) {
    if (view === "idle") badgeEl.textContent = "IDLE";
    else if (view === "extracting") badgeEl.textContent = "EXTRACTING";
    else if (view === "config") badgeEl.textContent = activityTasks.length > 0 ? "CONFIGURE" : "READY";
    else {
      const activeCount = activityTasks.filter((t) => isActiveTaskStatus(t.status)).length;
      const queuedCount = activityTasks.filter((t) => t.status === TASK_STATUS.QUEUED).length;
      if (activeCount > 0) {
        badgeEl.textContent = queuedCount > 0 ? `${activeCount} ACTIVE · ${queuedCount} QUEUED` : `${activeCount} ACTIVE`;
      } else {
        badgeEl.textContent = queuedCount > 0 ? `${queuedCount} QUEUED` : `${activityTasks.length} RECENT`;
      }
    }
  }
}

function buildActivityLineElement(e) {
  const line = document.createElement("div");
  line.className = "activity-line";

  const ts = document.createElement("span");
  ts.className = "activity-ts";
  ts.textContent = formatTimeOfDay(e.timestamp);

  const plat = document.createElement("span");
  plat.className = "activity-plat";
  plat.textContent = e.platform;

  const tone = classifyActivityTone(e.message, e.tone);
  const { main, meta } = splitActivityMessageMeta(e.message);

  const msg = document.createElement("span");
  msg.className = `activity-msg tone-${tone}`;
  msg.textContent = main;

  if (meta) {
    const metaSpan = document.createElement("span");
    metaSpan.className = "activity-meta";
    metaSpan.textContent = meta;
    msg.appendChild(metaSpan);
  }

  line.appendChild(ts);
  line.appendChild(plat);
  line.appendChild(msg);
  return line;
}

function addActivityEvent(evtInput) {
  const evt = createActivityEvent(evtInput);
  activityEvents.unshift(evt);
  if (activityEvents.length > 50) activityEvents.pop();

  const actEl = document.getElementById("bottomTabActivity");
  const bodyEl = document.getElementById("bottomDockBody");
  const consoleEl = actEl?.querySelector(".activity-console");
  if (consoleEl) {
    const prevScroll = bodyEl ? bodyEl.scrollTop : 0;
    const lineEl = buildActivityLineElement(evt);
    consoleEl.prepend(lineEl);
    while (consoleEl.childElementCount > 50) {
      consoleEl.lastElementChild?.remove();
    }
    if (bodyEl && prevScroll > 0) {
      bodyEl.scrollTop = prevScroll + lineEl.offsetHeight;
    }
    return;
  }
  renderBottomDock();
}

function updateActivityTask(taskId, patch, eventSeq = null) {
  const t = activityTasks.find((item) => item.id === taskId);
  if (!t) return;
  if (!applyTaskUpdate(t, patch, eventSeq)) return;
  renderActivityPanel();
}

function escapeText(str) {
  const div = document.createElement("div");
  div.textContent = String(str ?? "");
  return div.innerHTML;
}

function renderMainWorkspaceForSelectedTask() {
  if (draftStatusActive || activityTasks.length === 0) return;
  const ordered = orderTasksForDisplay(activityTasks);
  const sel = activityTasks.find((t) => t.id === selectedTaskId) || ordered[0];
  if (!sel) return;

  const display = getStatusDisplay(sel.status);
  if (sel.status === TASK_STATUS.QUEUED) {
    const pos = getPendingQueuePosition(activityTasks, sel.id);
    setStatus(`Selected: ${sel.platform} · ${sel.title} · ${sel.qualityLabel} · Position #${pos ?? "?"}`, "info", display.badge);
  } else if (sel.status === TASK_STATUS.DOWNLOADING) {
    const pct = Math.round(sel.progress || 0);
    setStatus(`Selected: ${sel.platform} · ${sel.title} · ${sel.qualityLabel} · ${pct}%`, "info", display.badge);
  } else if (sel.status === TASK_STATUS.FINALIZING) {
    setStatus(`Selected: ${sel.platform} · ${sel.title} · ${sel.qualityLabel} · Processing final output…`, "info", display.badge);
  } else if (sel.status === TASK_STATUS.COMPLETED) {
    const sz = sel.totalSize ? ` (${sel.totalSize})` : "";
    setStatus(`Selected: ${sel.platform} · ${sel.title} · ${sel.qualityLabel}${sz}`, "success", display.badge);
  } else if (sel.status === TASK_STATUS.FAILED) {
    const errText = sel.error ? ` — ${sel.error}` : "";
    setStatus(`Selected: ${sel.platform} · ${sel.title}${errText}`, "error", display.badge);
  } else if (sel.status === TASK_STATUS.CANCEL_REQUESTED) {
    setStatus(`Selected: ${sel.platform} · ${sel.title} · Cancelling…`, "info", display.badge);
  } else if (sel.status === TASK_STATUS.CANCELED) {
    setStatus(`Selected: ${sel.platform} · ${sel.title} · Cancelled`, "info", display.badge);
  }
}

function renderActivityPanel() {
  renderRightDock();
  renderBottomDock();
  renderMainWorkspaceForSelectedTask();
  syncDownloadButtonState();
}

let activityHeroRefs = null;

function createHeroKvRow(label, valueStyle = "") {
  const row = document.createElement("div");
  row.className = "intel-kv";
  const k = document.createElement("span");
  k.className = "intel-k";
  k.textContent = label;
  const v = document.createElement("span");
  v.className = "intel-v";
  if (valueStyle) v.setAttribute("style", valueStyle);
  row.appendChild(k);
  row.appendChild(v);
  return { row, val: v };
}

function ensureActivityHeroDom(heroEl) {
  if (activityHeroRefs && heroEl.contains(activityHeroRefs.configBtn)) {
    return activityHeroRefs;
  }

  heroEl.innerHTML = "";

  const head = document.createElement("div");
  head.className = "activity-hero-head";
  const platformEl = document.createElement("span");
  platformEl.className = "activity-hero-platform";
  const badgeEl = document.createElement("span");
  badgeEl.className = "status-badge info";
  head.appendChild(platformEl);
  head.appendChild(badgeEl);

  const titleEl = document.createElement("div");
  titleEl.className = "activity-hero-title";

  // Queued state section
  const queuedWrap = document.createElement("div");
  queuedWrap.style.display = "none";
  queuedWrap.style.flexDirection = "column";
  queuedWrap.style.gap = "8px";
  const queuePos = createHeroKvRow("Queue Position");
  const queueProfile = createHeroKvRow("Profile");
  const queueNote = document.createElement("div");
  queueNote.className = "settings-note";
  queueNote.style.margin = "4px 0 0";
  queueNote.textContent = "Waiting in queue — will start automatically when current download finishes.";
  queuedWrap.appendChild(queuePos.row);
  queuedWrap.appendChild(queueProfile.row);
  queuedWrap.appendChild(queueNote);

  // Active / completed / failed / canceled state section
  const activeWrap = document.createElement("div");
  activeWrap.style.display = "none";
  activeWrap.style.flexDirection = "column";
  activeWrap.style.gap = "8px";
  const pctEl = document.createElement("div");
  pctEl.className = "activity-hero-pct";
  const barEl = document.createElement("div");
  barEl.className = "activity-hero-bar";
  const barFillEl = document.createElement("div");
  barFillEl.className = "activity-hero-bar-fill";
  barEl.appendChild(barFillEl);
  const quality = createHeroKvRow("Quality");
  const speed = createHeroKvRow("Speed");
  const size = createHeroKvRow("Size");
  const eta = createHeroKvRow("Remaining");
  const elapsed = createHeroKvRow("Elapsed");
  const error = createHeroKvRow("Error", "color:var(--color-danger)");
  activeWrap.appendChild(pctEl);
  activeWrap.appendChild(barEl);
  activeWrap.appendChild(quality.row);
  activeWrap.appendChild(speed.row);
  activeWrap.appendChild(size.row);
  activeWrap.appendChild(eta.row);
  activeWrap.appendChild(elapsed.row);
  activeWrap.appendChild(error.row);

  // Persistent action buttons (never destroyed/recreated on progress ticks)
  const actionsEl = document.createElement("div");
  actionsEl.className = "activity-hero-actions";

  const cancelBtn = document.createElement("button");
  cancelBtn.id = "cancelHeroTaskBtn";
  cancelBtn.className = "danger-sm";
  cancelBtn.type = "button";
  cancelBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const ordered = orderTasksForDisplay(activityTasks);
    const sel = activityTasks.find((t) => t.id === selectedTaskId) || ordered[0];
    if (sel) cancelTaskById(sel.id);
  });

  const retryBtn = document.createElement("button");
  retryBtn.id = "retryTaskBtn";
  retryBtn.className = "primary";
  retryBtn.type = "button";
  retryBtn.style.padding = "6px 12px";
  retryBtn.style.fontSize = "11px";
  retryBtn.textContent = "RETRY DOWNLOAD";
  retryBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const ordered = orderTasksForDisplay(activityTasks);
    const sel = activityTasks.find((t) => t.id === selectedTaskId) || ordered[0];
    if (sel?._snapshot) submitDownloadSnapshot(sel._snapshot);
  });

  const configBtn = document.createElement("button");
  configBtn.id = "openConfigFromProgressBtn";
  configBtn.className = "secondary-sm";
  configBtn.type = "button";
  configBtn.textContent = "CONFIGURE OPTIONS";
  configBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    setInspectorView("config");
  });

  actionsEl.appendChild(cancelBtn);
  actionsEl.appendChild(retryBtn);
  actionsEl.appendChild(configBtn);

  heroEl.appendChild(head);
  heroEl.appendChild(titleEl);
  heroEl.appendChild(queuedWrap);
  heroEl.appendChild(activeWrap);
  heroEl.appendChild(actionsEl);

  activityHeroRefs = {
    platformEl,
    badgeEl,
    titleEl,
    queuedWrap,
    queuePos,
    queueProfile,
    activeWrap,
    pctEl,
    barFillEl,
    quality,
    speed,
    size,
    eta,
    elapsed,
    error,
    cancelBtn,
    retryBtn,
    configBtn,
  };
  return activityHeroRefs;
}

function renderRightDock() {
  const heroEl = document.getElementById("activityHero");
  if (!heroEl) return;

  if (activityTasks.length === 0) {
    heroEl.style.display = "none";
    if (currentInspectorView === "progress") setInspectorView(hasMediaSummary ? "config" : "idle");
    return;
  }

  const ordered = orderTasksForDisplay(activityTasks);
  const sel = activityTasks.find((t) => t.id === selectedTaskId) || ordered[0];
  if (!sel) return;
  selectedTaskId = sel.id;

  if (currentInspectorView === "progress") {
    if (sel.mediaMeta) renderMediaSummaryFromMeta(sel.mediaMeta);
    setInspectorView("progress");
  }

  const refs = ensureActivityHeroDom(heroEl);
  const display = getStatusDisplay(sel.status);
  const pendingPos = getPendingQueuePosition(activityTasks, sel.id);
  const isQueued = sel.status === TASK_STATUS.QUEUED;
  const isDownloading = sel.status === TASK_STATUS.DOWNLOADING;
  const isFinalizing = sel.status === TASK_STATUS.FINALIZING;
  const isCancelRequested = sel.status === TASK_STATUS.CANCEL_REQUESTED;
  const isCancellable = isQueued || isDownloading || isFinalizing;
  const pct = isQueued ? 0 : (isFinalizing || sel.status === TASK_STATUS.COMPLETED) ? 100 : Math.round(sel.progress || 0);

  heroEl.style.display = "flex";
  refs.platformEl.textContent = String(sel.platform ?? "");
  refs.badgeEl.className = `status-badge ${display.badgeClass}`;
  refs.badgeEl.textContent = display.badge;
  refs.titleEl.title = String(sel.title ?? "");
  refs.titleEl.textContent = String(sel.title ?? "");

  if (isQueued) {
    refs.queuedWrap.style.display = "flex";
    refs.activeWrap.style.display = "none";
    refs.queuePos.val.textContent = pendingPos ? `#${pendingPos}` : "—";
    refs.queueProfile.val.textContent = String(sel.qualityLabel ?? "");
  } else {
    refs.queuedWrap.style.display = "none";
    refs.activeWrap.style.display = "flex";
    refs.pctEl.textContent = isFinalizing ? "100% · Finalizing" : isCancelRequested ? "Cancelling…" : `${pct}%`;
    refs.barFillEl.style.width = `${pct}%`;
    refs.quality.val.textContent = String(sel.qualityLabel ?? "");

    const showSpeed = Boolean(isDownloading && sel.speed);
    refs.speed.row.style.display = showSpeed ? "flex" : "none";
    if (showSpeed) refs.speed.val.textContent = String(sel.speed);

    const showSize = Boolean(sel.downloaded || sel.totalSize);
    refs.size.row.style.display = showSize ? "flex" : "none";
    if (showSize) refs.size.val.textContent = `${sel.downloaded || "—"} / ${sel.totalSize || "—"}`;

    const showEta = Boolean(isDownloading && sel.eta);
    refs.eta.row.style.display = showEta ? "flex" : "none";
    if (showEta) refs.eta.val.textContent = String(sel.eta);

    const showElapsed = sel.status !== TASK_STATUS.CANCELED && sel.startedAt;
    refs.elapsed.row.style.display = showElapsed ? "flex" : "none";
    if (showElapsed) refs.elapsed.val.textContent = formatElapsed(sel.startedAt, sel.finishedAt);

    const showError = Boolean(sel.error);
    refs.error.row.style.display = showError ? "flex" : "none";
    if (showError) refs.error.val.textContent = String(sel.error);
  }

  refs.cancelBtn.style.display = isCancellable ? "inline-flex" : "none";
  if (isCancellable) refs.cancelBtn.textContent = isQueued ? "CANCEL QUEUED" : "CANCEL DOWNLOAD";

  const showRetry = Boolean(sel.status === TASK_STATUS.FAILED && sel._snapshot);
  refs.retryBtn.style.display = showRetry ? "inline-flex" : "none";

  refs.configBtn.style.display = sourceInfo ? "inline-flex" : "none";
}

function renderBottomDock() {
  const queueEl   = document.getElementById("bottomTabQueue");
  const actEl     = document.getElementById("bottomTabActivity");
  const detailsEl = document.getElementById("bottomTabDetails");
  if (!queueEl || !actEl || !detailsEl) return;

  const ordered = orderTasksForDisplay(activityTasks);

  // 1. Download Queue — execution order (Active first, then Queued FIFO), whole row selectable
  if (ordered.length === 0) {
    queueEl.innerHTML = `<div class="dock-empty">No queued or recent downloads</div>`;
  } else {
    queueEl.innerHTML = "";
    ordered.forEach((t, idx) => {
      const display = getStatusDisplay(t.status);
      const pendingPos = getPendingQueuePosition(activityTasks, t.id);
      const pct = Math.round(t.progress || 0);
      const metaSummary = t.status === TASK_STATUS.QUEUED
        ? `${escapeText(t.qualityLabel)} · Position #${pendingPos ?? "?"}`
        : t.status === TASK_STATUS.FINALIZING
          ? `${escapeText(t.qualityLabel)} · Finalizing…`
          : t.status === TASK_STATUS.DOWNLOADING
            ? `${escapeText(t.qualityLabel)} · ${pct}%`
            : t.status === TASK_STATUS.COMPLETED
              ? `${escapeText(t.qualityLabel)} · 100%`
              : escapeText(t.qualityLabel);
      const isCancellable = t.status === TASK_STATUS.QUEUED || t.status === TASK_STATUS.DOWNLOADING || t.status === TASK_STATUS.FINALIZING;
      const row = document.createElement("div");
      row.className = `dock-row clickable${t.id === selectedTaskId ? " selected" : ""}`;
      row.setAttribute("role", "button");
      row.setAttribute("tabindex", "0");
      row.innerHTML = `
        <div class="dock-row-main">
          <span class="dock-row-meta">#${idx + 1}</span>
          <span class="dock-row-title" title="${escapeText(t.title)}">${escapeText(t.platform)} — ${escapeText(t.title)}</span>
        </div>
        <span class="dock-row-meta">${metaSummary}</span>
        <span class="status-badge ${display.badgeClass}">${escapeText(display.badge)}</span>
        <div class="dock-row-actions">
          ${isCancellable ? `<button type="button" class="danger-sm" data-act="cancel">CANCEL</button>` : ""}
          ${t.status === TASK_STATUS.FAILED && t._snapshot ? `<button type="button" class="secondary-sm" data-act="retry">RETRY</button>` : ""}
        </div>
      `;
      row.addEventListener("click", () => selectTask(t.id));
      row.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          selectTask(t.id);
        }
      });
      row.querySelector('[data-act="cancel"]')?.addEventListener("click", (e) => {
        e.stopPropagation();
        cancelTaskById(t.id);
      });
      row.querySelector('[data-act="retry"]')?.addEventListener("click", (e) => {
        e.stopPropagation();
        if (t._snapshot) submitDownloadSnapshot(t._snapshot);
      });
      queueEl.appendChild(row);
    });
  }

  // 2. Activity Events — continuous theme-aware terminal output (safe DOM, no cards)
  if (activityEvents.length === 0) {
    actEl.innerHTML = `<div class="dock-empty">No recent activity</div>`;
  } else if (!actEl.querySelector(".activity-console")) {
    actEl.innerHTML = "";
    const consoleEl = document.createElement("div");
    consoleEl.className = "activity-console";
    const frag = document.createDocumentFragment();
    for (const e of activityEvents) {
      frag.appendChild(buildActivityLineElement(e));
    }
    consoleEl.appendChild(frag);
    actEl.appendChild(consoleEl);
  }

  // 3. Selected Task Details
  const sel = activityTasks.find((t) => t.id === selectedTaskId) || activityTasks[0];
  if (!sel) {
    detailsEl.innerHTML = `<div class="dock-empty">Select a download task to view details</div>`;
  } else {
    detailsEl.innerHTML = `
      <div class="intel-kv"><span class="intel-k">Filename / Title</span><span class="intel-v">${escapeText(sel.title)}</span></div>
      <div class="intel-kv"><span class="intel-k">Platform</span><span class="intel-v">${escapeText(sel.platform)}</span></div>
      <div class="intel-kv"><span class="intel-k">Format / Quality</span><span class="intel-v">${escapeText(sel.qualityLabel)}</span></div>
      <div class="intel-kv"><span class="intel-k">Status</span><span class="intel-v">${escapeText(sel.status)}</span></div>
      <div class="intel-kv"><span class="intel-k">File Size</span><span class="intel-v">${escapeText(sel.totalSize || "Pending")}</span></div>
      <div class="intel-kv"><span class="intel-k">Started</span><span class="intel-v">${escapeText(formatTimeOfDay(sel.startedAt))}</span></div>
      <div class="intel-kv"><span class="intel-k">Completed</span><span class="intel-v">${escapeText(formatTimeOfDay(sel.finishedAt))}</span></div>
      ${sel.error ? `<div class="intel-kv"><span class="intel-k">Error</span><span class="intel-v" style="color:var(--color-danger)">${escapeText(sel.error)}</span></div>` : ""}
    `;
  }
}

function toggleRightDock() {
  dockState.rightCollapsed = !dockState.rightCollapsed;
  saveDockState();
  applyDockState();
}

function toggleBottomDock() {
  dockState.bottomCollapsed = !dockState.bottomCollapsed;
  saveDockState();
  applyDockState();
}

document.getElementById("collapseRightDockBtn")?.addEventListener("click", toggleRightDock);
document.getElementById("collapseBottomDockBtn")?.addEventListener("click", toggleBottomDock);
document.getElementById("backToProgressBtn")?.addEventListener("click", () => {
  setInspectorView("progress");
});

modeSelect?.addEventListener("change", syncDownloadButtonState);
qualitySelect?.addEventListener("change", syncDownloadButtonState);
fpsSelect?.addEventListener("change", syncDownloadButtonState);
maxQualityToggle?.addEventListener("change", syncDownloadButtonState);

document.querySelectorAll(".dock-tab").forEach((b) => {
  b.addEventListener("click", () => {
    dockState.bottomTab = b.getAttribute("data-dock-tab") || "queue";
    if (dockState.bottomCollapsed) dockState.bottomCollapsed = false;
    saveDockState();
    applyDockState();
  });
});

/* =====================================================
   APPEARANCE: VS CODE-STYLE THEME GALLERY
===================================================== */
let currentThemeId = loadSavedThemeId();

function renderThemeGalleries() {
  const darkGrid  = document.getElementById("themeGalleryDark");
  const lightGrid = document.getElementById("themeGalleryLight");
  if (!darkGrid || !lightGrid) return;

  darkGrid.innerHTML  = "";
  lightGrid.innerHTML = "";

  for (const theme of THEME_REGISTRY) {
    const t = theme.tokens;
    const isSelected = theme.id === currentThemeId;
    const card = document.createElement("button");
    card.type = "button";
    card.className = `theme-card${isSelected ? " selected" : ""}`;
    card.setAttribute("data-theme-option", theme.id);
    card.innerHTML = `
      <div class="theme-mini-preview" style="background:${t["--color-app-background"]};border-color:${t["--color-border"]}">
        <div class="theme-mini-header" style="background:${t["--color-surface"]};border-color:${t["--color-border-subtle"]}">
          <span class="theme-mini-dot" style="background:${t["--color-accent"]}"></span>
          <span class="theme-mini-dot" style="background:${t["--color-success"]}"></span>
          <span class="theme-mini-dot" style="background:${t["--color-warning"]}"></span>
        </div>
        <div class="theme-mini-body">
          <div class="theme-mini-sidebar" style="background:${t["--color-sidebar-background"]};border-color:${t["--color-border-subtle"]}"></div>
          <div class="theme-mini-msgs">
            <div class="theme-mini-msg" style="background:${t["--color-surface"]};border-left-color:${t["--color-accent"]}"></div>
            <div class="theme-mini-msg" style="background:${t["--color-surface-secondary"]};border-left-color:${t["--color-success"]}"></div>
          </div>
        </div>
      </div>
      <div class="theme-card-meta">
        <div class="theme-card-title-row">
          <span class="theme-card-name">${escapeText(theme.name)}</span>
          ${isSelected ? '<span class="theme-selected-badge">ACTIVE</span>' : ""}
        </div>
        <div class="theme-palette-strip">
          <span style="background:${t["--color-app-background"]}"></span>
          <span style="background:${t["--color-surface"]}"></span>
          <span style="background:${t["--color-accent"]}"></span>
          <span style="background:${t["--color-text-primary"]}"></span>
          <span style="background:${t["--color-success"]}"></span>
        </div>
      </div>
    `;
    card.addEventListener("click", () => {
      const applied = applyThemeById(theme.id);
      currentThemeId = applied.id;
      renderThemeGalleries();
    });

    if (theme.category === "dark") darkGrid.appendChild(card);
    else lightGrid.appendChild(card);
  }
}

/* =====================================================
   SETTINGS MODAL & SECURE COOKIE IMPORT WORKFLOW
===================================================== */
const settingsModal = document.getElementById("settingsModal");

function switchSettingsTab(tab) {
  const genTab  = document.getElementById("settingsTabGeneral");
  const appTab  = document.getElementById("settingsTabAppearance");
  const cookTab = document.getElementById("settingsTabCookies");
  const updTab  = document.getElementById("settingsTabUpdates");
  const titleEl = document.getElementById("settingsSectionTitle");
  const descEl  = document.getElementById("settingsSectionDesc");

  if (genTab)  genTab.style.display  = tab === "general" ? "flex" : "none";
  if (appTab)  appTab.style.display  = tab === "appearance" ? "flex" : "none";
  if (cookTab) cookTab.style.display = tab === "cookies" ? "flex" : "none";
  if (updTab)  updTab.style.display  = tab === "updates" ? "flex" : "none";

  if (titleEl) {
    titleEl.textContent = tab === "general"
      ? "GENERAL — APPLICATION MENU"
      : tab === "appearance"
        ? "APPEARANCE"
        : tab === "updates"
          ? "APPLICATION UPDATES"
          : "COOKIES & ACCOUNTS";
  }
  if (descEl) {
    descEl.textContent = tab === "general"
      ? "File, Edit, View, and Window commands migrated from the native application menu."
      : tab === "appearance"
        ? "Choose a color theme for Coevas Terminal. Changes apply immediately and persist across restarts."
        : tab === "updates"
          ? "Check for official GitHub Releases, download updates with your approval, and restart to install."
          : "Import exported Netscape or JSON cookies for YouTube or shared social platforms. Cookie values are never displayed.";
  }

  document.querySelectorAll(".settings-nav-btn").forEach((b) => {
    b.classList.toggle("active", b.getAttribute("data-tab") === tab);
  });

  if (tab === "cookies") refreshCookieSettingsStatus();
  if (tab === "updates") refreshUpdaterUI();
}

document.querySelectorAll('[data-app-cmd="new-download"]').forEach((b) => {
  b.addEventListener("click", () => {
    settingsModal?.classList.remove("open");
    clearTargetUrlInput();
  });
});

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "n") {
    e.preventDefault();
    document.querySelector('[data-app-cmd="new-download"]')?.click();
  } else if ((e.ctrlKey || e.metaKey) && e.key === ",") {
    e.preventDefault();
    document.getElementById("openSettingsBtn")?.click();
  }
});

document.querySelectorAll("[data-win-action]").forEach((b) => {
  b.addEventListener("click", async () => {
    const action = b.getAttribute("data-win-action");
    if (!action) return;
    if (typeof window.electron?.windowAction === "function") {
      await window.electron.windowAction(action);
    } else if (action === "reload" || action === "force-reload") {
      window.location.reload();
    }
  });
});

document.querySelectorAll(".settings-nav-btn").forEach((b) => {
  b.addEventListener("click", () => switchSettingsTab(b.getAttribute("data-tab") || "appearance"));
});

document.getElementById("openSettingsBtn")?.addEventListener("click", () => {
  renderThemeGalleries();
  refreshCookieSettingsStatus();
  refreshUpdaterUI();
  settingsModal?.classList.add("open");
});

/* =====================================================
   APPLICATION UPDATES (GITHUB RELEASES / NSIS)
===================================================== */
let latestUpdateState = null;

function formatUpdateProgressText(progress) {
  if (!progress) return "0%";
  const pct = Math.round(progress.percent || 0);
  const transferred = progress.transferred ? formatBytes(progress.transferred) : null;
  const total = progress.total ? formatBytes(progress.total) : null;
  const speed = progress.bytesPerSecond ? `${formatBytes(progress.bytesPerSecond)}/s` : null;
  const parts = [`${pct}%`];
  if (transferred && total) parts.push(`${transferred} / ${total}`);
  if (speed) parts.push(speed);
  return parts.join(" · ");
}

function renderUpdateState(state) {
  latestUpdateState = state;
  const banner = document.getElementById("updateBanner");
  const bannerBadge = document.getElementById("updateBannerBadge");
  const bannerTitle = document.getElementById("updateBannerTitle");
  const bannerDesc = document.getElementById("updateBannerDesc");
  const bannerProgWrap = document.getElementById("updateBannerProgressWrap");
  const bannerProgFill = document.getElementById("updateBannerProgressFill");
  const bannerProgText = document.getElementById("updateBannerProgressText");
  const bannerNotesBtn = document.getElementById("updateBannerNotesBtn");
  const bannerPrimaryBtn = document.getElementById("updateBannerPrimaryBtn");
  const bannerLaterBtn = document.getElementById("updateBannerLaterBtn");

  const setBadge = document.getElementById("updateSettingsBadge");
  const setInstalled = document.getElementById("updateInstalledVersion");
  const setLatest = document.getElementById("updateLatestVersion");
  const setStatusEl = document.getElementById("updateStatusText");
  const setChannelDesc = document.getElementById("updateSettingsChannelDesc");
  const setProgWrap = document.getElementById("updateSettingsProgressWrap");
  const setProgFill = document.getElementById("updateSettingsProgressFill");
  const setProgMeta = document.getElementById("updateSettingsProgressMeta");
  const checkBtn = document.getElementById("checkUpdatesBtn");
  const setNotesBtn = document.getElementById("settingsReleaseNotesBtn");
  const setDlBtn = document.getElementById("settingsDownloadUpdateBtn");
  const setInstBtn = document.getElementById("settingsInstallUpdateBtn");

  if (!state) return;

  // Settings tab rendering
  if (setInstalled) setInstalled.textContent = state.currentVersion ? `v${state.currentVersion}` : "—";
  if (setLatest) setLatest.textContent = state.latestVersion ? `v${state.latestVersion}` : (state.status === "not-available" && state.currentVersion ? `v${state.currentVersion}` : "—");
  if (setChannelDesc) {
    setChannelDesc.textContent = state.channel === "msix-store"
      ? "Microsoft Store (MSIX) installation — updates are managed automatically by Microsoft Store."
      : state.channel === "development"
        ? "Development mode — automatic GitHub update checks are disabled."
        : "Packaged NSIS installation — updates are delivered from official GitHub Releases.";
  }

  if (setBadge) {
    setBadge.classList.remove("info", "success", "error");
    if (state.status === "downloaded" || state.status === "not-available") setBadge.classList.add("success");
    else if (state.status === "error") setBadge.classList.add("error");
    else setBadge.classList.add("info");
    setBadge.textContent = state.status === "not-available" ? "UP TO DATE"
      : state.status === "available" ? "UPDATE AVAILABLE"
      : state.status === "downloading" ? "DOWNLOADING"
      : state.status === "downloaded" ? "READY TO INSTALL"
      : state.status === "checking" ? "CHECKING"
      : state.status === "error" ? "ERROR"
      : state.channel === "msix-store" ? "STORE MANAGED"
      : "IDLE";
  }

  if (setStatusEl) {
    setStatusEl.textContent = !state.eligible
      ? (state.reason || "Updates are unavailable in this build.")
      : state.status === "checking" ? "Checking GitHub Releases for updates…"
      : state.status === "available" ? `Version v${state.latestVersion} is available.`
      : state.status === "downloading" ? `Downloading v${state.latestVersion}…`
      : state.status === "downloaded" ? `Version v${state.latestVersion} is ready to install.`
      : state.status === "not-available" ? "You're already using the latest version."
      : state.status === "error" ? (state.error || "Update check failed.")
      : "Ready to check for updates.";
  }

  if (setProgWrap && setProgFill && setProgMeta) {
    const showProg = state.status === "downloading";
    setProgWrap.style.display = showProg ? "flex" : "none";
    if (showProg) {
      const pct = Math.round(state.progress?.percent || 0);
      setProgFill.style.width = `${pct}%`;
      setProgMeta.textContent = formatUpdateProgressText(state.progress);
    }
  }

  if (checkBtn) checkBtn.disabled = !state.eligible || state.status === "checking" || state.status === "downloading";
  if (setNotesBtn) setNotesBtn.style.display = (state.status === "available" || state.status === "downloaded") ? "inline-flex" : "none";
  if (setDlBtn) setDlBtn.style.display = (state.eligible && (state.status === "available" || (state.status === "error" && state.latestVersion))) ? "inline-flex" : "none";
  if (setInstBtn) setInstBtn.style.display = (state.eligible && state.status === "downloaded") ? "inline-flex" : "none";

  // Top notification banner rendering
  if (!banner) return;
  const showBanner = state.eligible && !state.dismissed && (
    state.status === "available" ||
    state.status === "downloading" ||
    state.status === "downloaded" ||
    (state.status === "error" && Boolean(state.latestVersion))
  );
  banner.style.display = showBanner ? "flex" : "none";
  if (!showBanner) return;

  if (bannerBadge) {
    bannerBadge.classList.remove("info", "success", "error");
    bannerBadge.classList.add(state.status === "downloaded" ? "success" : state.status === "error" ? "error" : "info");
    bannerBadge.textContent = state.status === "downloaded" ? "READY" : state.status === "downloading" ? "DOWNLOADING" : state.status === "error" ? "ERROR" : "UPDATE";
  }

  if (bannerTitle && bannerDesc) {
    if (state.status === "available") {
      bannerTitle.textContent = `New Update Available (v${state.latestVersion})`;
      bannerDesc.textContent = `Installed: v${state.currentVersion} · A new version of Coevas Terminal is available.`;
    } else if (state.status === "downloading") {
      bannerTitle.textContent = `Downloading Update v${state.latestVersion}`;
      bannerDesc.textContent = "Downloading installer in the background…";
    } else if (state.status === "downloaded") {
      bannerTitle.textContent = `Update Ready to Install (v${state.latestVersion})`;
      bannerDesc.textContent = "Restart Coevas Terminal to install the update. Your settings and cookies will be preserved.";
    } else if (state.status === "error") {
      bannerTitle.textContent = "Update Download Failed";
      bannerDesc.textContent = state.error || "Update download failed. You can retry.";
    }
  }

  if (bannerProgWrap && bannerProgFill && bannerProgText) {
    const showProg = state.status === "downloading";
    bannerProgWrap.style.display = showProg ? "flex" : "none";
    if (showProg) {
      bannerProgFill.style.width = `${Math.round(state.progress?.percent || 0)}%`;
      bannerProgText.textContent = formatUpdateProgressText(state.progress);
    }
  }

  if (bannerNotesBtn) bannerNotesBtn.style.display = (state.status === "available" || state.status === "downloaded") ? "inline-flex" : "none";
  if (bannerPrimaryBtn) {
    if (state.status === "available" || state.status === "error") {
      bannerPrimaryBtn.textContent = state.status === "error" ? "RETRY DOWNLOAD" : "DOWNLOAD UPDATE";
      bannerPrimaryBtn.style.display = "inline-flex";
    } else if (state.status === "downloaded") {
      bannerPrimaryBtn.textContent = "RESTART & INSTALL";
      bannerPrimaryBtn.style.display = "inline-flex";
    } else {
      bannerPrimaryBtn.style.display = "none";
    }
  }
  if (bannerLaterBtn) {
    bannerLaterBtn.textContent = state.status === "error" ? "DISMISS" : "LATER";
    bannerLaterBtn.style.display = state.status === "downloading" ? "none" : "inline-flex";
  }
}

async function refreshUpdaterUI() {
  if (typeof window.electron?.getUpdateState !== "function") return;
  try {
    const st = await window.electron.getUpdateState();
    if (st) renderUpdateState(st);
  } catch {}
}

document.getElementById("checkUpdatesBtn")?.addEventListener("click", async () => {
  if (typeof window.electron?.checkForUpdates !== "function") return;
  const st = await window.electron.checkForUpdates();
  if (st) renderUpdateState(st);
});

const triggerUpdateDownload = async () => {
  if (typeof window.electron?.downloadUpdate !== "function") return;
  const res = await window.electron.downloadUpdate();
  if (res?.state) renderUpdateState(res.state);
};

const triggerUpdateInstall = async () => {
  if (typeof window.electron?.installUpdate !== "function") return;
  await window.electron.installUpdate();
};

const triggerOpenReleaseNotes = async () => {
  if (typeof window.electron?.openReleaseNotes !== "function") return;
  await window.electron.openReleaseNotes(latestUpdateState?.releaseNotesUrl || "");
};

document.getElementById("settingsDownloadUpdateBtn")?.addEventListener("click", triggerUpdateDownload);
document.getElementById("settingsInstallUpdateBtn")?.addEventListener("click", triggerUpdateInstall);
document.getElementById("settingsReleaseNotesBtn")?.addEventListener("click", triggerOpenReleaseNotes);
document.getElementById("updateBannerNotesBtn")?.addEventListener("click", triggerOpenReleaseNotes);

document.getElementById("updateBannerPrimaryBtn")?.addEventListener("click", async () => {
  if (latestUpdateState?.status === "downloaded") {
    await triggerUpdateInstall();
  } else {
    await triggerUpdateDownload();
  }
});

document.getElementById("updateBannerLaterBtn")?.addEventListener("click", async () => {
  if (typeof window.electron?.dismissUpdateNotification === "function") {
    const st = await window.electron.dismissUpdateNotification();
    if (st) renderUpdateState(st);
  }
});

if (typeof window.electron?.onUpdateStatus === "function") {
  window.electron.onUpdateStatus((st) => renderUpdateState(st));
}
if (typeof window.electron?.onUpdateProgress === "function") {
  window.electron.onUpdateProgress((progress) => {
    if (latestUpdateState) {
      renderUpdateState({ ...latestUpdateState, status: "downloading", progress });
    }
  });
}
refreshUpdaterUI();

document.getElementById("closeSettingsBtn")?.addEventListener("click", () => {
  settingsModal?.classList.remove("open");
});

settingsModal?.addEventListener("click", (e) => {
  if (e.target === settingsModal) settingsModal.classList.remove("open");
});

function formatUpdatedDate(iso) {
  if (!iso) return "Never";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return "Recently";
  }
}

function applyCookieBadge(badgeEl, updatedEl, info) {
  if (!badgeEl || !updatedEl || !info) return;
  badgeEl.classList.remove("success", "warning", "error");
  if (info.statusTone === "success") badgeEl.classList.add("success");
  else if (info.statusTone === "warning") badgeEl.classList.add("warning");
  else if (info.statusTone === "error") badgeEl.classList.add("error");
  badgeEl.textContent = (info.statusLabel || "Not configured").toUpperCase();
  updatedEl.textContent = formatUpdatedDate(info.lastUpdated);
}

async function refreshCookieSettingsStatus() {
  try {
    const res  = await fetch("/cookies/status");
    const data = await res.json();
    applyCookieBadge(
      document.getElementById("ytCookieBadge"),
      document.getElementById("ytCookieUpdated"),
      data?.status?.youtube
    );
    applyCookieBadge(
      document.getElementById("fbInstaCookieBadge"),
      document.getElementById("fbInstaCookieUpdated"),
      data?.status?.fbinsta
    );
  } catch {}
}

let pendingCookieImport = null;

function showCookieFeedback({ title, text, tone = "info", warnings = [], needsConfirm = false }) {
  const box   = document.getElementById("cookieFeedbackBox");
  const tEl   = document.getElementById("cookieFeedbackTitle");
  const txtEl = document.getElementById("cookieFeedbackText");
  const wList = document.getElementById("cookieWarningsList");
  const cActs = document.getElementById("cookieConfirmActions");
  if (!box || !tEl || !txtEl || !wList || !cActs) return;

  box.style.display = "block";
  tEl.textContent = title;
  tEl.style.color = tone === "error" ? "var(--color-danger)" : tone === "success" ? "var(--color-success)" : "var(--color-accent)";
  txtEl.textContent = text;

  if (warnings.length > 0) {
    wList.style.display = "block";
    wList.innerHTML = warnings.map((w) => `<li>${escapeText(w)}</li>`).join("");
  } else {
    wList.style.display = "none";
    wList.innerHTML = "";
  }

  cActs.style.display = needsConfirm ? "flex" : "none";
}

async function validateAndMaybeImport(platform, content) {
  try {
    const res = await fetch("/cookies/validate", {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ platform, content }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.valid) {
      pendingCookieImport = null;
      showCookieFeedback({
        title: "FILE VALIDATION FAILED",
        text: `${data.error || "Invalid cookie file."} Previous configuration preserved.`,
        tone: "error",
      });
      return;
    }

    if (data.hasPrevious) {
      pendingCookieImport = { platform, content };
      showCookieFeedback({
        title: "CONFIRM REPLACEMENT",
        text: `Validated ${data.entryCount} entries (${String(data.format).toUpperCase()}). Replace existing ${platform === "youtube" ? "YouTube" : "Shared Social"} cookies?`,
        tone: "info",
        warnings: data.warnings || [],
        needsConfirm: true,
      });
      return;
    }

    await commitCookieImport(platform, content);
  } catch (err) {
    pendingCookieImport = null;
    showCookieFeedback({
      title: "COOKIE IMPORT FAILED",
      text: `${err.message || "Could not validate cookie file."} Previous configuration preserved.`,
      tone: "error",
    });
  }
}

async function commitCookieImport(platform, contentOrToken, isElectronToken = false) {
  try {
    let data;
    if (isElectronToken && typeof window.electron?.commitCookieImport === "function") {
      data = await window.electron.commitCookieImport(contentOrToken, platform);
    } else {
      const res = await fetch("/cookies/import", {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify({ platform, content: contentOrToken }),
      });
      data = await res.json();
      if (!res.ok) data.ok = false;
    }

    pendingCookieImport = null;
    if (!data?.ok) {
      showCookieFeedback({
        title: "COOKIE REPLACEMENT FAILED",
        text: `${data?.error || "Save failed."} Previous configuration preserved.`,
        tone: "error",
      });
      return;
    }

    showCookieFeedback({
      title: "COOKIES SAVED",
      text: `Updated ${platform === "youtube" ? "YouTube" : "Shared Social"} cookies (${data.entries} entries, encrypted at rest).`,
      tone: "success",
      warnings: data.warnings || [],
      needsConfirm: false,
    });
    await refreshCookieSettingsStatus();
  } catch (err) {
    showCookieFeedback({
      title: "COOKIE REPLACEMENT FAILED",
      text: `${err.message || "Save failed."} Previous configuration preserved.`,
      tone: "error",
    });
  }
}

async function startCookieImportFlow(platform) {
  if (typeof window.electron?.selectAndValidateCookie === "function") {
    const picked = await window.electron.selectAndValidateCookie(platform);
    if (picked?.canceled) return;
    if (!picked?.valid || !picked?.token) {
      pendingCookieImport = null;
      showCookieFeedback({
        title: "FILE VALIDATION FAILED",
        text: `${picked?.error || "Selected file could not be validated."} Previous configuration preserved.`,
        tone: "error",
      });
      return;
    }

    if (picked.hasPrevious) {
      pendingCookieImport = { platform, token: picked.token, isElectronToken: true };
      showCookieFeedback({
        title: "CONFIRM REPLACEMENT",
        text: `Validated ${picked.entryCount} entries (${String(picked.format).toUpperCase()}). Replace existing ${platform === "youtube" ? "YouTube" : "Shared Social"} cookies?`,
        tone: "info",
        warnings: picked.warnings || [],
        needsConfirm: true,
      });
      return;
    }

    await commitCookieImport(platform, picked.token, true);
    return;
  }

  const fileInput = document.getElementById("cookieFileInput");
  if (!fileInput) return;
  fileInput.value = "";
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      await validateAndMaybeImport(platform, content);
    } catch {
      showCookieFeedback({
        title: "FILE CANNOT BE READ",
        text: "Selected file could not be read. Previous configuration preserved.",
        tone: "error",
      });
    }
  };
  fileInput.click();
}

document.getElementById("importYtCookiesBtn")?.addEventListener("click", () => startCookieImportFlow("youtube"));
document.getElementById("importFbInstaCookiesBtn")?.addEventListener("click", () => startCookieImportFlow("fbinsta"));
document.getElementById("cancelReplaceCookieBtn")?.addEventListener("click", () => {
  pendingCookieImport = null;
  showCookieFeedback({ title: "CANCELED", text: "Previous cookie configuration preserved.", tone: "info" });
});
document.getElementById("confirmReplaceCookieBtn")?.addEventListener("click", async () => {
  if (!pendingCookieImport) return;
  if (pendingCookieImport.isElectronToken) {
    await commitCookieImport(pendingCookieImport.platform, pendingCookieImport.token, true);
  } else {
    await commitCookieImport(pendingCookieImport.platform, pendingCookieImport.content, false);
  }
});

/* =====================================================
   INIT
===================================================== */
applyThemeById(currentThemeId);
applyDockState();
setInspectorView("idle");
renderThemeGalleries();
renderActivityPanel();
disableDownload(true, "Paste a link", "IDLE");
updatePlatformBadge();
