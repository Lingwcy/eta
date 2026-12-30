// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { QuestionRequest, UserAnswer } from "@eta/core/shared/questions";
import { t } from "@/i18n";
import { QuestionNotice } from "./question-notice";

let root: Root;
const sent: [string, readonly UserAnswer[] | null][] = [];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sent.length = 0;
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const render = (requests: QuestionRequest[], busy = false) =>
  act(async () =>
    root.render(
      createElement(QuestionNotice, {
        requests,
        busy,
        onAnswer: (id, answers) => sent.push([id, answers]),
      }),
    ),
  );

const button = (label: string) => {
  const found = [...document.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(label),
  );
  if (!found) throw new Error(`No button ${label}`);
  return found;
};
const click = (label: string) => act(async () => button(label).click());
const type = (text: string) =>
  act(async () => {
    const input = document.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const enter = (isComposing = false) =>
  act(async () => {
    document
      .querySelector("input")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing }));
  });

const options = [
  { id: "0", label: "SQLite", description: "One file" },
  { id: "1", label: "Postgres" },
];

test("one choice and typed text replace each other, and submitting sends the answer", async () => {
  await render([{ id: "r", questions: [{ id: "q", question: "Which?", options, text: true }] }]);
  expect(button(t("chat:questionNotice.submit")).disabled).toBe(true);
  await click("SQLite");
  await click("Postgres");
  expect(button("SQLite").getAttribute("aria-pressed")).toBe("false");
  await type("DuckDB");
  expect(button("Postgres").getAttribute("aria-pressed")).toBe("false");
  await enter(true);
  expect(sent).toEqual([]);
  await enter();
  expect(sent).toEqual([["r", [{ questionId: "q", optionIds: [], text: "DuckDB" }]]]);
  await click("SQLite");
  await click(t("chat:questionNotice.submit"));
  expect(sent[1]).toEqual(["r", [{ questionId: "q", optionIds: ["0"] }]]);
});

test("shows one question at a time, moves on after a choice and keeps earlier answers", async () => {
  await render([
    {
      id: "r",
      agent: "Antigravity",
      questions: [
        { id: "a", question: "Which?", options, optional: true },
        { id: "b", question: "Any?", options, multiple: true },
        { id: "c", question: "How many?", options: [], text: true, number: { integer: true } },
      ],
    },
  ]);
  const text = () => document.body.textContent;
  const next = t("chat:questionNotice.next");
  const primary = () => [...document.querySelectorAll("button")].at(-1)!;
  expect(text()).toContain("Antigravity");
  expect(text()).not.toContain("Any?");
  await click("Postgres");
  expect(text()).toContain("Any?");
  expect(primary().disabled).toBe(true);
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(`[aria-label="${t("chat:questionNotice.previous")}"]`)!
      .click(),
  );
  expect(button("Postgres").getAttribute("aria-pressed")).toBe("true");
  await click(next);
  await click("SQLite");
  await click("Postgres");
  expect(text()).toContain("Any?");
  await click(next);
  await type("many");
  expect(primary().disabled).toBe(true);
  await type("2");
  await click(t("chat:questionNotice.submit"));
  expect(sent[0]![1]).toEqual([
    { questionId: "a", optionIds: ["1"] },
    { questionId: "b", optionIds: ["0", "1"] },
    { questionId: "c", optionIds: [], text: "2" },
  ]);
  await click(t("chat:questionNotice.skipAll"));
  expect(sent[1]).toEqual(["r", null]);
});

test("optional questions left empty cannot be submitted by accident", async () => {
  await render([
    { id: "r", questions: [{ id: "q", question: "Which?", options, optional: true }] },
  ]);
  expect(button(t("chat:questionNotice.submit")).disabled).toBe(true);
  await click("SQLite");
  expect(button(t("chat:questionNotice.submit")).disabled).toBe(false);
});

test("a new request starts empty and nothing can be sent while busy", async () => {
  const questions = [{ id: "q", question: "Which?", options, text: true }];
  await render([{ id: "one", questions }]);
  await type("draft");
  await render([{ id: "one", questions }], true);
  await enter();
  expect(sent).toEqual([]);
  expect(document.querySelector("input")!.value).toBe("draft");
  await render([{ id: "two", questions }]);
  expect(document.querySelector("input")!.value).toBe("");
});
