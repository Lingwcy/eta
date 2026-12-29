import { expect, test } from "vite-plus/test";
import { macEditingCommand, normalizeKeyChord } from "../src/keys.ts";

const chord = (...keys: string[]) => {
  const { modifiers, actionKeys, modifierMask } = normalizeKeyChord(keys);
  return {
    modifiers: modifiers.map((item) => item.modifier),
    keys: actionKeys.map(({ key, text }) => [key, text]),
    modifierMask,
  };
};

test("modifiers are held first in any order, and shortcuts carry no text", () => {
  expect(chord("a", "cmd")).toEqual(chord("Cmd+A"));
  expect(chord("a", "cmd")).toMatchObject({ modifiers: ["meta"], keys: [["a", undefined]] });
});

test("shift types a capital", () => expect(chord("shift", "a").keys).toEqual([["A", "A"]]));

test("an unknown key rejects the whole chord", () => expect(() => chord("Meta", "nope")).toThrow());

test.each([["cmd", "c"], ["v", "ctrl"], ["Cmd+X"]])(
  "the user's clipboard is off limits: %j",
  (...keys) => expect(() => chord(...keys)).toThrow(/剪贴板/),
);

test("macOS editing shortcuts are named for Blink", () => {
  const command = (...keys: string[]) => {
    const { actionKeys, modifierMask } = normalizeKeyChord(keys);
    return macEditingCommand(actionKeys[0]!.key, modifierMask);
  };
  expect(command("cmd", "a")).toBe("selectAll");
  expect(command("cmd", "shift", "z")).toBe("redo");
  expect(command("ctrl", "a")).toBeUndefined();
});
