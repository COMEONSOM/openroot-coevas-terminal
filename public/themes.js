// ============================================================
// Coevas Terminal — Curated Multi-Theme Registry
// Derived from Openroot Systems / Project Mehek Design System
// ============================================================

export const THEME_STORAGE_KEY = "coevas-theme-id";
export const DEFAULT_THEME_ID = "openroot-dark";

function darkTheme(id, name, description, c) {
  return {
    id,
    name,
    category: "dark",
    description,
    tokens: {
      "--color-app-background": c.bg,
      "--color-sidebar-background": c.sidebar || c.bg,
      "--color-panel-background": c.panel,
      "--color-surface": c.surface,
      "--color-surface-secondary": c.surface2,
      "--color-surface-hover": c.hover,
      "--color-input-background": c.input || c.bg,
      "--color-text-primary": c.text,
      "--color-text-secondary": c.text2,
      "--color-text-muted": c.muted,
      "--color-text-inverse": "#101319",
      "--color-border": c.border,
      "--color-border-subtle": c.borderSubtle,
      "--color-divider": c.borderSubtle,
      "--color-accent": c.accent,
      "--color-accent-hover": c.accentHover,
      "--color-accent-muted": c.accentMuted,
      "--color-accent-foreground": "#FFFFFF",
      "--color-success": c.success || "#35D3A1",
      "--color-warning": c.warning || "#FFC72C",
      "--color-danger": c.danger || "#FF6B4A",
      "--color-info": c.info || "#7A63F5",
      "--color-system-message-bg": "#22181B",
      "--color-code-bg": c.bg,
      "--color-scrollbar-thumb": c.border,
      "--color-grid-line": "rgba(255, 255, 255, 0.03)",
    },
  };
}

function lightTheme(id, name, description, c) {
  return {
    id,
    name,
    category: "light",
    description,
    tokens: {
      "--color-app-background": c.bg,
      "--color-sidebar-background": c.sidebar || c.bg,
      "--color-panel-background": c.panel,
      "--color-surface": c.surface,
      "--color-surface-secondary": c.surface2,
      "--color-surface-hover": c.hover,
      "--color-input-background": c.input || c.surface,
      "--color-text-primary": c.text,
      "--color-text-secondary": c.text2,
      "--color-text-muted": c.muted,
      "--color-text-inverse": "#FFFFFF",
      "--color-border": c.border,
      "--color-border-subtle": c.borderSubtle,
      "--color-divider": c.borderSubtle,
      "--color-accent": c.accent,
      "--color-accent-hover": c.accentHover,
      "--color-accent-muted": c.accentMuted,
      "--color-accent-foreground": "#FFFFFF",
      "--color-success": c.success || "#0E8A62",
      "--color-warning": c.warning || "#B4690E",
      "--color-danger": c.danger || "#D03A24",
      "--color-info": c.info || "#5B44D6",
      "--color-system-message-bg": "#FDF0EE",
      "--color-code-bg": c.surface2,
      "--color-scrollbar-thumb": c.border,
      "--color-grid-line": "rgba(16, 19, 25, 0.04)",
    },
  };
}

