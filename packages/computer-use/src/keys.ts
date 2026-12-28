import { ComputerError } from "./protocol.ts";

const modifiers = new Set(["cmd", "control", "shift", "alt", "fn"]);
const supported = new Set([
  ..."abcdefghijklmnopqrstuvwxyz0123456789-=[]\\;',./`".split(""),
  ...Array.from({ length: 20 }, (_, index) => `f${index + 1}`),
  ...modifiers,
  "return",
  "tab",
  "space",
  "backspace",
  "delete",
  "escape",
  "home",
  "end",
  "pageup",
  "pagedown",
  "left",
  "right",
  "up",
  "down",
]);
const aliases: Readonly<Record<string, string>> = {
  command: "cmd",
  meta: "cmd",
  option: "alt",
  ctrl: "control",
  enter: "return",
  esc: "escape",
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  arrowdown: "down",
  page_up: "pageup",
  page_down: "pagedown",
  minus: "-",
  equal: "=",
  equals: "=",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
  semicolon: ";",
  quote: "'",
  backquote: "`",
  grave: "`",
  bracketleft: "[",
  bracketright: "]",
};

/** Modifiers held during a click; the same aliases as key chords. */
export function normalizeComputerModifiers(values: readonly string[]) {
  const accepted = ["cmd", "control", "shift", "alt"] as const;
  return [
    ...new Set(
      values.map((value) => {
        const lower = value.trim().toLowerCase();
        const key = Object.hasOwn(aliases, lower) ? aliases[lower]! : lower;
        const modifier = accepted.find((candidate) => candidate === key);
        if (!modifier)
          throw new ComputerError(
            "invalid_input",
            `Unsupported modifier: ${value}. Use command, control, shift or option.`,
          );
        return modifier;
      }),
    ),
  ];
}

/** Validate the whole chord before any native key is pressed. */
export function normalizeComputerKeys(keys: readonly string[]): string[] {
  if (!keys.length || keys.length > 8)
    throw new ComputerError(
      "invalid_input",
      "key requires 1–8 keys, e.g. ['enter'] or ['command','a']",
    );
  const normalized = keys.flatMap((value) => {
    const lower = value.trim().toLowerCase();
    if (lower === "+" || lower === "plus") return ["shift", "="];
    const key = Object.hasOwn(aliases, lower) ? aliases[lower]! : lower;
    if (!supported.has(key))
      throw new ComputerError(
        "invalid_input",
        `Unsupported key: ${value}. Use enter, escape, tab, arrows, letters, digits, punctuation, or a chord such as ['command','a'].`,
      );
    return key;
  });
  const unique = [...new Set(normalized)];
  const repeated = unique.find(
    (key) => !modifiers.has(key) && normalized.indexOf(key) !== normalized.lastIndexOf(key),
  );
  if (repeated !== undefined)
    throw new ComputerError(
      "invalid_input",
      `keys is one chord, so ${repeated} cannot appear twice. Use repeat to press it several times.`,
    );
  // Native input presses keys in order and releases them in reverse. Never send an
  // action key (especially Return) before the chord's modifiers are held.
  return [
    ...unique.filter((key) => modifiers.has(key)),
    ...unique.filter((key) => !modifiers.has(key)),
  ];
}
