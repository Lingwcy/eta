import { BrowserError } from "./protocol.ts";

export type BrowserModifier = "alt" | "control" | "meta" | "shift";

export interface NormalizedKeySpec {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
  modifier?: BrowserModifier;
}

const MODIFIER_BITS: Record<BrowserModifier, number> = {
  alt: 1,
  control: 2,
  meta: 4,
  shift: 8,
};

const MODIFIER_ALIASES = new Map<string, NormalizedKeySpec>([
  ["alt", { key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18, modifier: "alt" }],
  ["option", { key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18, modifier: "alt" }],
  ["opt", { key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18, modifier: "alt" }],
  [
    "control",
    { key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifier: "control" },
  ],
  ["ctrl", { key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, modifier: "control" }],
  ["meta", { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91, modifier: "meta" }],
  ["cmd", { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91, modifier: "meta" }],
  ["command", { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91, modifier: "meta" }],
  ["super", { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91, modifier: "meta" }],
  ["shift", { key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16, modifier: "shift" }],
]);

const SPECIAL_KEYS = new Map<string, NormalizedKeySpec>([
  ["enter", { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }],
  ["return", { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }],
  ["tab", { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 }],
  ["escape", { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }],
  ["esc", { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }],
  ["backspace", { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 }],
  ["delete", { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 }],
  ["del", { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 }],
  ["space", { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " }],
  ["spacebar", { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " }],
  [" ", { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " }],
  ["arrowup", { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 }],
  ["up", { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 }],
  ["arrowdown", { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 }],
  ["down", { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 }],
  ["arrowleft", { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 }],
  ["left", { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 }],
  ["arrowright", { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }],
  ["right", { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 }],
  ["plus", { key: "+", code: "Equal", windowsVirtualKeyCode: 187, text: "+" }],
  ["home", { key: "Home", code: "Home", windowsVirtualKeyCode: 36 }],
  ["end", { key: "End", code: "End", windowsVirtualKeyCode: 35 }],
  ["pageup", { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 }],
  ["pgup", { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 }],
  ["pagedown", { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 }],
  ["pgdn", { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 }],
  ["insert", { key: "Insert", code: "Insert", windowsVirtualKeyCode: 45 }],
  ["capslock", { key: "CapsLock", code: "CapsLock", windowsVirtualKeyCode: 20 }],
]);

for (let n = 1; n <= 12; n++) {
  SPECIAL_KEYS.set(`f${n}`, {
    key: `F${n}`,
    code: `F${n}`,
    windowsVirtualKeyCode: 111 + n,
  });
}

const SYMBOL_CODES = new Map<string, { code: string; vk: number }>([
  ["-", { code: "Minus", vk: 189 }],
  ["_", { code: "Minus", vk: 189 }],
  ["=", { code: "Equal", vk: 187 }],
  ["+", { code: "Equal", vk: 187 }],
  ["[", { code: "BracketLeft", vk: 219 }],
  ["{", { code: "BracketLeft", vk: 219 }],
  ["]", { code: "BracketRight", vk: 221 }],
  ["}", { code: "BracketRight", vk: 221 }],
  ["\\", { code: "Backslash", vk: 220 }],
  ["|", { code: "Backslash", vk: 220 }],
  [";", { code: "Semicolon", vk: 186 }],
  [":", { code: "Semicolon", vk: 186 }],
  ["'", { code: "Quote", vk: 222 }],
  ['"', { code: "Quote", vk: 222 }],
  [",", { code: "Comma", vk: 188 }],
  ["<", { code: "Comma", vk: 188 }],
  [".", { code: "Period", vk: 190 }],
  [">", { code: "Period", vk: 190 }],
  ["/", { code: "Slash", vk: 191 }],
  ["?", { code: "Slash", vk: 191 }],
  ["`", { code: "Backquote", vk: 192 }],
  ["~", { code: "Backquote", vk: 192 }],
]);

export function normalizeModifier(raw: string): BrowserModifier {
  const spec = MODIFIER_ALIASES.get(raw.trim().toLowerCase());
  if (!spec?.modifier) {
    throw new BrowserError("invalid_input", `不支持的修饰键：${raw}`);
  }
  return spec.modifier;
}

export function modifiersBitmask(modifiers?: readonly BrowserModifier[]): number {
  if (!modifiers?.length) return 0;
  let mask = 0;
  for (const mod of modifiers) mask |= MODIFIER_BITS[mod];
  return mask;
}

export function normalizeKeyToken(raw: string): NormalizedKeySpec {
  if (raw === " ") return SPECIAL_KEYS.get(" ")!;
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new BrowserError("invalid_input", "按键名不能为空");
  }
  const lower = trimmed.toLowerCase();
  const modifier = MODIFIER_ALIASES.get(lower);
  if (modifier) return modifier;
  const special = SPECIAL_KEYS.get(lower);
  if (special) return special;

  if (trimmed.length === 1) {
    const ch = trimmed;
    const upper = ch.toUpperCase();
    if (/^[A-Z]$/.test(upper)) {
      return {
        key: ch,
        code: `Key${upper}`,
        windowsVirtualKeyCode: upper.charCodeAt(0),
        text: ch,
      };
    }
    if (/^[0-9]$/.test(ch)) {
      return {
        key: ch,
        code: `Digit${ch}`,
        windowsVirtualKeyCode: ch.charCodeAt(0),
        text: ch,
      };
    }
    const symbol = SYMBOL_CODES.get(ch);
    if (symbol) {
      return {
        key: ch,
        code: symbol.code,
        windowsVirtualKeyCode: symbol.vk,
        text: ch,
      };
    }
  }
  throw new BrowserError(
    "invalid_input",
    `不支持的按键：${raw}。支持常见按键（Enter、Escape、Tab、Backspace、ArrowUp、F1-F12）、单字符键以及修饰键（Meta/Cmd、Control/Ctrl、Alt/Option、Shift）。`,
  );
}

/**
 * Validate and normalize an entire key chord before any keyDown is sent.
 * Accepts both array tokens (`["Meta", "a"]`) and `+`-joined shorthand (`["Cmd+A"]`),
 * placing modifiers stably before action keys so caller ordering never drops modifiers.
 */
export function normalizeKeyChord(keys: readonly string[]): {
  modifiers: NormalizedKeySpec[];
  actionKeys: NormalizedKeySpec[];
  modifierMask: number;
} {
  if (!keys.length) {
    throw new BrowserError("invalid_input", "press 至少需要一个按键");
  }
  const tokens: string[] = [];
  for (const item of keys) {
    if (typeof item !== "string") {
      throw new BrowserError("invalid_input", "按键名必须是字符串");
    }
    if (item.length > 1 && item.includes("+")) {
      const parts = item.split("+");
      if (parts.some((part) => !part.trim())) {
        throw new BrowserError("invalid_input", `无效组合键：${item}`);
      }
      tokens.push(...parts);
    } else {
      tokens.push(item);
    }
  }
  if (tokens.length > 8) {
    throw new BrowserError("invalid_input", "组合键数量过多（最多 8 个）");
  }

  const modifiers: NormalizedKeySpec[] = [];
  const seenModifiers = new Set<BrowserModifier>();
  const actionKeys: NormalizedKeySpec[] = [];
  for (const token of tokens) {
    const spec = normalizeKeyToken(token);
    if (spec.modifier) {
      if (!seenModifiers.has(spec.modifier)) {
        seenModifiers.add(spec.modifier);
        modifiers.push(spec);
      }
    } else {
      actionKeys.push(spec);
    }
  }
  const modifierMask = modifiersBitmask(modifiers.map((item) => item.modifier!));
  // The clipboard is the user's: copying would replace it and pasting would hand it to the page.
  if (
    (seenModifiers.has("meta") || seenModifiers.has("control")) &&
    actionKeys.some((item) => ["KeyC", "KeyV", "KeyX"].includes(item.code))
  )
    throw new BrowserError(
      "unsupported_action",
      "不能使用复制、剪切或粘贴快捷键，剪贴板属于用户；请用 fill 或 type 输入文本",
    );
  // With Shift held, a letter types its capital. Other modifiers turn keys into shortcuts.
  const shortcut = modifiers.some((item) => item.modifier !== "shift");
  return {
    modifiers,
    actionKeys: actionKeys.map(({ text, ...spec }) => {
      const shifted = seenModifiers.has("shift") && text && /^[a-z]$/.test(text);
      return {
        ...spec,
        // "Cmd+A" names the key, not a capital; pages compare the shortcut's key with "a".
        ...(shortcut && !seenModifiers.has("shift") && /^[A-Z]$/.test(spec.key)
          ? { key: spec.key.toLowerCase() }
          : {}),
        ...(shifted ? { key: text.toUpperCase() } : {}),
        ...(text && !shortcut ? { text: shifted ? text.toUpperCase() : text } : {}),
      };
    }),
    modifierMask,
  };
}

/**
 * Blink on macOS leaves editing shortcuts to the system text input, which synthetic key events
 * never reach. These are the commands Chrome expects the sender to name.
 */
export function macEditingCommand(key: string, modifierMask: number): string | undefined {
  const { meta, shift } = MODIFIER_BITS;
  const letter = key.toLowerCase();
  if (modifierMask === (meta | shift) && letter === "z") return "redo";
  if (modifierMask !== meta) return undefined;
  return letter === "a" ? "selectAll" : letter === "z" ? "undo" : undefined;
}