export const THEME_REGISTRY = [
  // ── DARK THEMES ─────────────────────────────────────────
  darkTheme("openroot-dark", "Openroot Dark", "Default Openroot ink console with Blue and Mint.", {
    bg: "#101319", panel: "#151A23", surface: "#151A23", surface2: "#1C222E", hover: "#252D3D",
    text: "#FFFFFF", text2: "#D8E0EB", muted: "#9AA7B8",
    border: "rgba(255, 255, 255, 0.24)", borderSubtle: "rgba(255, 255, 255, 0.12)",
    accent: "#4169E1", accentHover: "#3457C5", accentMuted: "rgba(65, 105, 225, 0.16)",
  }),
  darkTheme("midnight-blue", "Midnight Blue", "Deep navy backdrop with slate-blue surfaces.", {
    bg: "#0A101F", sidebar: "#0B1324", panel: "#111C33", surface: "#111C33", surface2: "#172542", hover: "#1F3259",
    text: "#F2F6FF", text2: "#C7D6F0", muted: "#8BA2C9",
    border: "rgba(148, 180, 255, 0.25)", borderSubtle: "rgba(148, 180, 255, 0.13)",
    accent: "#3B82F6", accentHover: "#2563EB", accentMuted: "rgba(59, 130, 246, 0.18)",
  }),
  darkTheme("graphite", "Graphite", "Neutral charcoal and slate-grey surfaces.", {
    bg: "#16171A", sidebar: "#191B1F", panel: "#202227", surface: "#202227", surface2: "#292C33", hover: "#343842",
    text: "#F4F5F7", text2: "#D0D4DC", muted: "#969CA8",
    border: "rgba(255, 255, 255, 0.20)", borderSubtle: "rgba(255, 255, 255, 0.10)",
    accent: "#5C7CFA", accentHover: "#4C6EF5", accentMuted: "rgba(92, 124, 250, 0.16)",
  }),
  darkTheme("oled-black", "OLED Black", "True black background with crisp elevated borders.", {
    bg: "#000000", sidebar: "#050507", panel: "#0D0E12", surface: "#0D0E12", surface2: "#16181F", hover: "#20232D",
    text: "#FFFFFF", text2: "#D6DCE6", muted: "#8E97A6",
    border: "rgba(255, 255, 255, 0.24)", borderSubtle: "rgba(255, 255, 255, 0.12)",
    accent: "#4169E1", accentHover: "#3457C5", accentMuted: "rgba(65, 105, 225, 0.18)",
  }),
  darkTheme("nord-frost", "Nord Frost", "Cool Nordic blue-grey palette with icy cyan accents.", {
    bg: "#242933", sidebar: "#282E3A", panel: "#2E3440", surface: "#2E3440", surface2: "#3B4252", hover: "#434C5E",
    text: "#ECEFF4", text2: "#D8DEE9", muted: "#A3B1C6",
    border: "rgba(216, 222, 233, 0.22)", borderSubtle: "rgba(216, 222, 233, 0.11)",
    accent: "#5E81AC", accentHover: "#4C6F99", accentMuted: "rgba(94, 129, 172, 0.22)",
    success: "#8FBCBB", info: "#88C0D0",
  }),
  darkTheme("dracula", "Dracula", "Charcoal-purple base with violet and cyan accents.", {
    bg: "#1E1F29", sidebar: "#21222C", panel: "#282A36", surface: "#282A36", surface2: "#343746", hover: "#414558",
    text: "#F8F8F2", text2: "#DFDFE8", muted: "#9EA8C7",
    border: "rgba(189, 147, 249, 0.28)", borderSubtle: "rgba(248, 248, 242, 0.12)",
    accent: "#7C5CFF", accentHover: "#6947EB", accentMuted: "rgba(124, 92, 255, 0.20)",
    success: "#50FA7B", warning: "#F1FA8C", danger: "#FF5555", info: "#BD93F9",
  }),
  darkTheme("forest-night", "Forest Night", "Deep green-black backdrop with emerald surfaces.", {
    bg: "#0B1410", sidebar: "#0D1813", panel: "#12211A", surface: "#12211A", surface2: "#182D23", hover: "#203B2E",
    text: "#F2FAF6", text2: "#CDE6D9", muted: "#8EB5A1",
    border: "rgba(53, 211, 161, 0.24)", borderSubtle: "rgba(53, 211, 161, 0.12)",
    accent: "#1D9E75", accentHover: "#168260", accentMuted: "rgba(29, 158, 117, 0.20)",
  }),
  darkTheme("deep-violet", "Deep Violet", "Dark violet-tinted surfaces with lavender accents.", {
    bg: "#13101F", sidebar: "#161226", panel: "#1D1833", surface: "#1D1833", surface2: "#262042", hover: "#322A57",
    text: "#F7F5FF", text2: "#D8D0F5", muted: "#A499CE",
    border: "rgba(167, 139, 250, 0.26)", borderSubtle: "rgba(167, 139, 250, 0.13)",
    accent: "#7A63F5", accentHover: "#644CE0", accentMuted: "rgba(122, 99, 245, 0.20)",
  }),

  // ── LIGHT THEMES ────────────────────────────────────────
  lightTheme("openroot-light", "Openroot Light", "Crisp white surfaces with Openroot Blue.", {
    bg: "#F4F6FA", sidebar: "#EAEEF6", panel: "#FFFFFF", surface: "#FFFFFF", surface2: "#E9EEF7", hover: "#DCE4F2",
    text: "#101319", text2: "#283244", muted: "#526077",
    border: "#CBD5E1", borderSubtle: "#E2E8F0",
    accent: "#3158D0", accentHover: "#2647B0", accentMuted: "rgba(49, 88, 208, 0.12)",
  }),
  lightTheme("paper-white", "Paper White", "Pure white surfaces with high-contrast neutral ink.", {
    bg: "#FFFFFF", sidebar: "#F7F7F8", panel: "#FAFAFB", surface: "#FFFFFF", surface2: "#F1F3F5", hover: "#E6E9ED",
    text: "#111827", text2: "#374151", muted: "#5A6577",
    border: "#D1D5DB", borderSubtle: "#E5E7EB",
    accent: "#2563EB", accentHover: "#1D4ED8", accentMuted: "rgba(37, 99, 235, 0.10)",
  }),
  lightTheme("soft-ivory", "Soft Ivory", "Warm ivory canvas with soft beige secondary panels.", {
    bg: "#FBF8F1", sidebar: "#F3EDE0", panel: "#FFFDF8", surface: "#FFFDF8", surface2: "#EFE7D6", hover: "#E5DBC5",
    text: "#1F1B16", text2: "#3D352B", muted: "#6B5F50",
    border: "#D8CEBC", borderSubtle: "#EAE2D3",
    accent: "#2E5AAC", accentHover: "#23478A", accentMuted: "rgba(46, 90, 172, 0.12)",
  }),
  lightTheme("arctic-light", "Arctic Light", "Cool pale blue-grey surfaces with glacier blue.", {
    bg: "#EEF4FA", sidebar: "#E4EDF6", panel: "#F8FBFF", surface: "#F8FBFF", surface2: "#E1ECF7", hover: "#D3E2F2",
    text: "#0F1E2E", text2: "#263B52", muted: "#4C647D",
    border: "#C2D4E8", borderSubtle: "#DCE7F3",
    accent: "#0284C7", accentHover: "#0369A1", accentMuted: "rgba(2, 132, 199, 0.12)",
  }),
  lightTheme("solarized-light", "Solarized Light", "Warm pale cream with dark teal ink typography.", {
    bg: "#FDF6E3", sidebar: "#F5EEDB", panel: "#EEE8D5", surface: "#FDF6E3", surface2: "#E6DFCB", hover: "#DDD5BE",
    text: "#073642", text2: "#1D4D58", muted: "#586E75",
    border: "#CEC6B0", borderSubtle: "#E4DEC9",
    accent: "#268BD2", accentHover: "#1B6CA6", accentMuted: "rgba(38, 139, 210, 0.14)",
  }),
  lightTheme("mint-canvas", "Mint Canvas", "Light sage-mint surfaces with forest green accents.", {
    bg: "#F1FAF6", sidebar: "#E5F4ED", panel: "#FAFFFD", surface: "#FAFFFD", surface2: "#DFF1E8", hover: "#CFE8DC",
    text: "#0E241C", text2: "#204034", muted: "#486B5D",
    border: "#BBD9CB", borderSubtle: "#D7ECE2",
    accent: "#0F8A62", accentHover: "#0B6E4E", accentMuted: "rgba(15, 138, 98, 0.12)",
  }),
];

export function getThemeById(id) {
  return THEME_REGISTRY.find((t) => t.id === id) || THEME_REGISTRY[0];
}

export function applyThemeById(id, root = document.documentElement, storage = window.localStorage) {
  const theme = getThemeById(id);
  root.setAttribute("data-theme", theme.category);
  root.setAttribute("data-theme-id", theme.id);
  root.style.colorScheme = theme.category;
  for (const [key, val] of Object.entries(theme.tokens)) {
    root.style.setProperty(key, val);
  }
  try {
    storage?.setItem(THEME_STORAGE_KEY, theme.id);
  } catch {}
  return theme;
}

export function loadSavedThemeId(storage = window.localStorage) {
  try {
    const saved = storage?.getItem(THEME_STORAGE_KEY);
    if (saved && THEME_REGISTRY.some((t) => t.id === saved)) return saved;
  } catch {}
  return DEFAULT_THEME_ID;
}
