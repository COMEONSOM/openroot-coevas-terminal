// ============================================================
// Coevas Terminal — Download Activity & Dock State Model
// Single source of truth for Right-Side Dock & Bottom Dock.
// Never exposes raw URLs, cookie paths, or CLI arguments.
// ============================================================

export function sanitizeActivityTitle(rawTitle, fallback = "Media Download") {
  const s = String(rawTitle || "").trim();
  if (!s) return fallback;
  if (/^https?:\/\//i.test(s) || /^[a-zA-Z]:\\/.test(s) || s.startsWith("/")) return fallback;
  return s.length > 52 ? s.slice(0, 49) + "..." : s;
}

export function sanitizeEventMessage(rawLine = "") {
  const s = String(rawLine || "").trim();
  if (!s) return null;
  // Never surface raw URLs, cookie paths, or CLI flags in the user-facing Activity dock
  if (/https?:\/\/|--cookies|--ffmpeg-location|cookies_|[a-zA-Z]:\\/.test(s)) return null;
  return s.length > 120 ? s.slice(0, 117) + "..." : s;
}

export const TASK_STATUS = {
  QUEUED: "Queued",
  DOWNLOADING: "Downloading",
  FINALIZING: "Finalizing",
  COMPLETED: "Completed",
  FAILED: "Failed",
  CANCEL_REQUESTED: "Cancel Requested",
  CANCELED: "Canceled",
};

const TERMINAL_STATUSES = new Set([
  TASK_STATUS.COMPLETED,
  TASK_STATUS.FAILED,
  TASK_STATUS.CANCELED,
]);

const ACTIVE_STATUSES = new Set([
  TASK_STATUS.DOWNLOADING,
  TASK_STATUS.FINALIZING,
  TASK_STATUS.CANCEL_REQUESTED,
]);

const ALLOWED_TRANSITIONS = {
  [TASK_STATUS.QUEUED]: new Set([
    TASK_STATUS.DOWNLOADING,
    TASK_STATUS.CANCEL_REQUESTED,
    TASK_STATUS.CANCELED,
    TASK_STATUS.FAILED,
  ]),
  [TASK_STATUS.DOWNLOADING]: new Set([
    TASK_STATUS.FINALIZING,
    TASK_STATUS.COMPLETED,
    TASK_STATUS.FAILED,
    TASK_STATUS.CANCEL_REQUESTED,
    TASK_STATUS.CANCELED,
  ]),
  [TASK_STATUS.FINALIZING]: new Set([
    TASK_STATUS.COMPLETED,
    TASK_STATUS.FAILED,
    TASK_STATUS.CANCEL_REQUESTED,
    TASK_STATUS.CANCELED,
  ]),
  [TASK_STATUS.CANCEL_REQUESTED]: new Set([
    TASK_STATUS.CANCELED,
    TASK_STATUS.FAILED,
  ]),
  [TASK_STATUS.COMPLETED]: new Set(),
  [TASK_STATUS.FAILED]: new Set(),
  [TASK_STATUS.CANCELED]: new Set(),
};

export function isTerminalTaskStatus(status) {
  return TERMINAL_STATUSES.has(status);
}

export function isActiveTaskStatus(status) {
  return ACTIVE_STATUSES.has(status);
}

export function canTransitionTaskStatus(fromStatus, toStatus) {
  if (!fromStatus || fromStatus === toStatus) return true;
  const allowed = ALLOWED_TRANSITIONS[fromStatus];
  return allowed ? allowed.has(toStatus) : false;
}

export function getStatusDisplay(status) {
  switch (status) {
    case TASK_STATUS.QUEUED:
      return { badge: "QUEUED", label: "Waiting for queue execution", badgeClass: "info" };
    case TASK_STATUS.DOWNLOADING:
      return { badge: "DOWNLOADING", label: "Downloading media", badgeClass: "info" };
    case TASK_STATUS.FINALIZING:
      return { badge: "FINALIZING", label: "Processing final output…", badgeClass: "info" };
    case TASK_STATUS.COMPLETED:
      return { badge: "COMPLETED", label: "Download completed successfully", badgeClass: "success" };
    case TASK_STATUS.FAILED:
      return { badge: "FAILED", label: "Download failed", badgeClass: "error" };
    case TASK_STATUS.CANCEL_REQUESTED:
      return { badge: "CANCELLING", label: "Cancellation requested", badgeClass: "info" };
    case TASK_STATUS.CANCELED:
      return { badge: "CANCELLED", label: "Download cancelled", badgeClass: "error" };
    default:
      return { badge: String(status || "UNKNOWN").toUpperCase(), label: "", badgeClass: "info" };
  }
}

export function getPendingQueuePosition(tasks = [], taskId) {
  const queued = tasks
    .filter((t) => t.status === TASK_STATUS.QUEUED)
    .sort((a, b) => (a.createdSeq || 0) - (b.createdSeq || 0));
  const idx = queued.findIndex((t) => t.id === taskId);
  return idx === -1 ? null : idx + 1;
}

export function applyTaskUpdate(task, patch = {}, eventSeq = null) {
  if (!task || !patch) return false;
  if (eventSeq != null && task._lastEventSeq != null && eventSeq < task._lastEventSeq) {
    return false;
  }

  const nextStatus = patch.status;
  if (nextStatus && nextStatus !== task.status) {
    if (!canTransitionTaskStatus(task.status, nextStatus)) {
      return false;
    }
  } else if (!nextStatus && (isTerminalTaskStatus(task.status) || task.status === TASK_STATUS.FINALIZING || task.status === TASK_STATUS.CANCEL_REQUESTED)) {
    // Ignore late transfer progress/speed/eta updates once transfer is finalizing, cancelling, or terminal
    if ("progress" in patch || "speed" in patch || "eta" in patch) {
      return false;
    }
  }

  Object.assign(task, patch);
  if (eventSeq != null) task._lastEventSeq = eventSeq;

  if (task.status === TASK_STATUS.QUEUED) {
    task.progress = 0;
    task.speed = null;
    task.eta = null;
  } else if (task.status === TASK_STATUS.FINALIZING) {
    task.progress = 100;
    task.speed = null;
    task.eta = null;
  } else if (task.status === TASK_STATUS.COMPLETED) {
    task.progress = 100;
    task.speed = null;
    task.eta = null;
  } else if (task.status === TASK_STATUS.FAILED || task.status === TASK_STATUS.CANCELED || task.status === TASK_STATUS.CANCEL_REQUESTED) {
    task.speed = null;
    task.eta = null;
  }

  return true;
}

let seqCounter = 0;

export function createActivityTask({ id, platform, title, qualityLabel = "Auto", mediaMeta = null, status = TASK_STATUS.DOWNLOADING }) {
  seqCounter += 1;
  return {
    id: id || `job-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    createdSeq: seqCounter,
    platform: String(platform || "Media"),
    title: sanitizeActivityTitle(title, `${platform || "Media"} Download`),
    qualityLabel: String(qualityLabel || "Auto"),
    mediaMeta: mediaMeta ? { ...mediaMeta } : null,
    status,
    progress: 0,
    downloaded: null,
    totalSize: null,
    speed: null,
    eta: null,
    error: null,
    startedAt: status === TASK_STATUS.QUEUED ? null : Date.now(),
    finishedAt: null,
    _lastEventSeq: 0,
  };
}

/**
 * Orders tasks to match actual sequential execution order:
 * 1. Currently Downloading / Finalizing / Cancel Requested
 * 2. Queued in FIFO order (createdSeq ascending)
 * 3. Completed / Failed / Canceled (most recent first)
 */
export function orderTasksForDisplay(tasks = []) {
  const rank = (s) => (isActiveTaskStatus(s) ? 0 : s === TASK_STATUS.QUEUED ? 1 : 2);
  return [...tasks].sort((a, b) => {
    const ra = rank(a.status);
    const rb = rank(b.status);
    if (ra !== rb) return ra - rb;
    if (ra === 1) return (a.createdSeq || 0) - (b.createdSeq || 0);
    return (b.createdSeq || 0) - (a.createdSeq || 0);
  });
}

export function isFinalizingLogLine(line = "") {
  const text = String(line || "");
  return /\[(Merger|ExtractAudio|ffmpeg|Metadata|Fixup\w*|EmbedThumbnail)\]/i.test(text)
    || /\b(merging formats|post-?processing|zipping \d+ files|streaming:)\b/i.test(text);
}

export function parseProgressLogLine(line = "") {
  const text = String(line || "");
  const out = {};

  const pctMatch = text.match(/\[download\]\s+(\d{1,3}(?:\.\d+)?)%/i) || text.match(/\b(\d{1,3}(?:\.\d+)?)%/);
  if (pctMatch) {
    const pct = Math.min(100, Math.max(0, Number(pctMatch[1])));
    if (Number.isFinite(pct)) out.progress = pct;
  }

  const totalMatch = text.match(/\bof\s+~?([\d.]+\s*[KMGTP]?i?B)/i);
  if (totalMatch) out.totalSize = totalMatch[1].replace(/\s+/g, "");

  const speedMatch = text.match(/\bat\s+([\d.]+\s*[KMGTP]?i?B\/s)/i);
  if (speedMatch) out.speed = speedMatch[1].replace(/\s+/g, "");

  const etaMatch = text.match(/\bETA\s+(\d{1,2}:\d{2}(?::\d{2})?)/i);
  if (etaMatch) out.eta = etaMatch[1];

  return out;
}

export function formatElapsed(startedAt, finishedAt = null, now = Date.now()) {
  const end = finishedAt || now;
  const secs = Math.max(0, Math.floor((end - startedAt) / 1000));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function formatTimeOfDay(ts) {
  if (!ts) return "—";
  try {
    return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  } catch {
    return "—";
  }
}

export function createActivityEvent({ platform, message, tone = "info", timestamp = Date.now() }) {
  return {
    id: `evt-${timestamp}-${Math.random().toString(36).slice(2, 6)}`,
    platform: String(platform || "System"),
    message: sanitizeEventMessage(message) || "Status updated",
    tone,
    timestamp,
  };
}

export function buildSubmissionKey({ url, mode = "video", quality = "best", fps = "best", allowAV1 = false, bestHeight = null }) {
  let cleanUrl = String(url || "").trim();
  try {
    const u = new URL(cleanUrl);
    u.hash = "";
    cleanUrl = u.toString();
  } catch {}
  const effectiveQuality = mode === "audio" || mode === "carousel"
    ? mode
    : `${quality || "best"}:${fps || "best"}:${allowAV1 ? "av1" : "noav1"}:${bestHeight || ""}`;
  return `${cleanUrl}::${mode}::${effectiveQuality}`;
}

export function hasActiveSubmissionKey(tasks = [], submissionKey) {
  if (!submissionKey) return false;
  return tasks.some(
    (t) => t.submissionKey === submissionKey && (t.status === "Queued" || t.status === "Downloading")
  );
}

export function classifyActivityTone(message = "", explicitTone = null) {
  const lower = String(message || "").toLowerCase();
  if (explicitTone === "error" || /\b(failed|error|forbidden|rejected|unavailable|401|403|404)\b/.test(lower)) {
    return "error";
  }
  if (explicitTone === "warning" || /\b(retry|retrying|canceled|cancelled|rate[- ]?limit|expired|missing|warn)\b/.test(lower)) {
    return "warning";
  }
  if (explicitTone === "success" || /\b(completed|success|successful|cleaned up|finished|saved)\b/.test(lower)) {
    return "success";
  }
  if (/\b(download started|queued|media extraction started)\b/.test(lower)) {
    return "command";
  }
  if (/\b(extracting|streaming|processing|downloading|analyzing|merging|detected)\b/.test(lower)) {
    return "info";
  }
  return "default";
}

export function splitActivityMessageMeta(message = "") {
  const text = String(message || "");
  const m = text.match(/^(.*?)(\s+\([^)]+\))$/);
  if (m && m[1]) {
    return { main: m[1], meta: m[2] };
  }
  return { main: text, meta: "" };
}

export function formatSizeEstimate(bytes, isApprox = false) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "Estimate unavailable";
  const mb = n / (1024 * 1024);
  const formatted = mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(2)} MB`;
  return isApprox ? `~${formatted}` : formatted;
}

export function formatResolutionLabel(height) {
  const h = Number(height);
  if (!Number.isFinite(h) || h <= 0) return "—";
  if (h === 4320) return "8K (4320p)";
  if (h === 2880) return "5K (2880p)";
  if (h === 2160) return "4K (2160p)";
  if (h === 1440) return "2K (1440p)";
  return `${h}p`;
}

export function formatFpsLabel(fps) {
  const n = Number(fps);
  if (!Number.isFinite(n) || n <= 0) return "Not reported";
  return `${n} FPS`;
}

export function getAvailableFpsForSelection(sourceInfo, { quality = "best", allowAV1 = false } = {}) {
  if (!sourceInfo || sourceInfo.platform !== "youtube") return [];
  const selectedVal = String(quality || "best");
  const isH264 = selectedVal.startsWith("h264-");
  const bestAV1 = sourceInfo.maxHeightAV1 ?? sourceInfo.maxHeight ?? (sourceInfo.availableHeights?.length ? Math.max(...sourceInfo.availableHeights) : null);
  const bestNoAV1 = sourceInfo.maxHeightNoAV1 ?? (sourceInfo.availableHeightsNoAV1?.length ? Math.max(...sourceInfo.availableHeightsNoAV1) : null);
  const maxAny = bestAV1 ?? bestNoAV1;

  const height = isH264
    ? parseInt(selectedVal.replace("h264-", ""), 10) || null
    : (selectedVal === "best" || !selectedVal)
      ? maxAny
      : parseInt(selectedVal, 10) || null;

  if (!height) return [];
  const variantsByHeight = sourceInfo.formatCatalog?.variantsByHeight;
  const variants = isH264
    ? (variantsByHeight?.h264?.[height] || [])
    : [
        ...(variantsByHeight?.noAv1?.[height] || []),
        ...(variantsByHeight?.av1?.[height] || []),
      ];
  const seen = [];
  for (const v of variants) {
    if (typeof v.fps === "number" && Number.isFinite(v.fps) && v.fps > 0 && !seen.some((x) => Math.abs(x - v.fps) < 0.001)) {
      seen.push(v.fps);
    }
  }
  return seen.sort((a, b) => b - a);
}

export function resolveSelectedFormatMeta(sourceInfo, { mode = "video", quality = "best", fps = "best", allowAV1 = false } = {}) {
  if (!sourceInfo) {
    return {
      available: false,
      av1Required: false,
      effectiveAllowAV1: Boolean(allowAV1),
      resolution: "—",
      fpsLabel: "—",
      fps: null,
      codec: "Auto",
      estimatedSize: "Estimate unavailable",
      formatId: null,
      audioFormatId: null,
      audioCodec: null,
      protocol: null,
      height: null,
      ext: null,
      bytes: null,
      isApprox: true,
    };
  }

  if (mode === "audio") {
    const audioEntry = sourceInfo.formatCatalog?.audio;
    const bytes = audioEntry?.bytes || null;
    return {
      available: true,
      av1Required: false,
      effectiveAllowAV1: false,
      resolution: "Audio only",
      fpsLabel: "—",
      fps: null,
      codec: "MP3",
      estimatedSize: bytes ? formatSizeEstimate(bytes, audioEntry?.isApprox !== false) : "Estimate unavailable",
      formatId: audioEntry?.formatId || null,
      audioFormatId: audioEntry?.formatId || null,
      audioCodec: "MP3",
      protocol: null,
      height: null,
      ext: "mp3",
      bytes,
      isApprox: audioEntry ? audioEntry.isApprox !== false : true,
    };
  }

  if (sourceInfo.platform === "youtube") {
    const selectedVal = String(quality || "best");
    const isH264 = selectedVal.startsWith("h264-");
    const bestNoAV1 = sourceInfo.maxHeightNoAV1 ?? (sourceInfo.availableHeightsNoAV1?.length ? Math.max(...sourceInfo.availableHeightsNoAV1) : null);
    const bestAV1 = sourceInfo.maxHeightAV1 ?? sourceInfo.maxHeight ?? (sourceInfo.availableHeights?.length ? Math.max(...sourceInfo.availableHeights) : null);
    const maxAnyHeight = (bestAV1 && bestNoAV1) ? Math.max(bestAV1, bestNoAV1) : (bestAV1 ?? bestNoAV1);

    let height = null;
    if (isH264) {
      height = parseInt(selectedVal.replace("h264-", ""), 10) || null;
    } else if (selectedVal === "best" || !selectedVal) {
      height = maxAnyHeight;
    } else {
      height = parseInt(selectedVal, 10) || null;
    }

    const variantsByHeight = sourceInfo.formatCatalog?.variantsByHeight;
    const hasVariantsCatalog = Boolean(variantsByHeight);
    const reqFps = fps && fps !== "best" ? Number(fps) : null;

    let entry = null;
    let av1Required = false;
    let effectiveAllowAV1 = isH264 ? false : Boolean(allowAV1);

    if (isH264) {
      const h264List = height ? (variantsByHeight?.h264?.[height] || []) : [];
      if (h264List.length > 0) {
        entry = reqFps && Number.isFinite(reqFps)
          ? (h264List.find((v) => typeof v.fps === "number" && Math.abs(v.fps - reqFps) < 0.001) || null)
          : h264List[0];
      } else if (height && !hasVariantsCatalog) {
        entry = sourceInfo.formatCatalog?.h264?.[height] || null;
      }
    } else if (height) {
      const noAv1List = variantsByHeight?.noAv1?.[height] || [];
      const av1List = variantsByHeight?.av1?.[height] || [];

      if (hasVariantsCatalog) {
        if (reqFps && Number.isFinite(reqFps)) {
          const noAv1Match = noAv1List.find((v) => typeof v.fps === "number" && Math.abs(v.fps - reqFps) < 0.001) || null;
          const av1Match = av1List.find((v) => typeof v.fps === "number" && Math.abs(v.fps - reqFps) < 0.001) || null;
          if (!noAv1Match && av1Match) {
            av1Required = true;
            effectiveAllowAV1 = true;
            entry = av1Match;
          } else if (effectiveAllowAV1 && av1Match) {
            entry = av1Match;
          } else {
            entry = noAv1Match;
          }
        } else {
          const bestNoAv1Fps = noAv1List[0]?.fps || 0;
          const bestAv1Fps = av1List[0]?.fps || 0;
          if (noAv1List.length === 0 && av1List.length > 0) {
            av1Required = true;
            effectiveAllowAV1 = true;
            entry = av1List[0];
          } else if (bestAv1Fps > bestNoAv1Fps && av1List.length > 0) {
            av1Required = true;
            effectiveAllowAV1 = true;
            entry = av1List[0];
          } else if (effectiveAllowAV1 && av1List.length > 0) {
            entry = av1List[0];
          } else {
            entry = noAv1List[0] || null;
          }
        }
      } else {
        const noAv1Entry = sourceInfo.formatCatalog?.noAv1?.[height] || null;
        const av1Entry = sourceInfo.formatCatalog?.av1?.[height] || null;
        if (!noAv1Entry && av1Entry) {
          av1Required = true;
          effectiveAllowAV1 = true;
          entry = av1Entry;
        } else {
          entry = (effectiveAllowAV1 && av1Entry) ? av1Entry : noAv1Entry;
        }
      }
    }

    if (hasVariantsCatalog && !entry) {
      return {
        available: false,
        av1Required: false,
        effectiveAllowAV1,
        resolution: formatResolutionLabel(height),
        fpsLabel: "Not reported",
        fps: null,
        codec: "Unavailable",
        estimatedSize: "Estimate unavailable",
        formatId: null,
        audioFormatId: null,
        audioCodec: null,
        protocol: null,
        height,
        ext: null,
        bytes: null,
        isApprox: true,
      };
    }

    const codec = entry?.vcodec || (
      isH264
        ? "H.264"
        : (selectedVal === "best" || !selectedVal)
          ? (effectiveAllowAV1 ? (sourceInfo.bestCodecAV1 || sourceInfo.bestCodec || "Unknown") : (sourceInfo.bestCodec || sourceInfo.codec || "Unknown"))
          : (effectiveAllowAV1 ? (sourceInfo.bestCodecAV1 || "AV1") : (sourceInfo.codecByHeight?.[height] || sourceInfo.codec || "Unknown"))
    );

    const fallbackBytes = height && !hasVariantsCatalog ? sourceInfo.sizeByHeight?.[height] : null;
    const bytes = entry?.bytes ?? fallbackBytes ?? null;
    const isApprox = entry ? Boolean(entry.isApprox) : Boolean(fallbackBytes);
    const resolvedFps = entry?.fps ?? (reqFps && Number.isFinite(reqFps) ? reqFps : null);

    return {
      available: true,
      av1Required,
      effectiveAllowAV1,
      resolution: formatResolutionLabel(height),
      fpsLabel: formatFpsLabel(resolvedFps),
      fps: resolvedFps,
      codec: codec || "Unknown",
      estimatedSize: bytes ? formatSizeEstimate(bytes, isApprox) : "Estimate unavailable",
      formatId: entry?.formatId || null,
      audioFormatId: entry?.audioFormatId || (entry?.hasEmbeddedAudio ? null : (sourceInfo.formatCatalog?.audio?.formatId || null)),
      audioCodec: entry?.audioCodec || null,
      protocol: entry?.protocol || null,
      height,
      ext: entry?.ext || "mp4",
      bytes,
      isApprox,
    };
  }

  if (sourceInfo.type === "carousel") {
    return {
      resolution: "Auto (All media)",
      fpsLabel: "—",
      fps: null,
      codec: "gallery-dl",
      estimatedSize: "Auto",
      formatId: null,
      height: null,
      ext: "zip",
      bytes: null,
      isApprox: true,
    };
  }

  if (sourceInfo.platform === "terabox") {
    return {
      resolution: "Auto (Server provides)",
      fpsLabel: "—",
      fps: null,
      codec: sourceInfo.codec || "Auto",
      estimatedSize: sourceInfo.size || "Estimate unavailable",
      formatId: null,
      height: null,
      ext: null,
      bytes: null,
      isApprox: true,
    };
  }

  return {
    resolution: "Auto (Highest)",
    fpsLabel: "—",
    fps: null,
    codec: sourceInfo.codec || "Auto",
    estimatedSize: sourceInfo.size || "Estimate unavailable",
    formatId: null,
    height: null,
    ext: null,
    bytes: null,
    isApprox: true,
  };
}
