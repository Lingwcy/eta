import type { ITheme } from "@xterm/xterm";
import type { ResolvedTheme } from "../../../../src/appearance.ts";

export const TERMINAL_FONT_FAMILY =
  '"JetBrains Mono", "SF Mono", "Cascadia Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

/** Tuned to Eta's exact light/dark surface tokens with high-contrast ANSI 16 palettes. */
export const terminalThemes: Record<ResolvedTheme, ITheme> = {
  light: {
    background: "#ffffff",
    foreground: "#1f2125",
    cursor: "#17181b",
    cursorAccent: "#ffffff",
    selectionBackground: "#d8e8fd",
    selectionForeground: "#17181b",
    selectionInactiveBackground: "#e6e8ec",
    scrollbarSliderBackground: "#1f21251f",
    scrollbarSliderHoverBackground: "#1f21253d",
    scrollbarSliderActiveBackground: "#1f21255c",
    overviewRulerBorder: "#e2e3e6",
    black: "#1f2125",
    red: "#c82d38",
    green: "#16794b",
    yellow: "#946200",
    blue: "#0866e6",
    magenta: "#8250df",
    cyan: "#0e7490",
    white: "#565a63",
    brightBlack: "#6a6e78",
    brightRed: "#dc2626",
    brightGreen: "#15803d",
    brightYellow: "#b45309",
    brightBlue: "#2563eb",
    brightMagenta: "#9333ea",
    brightCyan: "#0891b2",
    brightWhite: "#17181b",
  },
  dark: {
    background: "#1b1c1f",
    foreground: "#e6e8ec",
    cursor: "#f2f3f5",
    cursorAccent: "#1b1c1f",
    selectionBackground: "#2b4469",
    selectionForeground: "#eceef1",
    selectionInactiveBackground: "#2b446980",
    scrollbarSliderBackground: "#e6e8ec21",
    scrollbarSliderHoverBackground: "#e6e8ec40",
    scrollbarSliderActiveBackground: "#e6e8ec5e",
    overviewRulerBorder: "#292b31",
    black: "#26282c",
    red: "#f87171",
    green: "#6ee7b7",
    yellow: "#fbbf24",
    blue: "#7bb2ff",
    magenta: "#c4b5fd",
    cyan: "#67e8f9",
    white: "#d1d5db",
    brightBlack: "#8b909b",
    brightRed: "#fca5a5",
    brightGreen: "#a7f3d0",
    brightYellow: "#fde68a",
    brightBlue: "#93c5fd",
    brightMagenta: "#ddd6fe",
    brightCyan: "#a5f3fc",
    brightWhite: "#f2f3f5",
  },
};

export const terminalSearchDecorations: Record<
  ResolvedTheme,
  {
    matchBackground: string;
    matchBorder: string;
    matchOverviewRuler: string;
    activeMatchBackground: string;
    activeMatchBorder: string;
    activeMatchColorOverviewRuler: string;
  }
> = {
  light: {
    matchBackground: "#fde68a",
    matchBorder: "#d97706",
    matchOverviewRuler: "#d97706",
    activeMatchBackground: "#fb923c",
    activeMatchBorder: "#c2410c",
    activeMatchColorOverviewRuler: "#c2410c",
  },
  dark: {
    matchBackground: "#5b4822",
    matchBorder: "#b45309",
    matchOverviewRuler: "#fbbf24",
    activeMatchBackground: "#9a541a",
    activeMatchBorder: "#fb923c",
    activeMatchColorOverviewRuler: "#fb923c",
  },
};
