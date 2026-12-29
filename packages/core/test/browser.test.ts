import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { Message } from "@earendil-works/pi-ai";
import { afterEach, expect, test } from "vite-plus/test";
import { assertUrlAllowed } from "@eta/browser-use/policy";
import { BrowserError } from "@eta/browser-use/protocol";
import type { BrowserCall, BrowserOwner, BrowserService } from "@eta/browser-use/service";
import { createCore } from "../src/client.ts";
import type { CoreClient } from "../src/client.ts";
import { requestedOrigin } from "../src/browser/approvals.ts";
import { prepareBrowserArguments, waitCondition } from "../src/browser/arguments.ts";
import { createWorkspacePreview, uploadableFile } from "../src/browser/preview.ts";
import { boundComputerTrees } from "../src/computer/images.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const SITE = "https://docs.test/page";
const SHOT = {
  type: "image",
  mimeType: "image/jpeg",
  data: `/9j/4AAQSkZJRgAB${"QUJD".repeat(50)}`,
} as const;

/** Records what reaches the browser and enforces access exactly as the service does. */
function fakeBrowser() {
  const reached: string[] = [];
  const released: BrowserOwner[] = [];
  const page = (url: string, image = false) => ({
    frame: {
      id: "f1",
      tabId: "t1",
      url,
      title: "Docs",
      loading: false,
      viewport: { width: 10, height: 10 },
      scroll: { x: 0, y: 0, width: 10, height: 10 },
    },
    snapshot: '- button "Go" [e1]',
    truncated: false,
    problems: { count: 0, recent: [] },
    ...(image ? { image: SHOT } : {}),
  });
  const service = {
    open: async (
      _owner: BrowserOwner,
      url: string,
      call: BrowserCall,
      read?: { image?: object },
    ) => {
      assertUrlAllowed(url, call.access);
      reached.push(`open ${url}`);
      return page(url, Boolean(read?.image));
    },
    input: async (
      _owner: BrowserOwner,
      _place: object,
      input: { action: string; files?: string[] },
    ) => {
      reached.push([input.action, ...(input.files ?? [])].join(" "));
      return { applied: "yes", ...page("http://localhost:1/") };
    },
    logs: async () => ({ logs: [] }),
    tabs: async () => {
      throw new BrowserError("busy", "在忙");
    },
    release: async (owner: BrowserOwner) => void released.push(owner),
  } as unknown as BrowserService;
  return { service, reached, released };
}

async function fixture(options: {
  agentMode?: "standard" | "codemode";
  reviewer?: "user" | "auto";
  browser?: boolean;
  files?: Record<string, string>;
}) {
  const directory = await mkdtemp(join(tmpdir(), "eta-browser-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const cwd = join(directory, "workspace");
  await mkdir(cwd);
  for (const [name, content] of Object.entries(options.files ?? {}))
    await writeFile(join(cwd, name), content);
  const model = { id: "one", input: ["text" as const, "image" as const] };
  const agent = fauxProvider({ provider: "test", models: [model], tokensPerSecond: 100000 });
  const other = fauxProvider({ provider: "test", models: [model], tokensPerSecond: 100000 });
  let reviews = 0;
  const models = createModels();
  models.setProvider({
    ...agent.provider,
    streamSimple: (selected, context, streamOptions) => {
      const session = streamOptions?.sessionId ?? "";
      if (session.endsWith(":title"))
        return other.provider.streamSimple(selected, context, streamOptions);
      if (session.endsWith(":review")) {
        reviews++;
        other.setResponses([
          fauxAssistantMessage(
            JSON.stringify({ decision: "approve", risk: "low", rationale: "docs" }),
          ),
        ]);
        return other.provider.streamSimple(selected, context, streamOptions);
      }
      return agent.provider.streamSimple(selected, context, streamOptions);
    },
  });
  const browser = fakeBrowser();
  const core: CoreClient = await createCore({
    dataRoot: join(directory, "data"),
    home: directory,
    models,
    settings: {
      read: Effect.succeed({
        agentMode: options.agentMode ?? "standard",
        defaultThinkingLevel: "off",
        approvalReviewer: { mode: options.reviewer ?? "user" },
      }),
      subscribe: () => () => {},
    },
    environment: {
      shutdown: "preserve",
      ...(options.browser === false ? {} : { browser: browser.service }),
    },
  });
  cleanups.push(() => core.close());
  const project = await core.registerProject(cwd);
  const thread = await core.createThread((await core.workspaces(project.id))[0]!.id);
  await core.configureSandbox(thread.id, "workspace-write");
  const contexts: Message[][] = [];
  /** Script the model: each argument is one browser call, followed by a final answer. */
  const submit = async (...calls: Parameters<typeof fauxToolCall>[1][]) => {
    agent.setResponses([
      ...calls.map((args) =>
        options.agentMode === "codemode"
          ? fauxAssistantMessage(
              fauxToolCall("codemode", {
                code: `const {image:shot,...rest}=await tools.browser(${JSON.stringify(args)}); text(rest); if(shot)image(shot);`,
              }),
              { stopReason: "toolUse" },
            )
          : fauxAssistantMessage(fauxToolCall("browser", args), { stopReason: "toolUse" }),
      ),
      (context) => {
        contexts.push(context.messages as Message[]);
        return fauxAssistantMessage("Done");
      },
    ]);
    const { operationId } = await core.submit(thread.id, "Use the browser");
    return operationId;
  };
  const done = (operationId: string) =>
    expect
      .poll(async () => (await core.operation(thread.id, operationId)).status, { timeout: 10_000 })
      .toBe("completed");
  const approvals = async () => (await core.openThread(thread.id)).snapshot.approvals ?? [];
  const pending = async () => {
    await expect.poll(async () => (await approvals()).length, { timeout: 10_000 }).toBe(1);
    return (await approvals())[0]!;
  };
  return {
    core,
    thread,
    browser,
    submit,
    done,
    approvals,
    pending,
    contexts,
    reviews: () => reviews,
  };
}

test.each(["standard", "codemode"] as const)(
  "local pages open at once, a public site is approved once per run in %s",
  async (agentMode) => {
    const f = await fixture({ agentMode });
    await f.done(await f.submit({ action: "open", url: "localhost:3000" }));
    expect(f.browser.reached).toEqual(["open localhost:3000"]);

    const first = await f.submit(
      { action: "open", url: SITE },
      { action: "open", url: `${SITE}/2` },
    );
    const request = await f.pending();
    expect(request.reason).toContain("https://docs.test");
    expect(f.browser.reached).toHaveLength(1);
    await f.core.decideApproval(f.thread.id, request.id, true);
    await f.done(first);
    expect(f.browser.reached.slice(1)).toEqual([`open ${SITE}`, `open ${SITE}/2`]);

    const second = await f.submit({ action: "open", url: SITE });
    const again = await f.pending();
    expect(again.id).not.toBe(request.id);
    await f.core.decideApproval(f.thread.id, again.id, false);
    await f.done(second);
    expect(f.browser.reached).toHaveLength(3);
    // The refused run never took hold of the browser.
    await expect.poll(() => f.browser.released.length).toBe(2);
  },
);

test("automatic review can approve a site", async () => {
  const f = await fixture({ reviewer: "auto" });
  await f.done(await f.submit({ action: "open", url: SITE }, { action: "open", url: SITE }));
  expect(f.browser.reached).toHaveLength(2);
  expect(f.reviews()).toBe(1);
});

test("read-only mode asks before each page input, full access never asks", async () => {
  const f = await fixture({});
  const click = { action: "click", frameId: "f1", ref: "e1" };
  await f.core.configureSandbox(f.thread.id, "read-only");
  const operation = await f.submit({ action: "open", url: "localhost:1" }, click);
  const request = await f.pending();
  expect(f.browser.reached).toEqual(["open localhost:1"]);
  await f.core.decideApproval(f.thread.id, request.id, true);
  await f.done(operation);
  expect(f.browser.reached).toContain("click");
  // The operation completes shortly before the thread is idle enough to change its policy.
  await expect
    .poll(() =>
      f.core.configureSandbox(f.thread.id, "danger-full-access").then(
        () => true,
        () => false,
      ),
    )
    .toBe(true);
  await f.done(await f.submit({ action: "open", url: SITE }, click));
  expect(f.browser.reached.slice(-2)).toEqual([`open ${SITE}`, "click"]);
});

test("invalid parameters and refusals explain themselves without reaching the page", async () => {
  const f = await fixture({});
  await f.done(
    await f.submit(
      { action: "click", frameId: "f1" },
      { action: "open", url: "localhost:1", ref: "e1" },
      { action: "tabs" },
    ),
  );
  expect(f.browser.reached).toEqual([]);
  const results = f.contexts.at(-1)!.filter((message) => message.role === "toolResult");
  expect(results.map((message) => message.isError)).toEqual([true, true, true]);
  const text = JSON.stringify(results);
  expect(text).toContain("click requires ref or point");
  expect(text).toContain("open does not accept: ref");
  expect(text).toContain("open a new tab");
});

test("a screenshot reaches the model as an image, never as text", async () => {
  for (const agentMode of ["standard", "codemode"] as const) {
    const f = await fixture({ agentMode });
    await f.done(await f.submit({ action: "open", url: "localhost:1", screenshot: true }));
    const result = f.contexts.at(-1)!.findLast((message) => message.role === "toolResult")!;
    const parts = result.content as { type: string }[];
    const text = JSON.stringify(parts.filter((part) => part.type === "text"));
    expect(text).toContain("e1");
    expect(text).not.toContain(SHOT.data);
    expect(parts).toContainEqual(expect.objectContaining(SHOT));
  }
});

test("hosts without a browser do not offer the tool", async () => {
  const f = await fixture({ browser: false });
  await f.done(await f.submit({ action: "open", url: "localhost:1" }));
  expect(JSON.stringify(f.contexts.at(-1))).not.toContain('"snapshot"');
  expect(f.browser.reached).toEqual([]);
});

test("superseded page snapshots leave the context", () => {
  const result = (snapshot: string) =>
    ({
      role: "toolResult",
      toolName: "browser",
      toolCallId: "c",
      isError: false,
      timestamp: 0,
      details: { browserTree: "full" },
      content: [{ type: "text", text: JSON.stringify({ snapshot }) }],
    }) as Message;
  const messages = [result("old".repeat(100)), result("new".repeat(100))];
  const bounded = JSON.stringify(boundComputerTrees(messages, 400));
  expect(bounded).not.toContain("oldold");
  expect(bounded).toContain("newnew");
  expect(boundComputerTrees(messages, 4000)).toBe(messages);
});

/** `*.localhost` resolves in Chromium, not in every system resolver, so the address is explicit. */
const fetchPreview = (url: string, host = new URL(url).host, path = new URL(url).pathname) =>
  new Promise<{ status?: number; type?: string; body: string }>((resolve, reject) => {
    const { port } = new URL(url);
    request({ host: "127.0.0.1", port, path, headers: { host } }, (response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => (body += chunk.toString()));
      response.on("end", () =>
        resolve({ status: response.statusCode, type: response.headers["content-type"], body }),
      );
    })
      .on("error", reject)
      .end();
  });

test("workspace files are previewed without exposing anything else", async () => {
  const directory = await mkdtemp(join(tmpdir(), "eta-preview-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const cwd = join(directory, "my work");
  await mkdir(join(cwd, "app"), { recursive: true });
  await writeFile(join(cwd, "app", "index.html"), "<h1>星图</h1>");
  await writeFile(join(cwd, "style #1.css"), "a{}");
  await writeFile(join(cwd, ".env"), "SECRET");
  await writeFile(join(directory, "outside.html"), "SECRET");
  await symlink(join(directory, "outside.html"), join(cwd, "link.html"));
  const preview = createWorkspacePreview(cwd);
  cleanups.push(() => preview.close());

  const url = await preview.url("app");
  expect(await fetchPreview(url)).toMatchObject({ status: 200, body: "<h1>星图</h1>" });
  expect(
    await fetchPreview(await preview.url(`file://${encodeURI(cwd)}/app/index.html`)),
  ).toMatchObject({ status: 200, type: "text/html; charset=utf-8" });
  expect(await fetchPreview(await preview.url("style #1.css"))).toMatchObject({ body: "a{}" });
  for (const file of [".env", "link.html", "../outside.html", "missing.html"])
    await expect(preview.url(file)).rejects.toThrow(/无法预览/);
  for (const path of ["/.env", "/link.html", "/..%2foutside.html", "/%2e%2e/outside.html", "/%"])
    expect(await fetchPreview(url, undefined, path)).toMatchObject({ status: 404, body: "" });
  // A page or program that only knows the port must not read the workspace.
  expect((await fetchPreview(url, `localhost:${new URL(url).port}`)).status).toBe(403);
  await preview.close();
  await expect(fetchPreview(url)).rejects.toThrow();
  await expect(preview.url("app")).rejects.toThrow();
});

test("a workspace file opens without approval, and open needs exactly one target", async () => {
  const f = await fixture({ files: { "index.html": "<h1>Hi</h1>" } });
  await f.done(
    await f.submit(
      { action: "open", file: "index.html" },
      { action: "open" },
      { action: "open", file: "index.html", url: "localhost:1" },
    ),
  );
  expect(f.browser.reached).toEqual([
    expect.stringMatching(/^open http:\/\/[0-9a-f]{32}\.localhost:\d+\/index\.html$/),
  ]);
});

test.each([
  [
    { action: "click", ref: "[ref=e3]", frameId: null },
    { action: "click", ref: "e3" },
  ],
  [
    { action: "select", ref: "e1", value: "Tokyo" },
    { action: "select", ref: "e1", values: ["Tokyo"] },
  ],
  [
    { action: "press", key: "Shift+Tab" },
    { action: "press", keys: ["Shift", "Tab"] },
  ],
  [
    { action: "press", keys: "+" },
    { action: "press", keys: ["+"] },
  ],
  [
    { action: "evaluate", expression: "1" },
    { action: "evaluate", script: "1" },
  ],
  [
    { action: "fill_form", fields: [{ ref: "e1", value: true, type: "checkbox" }] },
    { action: "fill_form", fields: [{ ref: "e1", state: true }] },
  ],
  [
    { action: "network", url: "/api" },
    { action: "network", pattern: "/api" },
  ],
  [
    { action: "network", requestId: "r1", url: SITE },
    { action: "network", id: "r1", url: SITE },
  ],
  [
    { action: "mock", url: "/api", body: { a: 1 } },
    { action: "mock", pattern: "/api", body: '{"a":1}' },
  ],
  [
    { action: "open", url: "file:///work/index.html" },
    { action: "open", file: "file:///work/index.html" },
  ],
  // Two different values for one parameter are not a choice Eta can make.
  [
    { action: "fill", ref: "e1", text: "a", value: "b" },
    { action: "fill", ref: "e1", text: "a", value: "b" },
  ],
])("parameters as models write them: %j", (given, expected) =>
  expect(prepareBrowserArguments(given)).toEqual(expected),
);

test.each([
  [{ time: 1200 }, { kind: "delay" }, 1200],
  [{}, { kind: "loaded" }, 10_000],
  [{ text: "Saved", timeout: 99_000 }, { kind: "text", text: "Saved" }, 30_000],
  [{ textGone: "Loading" }, { kind: "text", text: "Loading", gone: true }, 5000],
  [{ condition: { kind: "url", text: "/done" } }, { kind: "url", text: "/done" }, 5000],
  [{ selector: "#x", state: "hidden" }, { kind: "selector", selector: "#x", gone: true }, 5000],
])("wait %j", (given, condition, timeoutMs) =>
  expect(waitCondition(prepareBrowserArguments({ action: "wait", ...given }))).toEqual({
    condition,
    timeoutMs,
  }),
);

test("an address asks for approval only where the page behind it is read", () => {
  for (const args of [{ action: "observe" }, { action: "network", id: "r1" }])
    expect(requestedOrigin({ ...args, url: SITE })).toBe("https://docs.test");
  for (const action of ["wait", "mock", "network"])
    expect(requestedOrigin({ action, url: SITE })).toBeUndefined();
});

test("reading tolerates fields it does not use, input does not", async () => {
  const f = await fixture({});
  await f.done(
    await f.submit(
      { action: "logs", ref: "e1" },
      { action: "click", ref: "e1" },
      { action: "fill", ref: "e1", text: "x", deltaY: 3 },
    ),
  );
  expect(f.browser.reached).toEqual(["click"]);
  const results = f.contexts.at(-1)!.filter((message) => message.role === "toolResult");
  expect(results.map((message) => message.isError)).toEqual([false, false, true]);
  expect(JSON.stringify(results[0])).toContain("Ignored fields that logs does not use: ref");
});

test("a call refused for its parameters is reported as not applied", async () => {
  const f = await fixture({ agentMode: "codemode" });
  await f.done(await f.submit({ action: "fly" }));
  const result = JSON.stringify(f.contexts.at(-1)!.at(-1));
  expect(result).toContain('\\"applied\\":\\"no\\"');
});

test("only visible workspace files and saved downloads can be uploaded", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "eta-upload-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "work");
  const directory = join(root, "saved");
  await mkdir(join(cwd, ".git"), { recursive: true });
  await mkdir(directory);
  for (const file of ["work/a.txt", "work/.env", "work/.git/config", "saved/d.csv", "secret"])
    await writeFile(join(root, file), "x");
  await symlink(join(root, "secret"), join(cwd, "link"));
  const options = { cwd, directory, unrestricted: false };
  expect(await uploadableFile("a.txt", options)).toBe(join(cwd, "a.txt"));
  expect(await uploadableFile(join(directory, "d.csv"), options)).toBe(join(directory, "d.csv"));
  for (const file of [".env", ".git/config", "link", "../secret", ".", "missing"])
    await expect(uploadableFile(file, options)).rejects.toThrow(/不能上传/);
  expect(await uploadableFile("../secret", { ...options, unrestricted: true })).toBe(
    join(root, "secret"),
  );

  const f = await fixture({ files: { "a.txt": "x", ".env": "x" } });
  await f.done(
    await f.submit(
      { action: "upload", ref: "e1", file: "a.txt" },
      { action: "upload", ref: "e1", files: [".env"] },
    ),
  );
  expect(f.browser.reached).toEqual([expect.stringMatching(/^upload .*\/a\.txt$/)]);
});
