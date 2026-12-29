/**
 * Runs Browser Use against real Chromium through Eta's own tab manager, in hidden windows with a
 * throwaway profile. Mocked CDP cannot show whether background tabs accept input or paint.
 */
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { app, BrowserWindow, nativeImage } from "electron";
import { BrowserService } from "@eta/browser-use/service";
import { BrowserError } from "@eta/browser-use/protocol";
import type { BrowserAccess, BrowserInput, BrowserResult } from "@eta/browser-use/protocol";
import { labFrame, labPage, verifyLab } from "./lab.ts";
import { createWindowBrowser } from "../../src/main/browser/electron.ts";
import { createBrowserHost } from "../../src/main/browser/agent.ts";
import { createBrowserPresentation } from "../../src/main/browser/presentation.ts";
import type { OverlayActivity } from "../../src/main/computer/overlay-activity.ts";
import type { BrowserEvent } from "../../src/browser/protocol.ts";

app.setPath("userData", process.env.ETA_VERIFY_PROFILE!);
app.dock?.hide();
app.commandLine.appendSwitch("host-resolver-rules", "MAP external.test 127.0.0.1");
// A system proxy would answer for the outside site, and "never contacted" would prove nothing.
app.commandLine.appendSwitch("no-proxy-server");
app.on("window-all-closed", () => {});

const page = (external: string) => `<!doctype html><title>Fixture</title>
<style>body{margin:0;font:16px sans-serif} #cover{position:absolute;left:0;top:300px;width:300px;height:60px;background:#fff}
#under{position:absolute;left:10px;top:310px} .deco{position:relative} .deco span::before{content:"";position:absolute;inset:0;background:#0002} #card{cursor:pointer;width:200px} #tall{height:3000px}</style>
<button id=go onclick="document.querySelector('#out').textContent='clicked '+(++n)">Go</button><output id=out></output>
<form onsubmit="event.preventDefault();document.querySelector('#out').textContent='sent '+this.elements.name.value">
<label>Name <input name=name value="old value"></label><label>Day <input type=date id=day></label>
<input aria-label=Locked readonly value=x><input type=file aria-label=Upload>
<label>City <select id=city onchange="document.querySelector('#out').textContent='city '+this.value"><option value=a>Aachen<option value=t>Tokyo</select></label>
<label><input type=checkbox id=agree> Agree</label><button>Send</button></form>
<div contenteditable aria-label=Notes role=textbox></div>
<div id=card onclick="document.querySelector('#out').textContent='card'"><span>Open card</span></div>
<button class=deco onclick="document.querySelector('#out').textContent='flipped'"><span>Flip</span></button><button id=under>Under</button><div id=cover>Overlay</div>
<button onclick="confirm('Sure?')?document.querySelector('#out').textContent='yes':0">Ask</button>
<button onclick="setTimeout(()=>document.querySelector('#out').textContent='loaded late',600)">Late</button>
<button onclick="console.error('boom');fetch('/missing')">Fail</button>
<a href="/popup" target=_blank>Pop</a> <a href="/away">Away</a> <a href="/second">Second</a>
<iframe title=Inner srcdoc="<button onclick=&quot;this.textContent='inner done'&quot;>Inner button</button>"></iframe>
<iframe src="${external}/frame"></iframe><div id=tall></div><script>let n=0</script>`;

const listen = (handler: Parameters<typeof createServer>[1]) =>
  new Promise<{ server: Server; port: number }>((resolve) => {
    const server = createServer(handler!);
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    );
  });

let failures = 0;
async function check(name: string, run: () => Promise<unknown>) {
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      run(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("no result within 15s")), 15_000);
      }),
    ]);
    console.log(`ok    ${name} (${Date.now() - started}ms)`);
  } catch (error) {
    failures++;
    console.log(`FAIL  ${name}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    clearTimeout(timer);
  }
}
function expect(condition: unknown, detail: unknown): asserts condition {
  if (!condition) throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
}
const rejects = async (promise: Promise<unknown>, code: string) => {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(
    error instanceof BrowserError && error.code === code,
    `expected ${code}, got ${String(error)}`,
  );
  return error;
};

async function verify() {
  let externalHits = 0;
  const externalPaths: string[] = [];
  const outside = await listen((request, response) => {
    externalPaths.push(request.url!);
    if (request.url === "/landing" || request.url === "/user") externalHits++;
    response.setHeader("content-type", "text/html");
    if (request.url === "/lab-frame") return response.end(labFrame);
    response.end("<title>Outside</title><p>outside content</p>");
  });
  const external = `http://external.test:${outside.port}`;
  const site = await listen((request, response) => {
    if (request.url === "/away")
      return response.writeHead(302, { location: `${external}/landing` }).end();
    if (request.url === "/missing") return response.writeHead(404).end();
    if (request.url === "/report.csv")
      return response
        .writeHead(200, { "content-disposition": "attachment; filename=report.csv" })
        .end("a,b");
    if (request.url === "/api")
      return response
        .writeHead(200, { "content-type": "application/json", "set-cookie": "sid=secret" })
        .end('{"from":"server"}');
    response.setHeader("content-type", "text/html");
    response.end(
      request.url === "/lab"
        ? labPage(external)
        : request.url === "/second"
          ? "<title>Second</title><button>Next</button>"
          : page(external),
    );
  });
  const base = `http://localhost:${site.port}`;

  const closed = await listen(() => {});
  closed.server.close();

  const window = new BrowserWindow({ width: 1000, height: 700, show: false });
  await window.loadURL("about:blank");
  const manager = createWindowBrowser(window);
  const events: BrowserEvent[] = [];
  // Stand in for the renderer, which adopts a background tab by mounting its panel.
  window.webContents.send = (_channel: string, event: BrowserEvent) => {
    events.push(event);
    if (event.type === "open" && event.background)
      void manager.command({ type: "create", id: event.background.id, url: event.url });
  };
  const tabState = (id: string) =>
    events
      .flatMap((event) => (event.type === "state" && event.state.id === id ? [event.state] : []))
      .at(-1);
  const shown: OverlayActivity[] = [];
  const presentation = createBrowserPresentation({
    windows: () => [manager],
    overlay: { update: (event) => shown.push(event) },
    stop: (id) => void service.stop(id),
  });
  const service: BrowserService = new BrowserService(
    createBrowserHost({ all: () => [manager], preferred: () => manager }),
    { activity: (event) => presentation.update(event) },
  );
  let active = true;
  const owner = { active: () => active };
  const access: BrowserAccess = { unrestricted: false, approvedOrigins: new Set() };
  const call = () => ({ access, signal: new AbortController().signal });

  let last: BrowserResult = {};
  const keep = (result: BrowserResult) => {
    if ("frame" in result && result.frame) last = result;
    return result;
  };
  const frame = () => {
    expect("frame" in last && last.frame, "no frame");
    return last.frame;
  };
  const tree = () => ("snapshot" in last ? (last.snapshot ?? "") : "");
  const ref = (label: string) => {
    const match = tree()
      .split("\n")
      .find((line) => line.includes(label) && /\[e\d+\]/.test(line));
    expect(match, `no ref for ${label} in\n${tree()}`);
    return /\[(e\d+)\]/.exec(match)![1]!;
  };
  const act = async (input: BrowserInput) =>
    keep(await service.input(owner, frame().id, input, call()));
  const reopen = async () => keep(await service.navigate(owner, { url: base }, call()));

  const finish = () => {
    expect(!BrowserWindow.getFocusedWindow(), "a window took focus");
    manager.dispose();
    window.destroy();
    site.server.close();
    outside.server.close();
  };
  if (process.env.ETA_VERIFY_PART === "lab") {
    await verifyLab({
      check,
      expect,
      rejects,
      service,
      url: `${base}/lab`,
      external,
      directory: join(process.env.ETA_VERIFY_PROFILE!, "files"),
      area: { width: 900, height: 600 },
      shown: async (visible) => {
        const id = manager.ids()[0]!;
        window.showInactive();
        await manager.command(
          visible
            ? { type: "show", id, bounds: { x: 0, y: 50, width: 900, height: 600 } }
            : { type: "hide", id },
        );
      },
      window: (visible) => (visible ? window.showInactive() : window.hide()),
      placement: () => manager.page(manager.ids()[0]!)!.placement().bounds,
      focused: () => events.filter((event) => event.type === "focus").length,
    });
    return finish();
  }

  await check("open lists the page as a background tab", async () => {
    keep(await service.open(owner, `localhost:${site.port}`, call()));
    expect(tree().includes('button "Go"'), tree());
    expect(frame().viewport.width === 1280, frame());
    const [tab] = await service.tabs(owner, call());
    expect(tab && !tab.visible && tab.current && tab.title === "Fixture", tab);
    if (process.env.ETA_VERIFY_PRINT) console.log(tree());
  });
  await check("the blank start page is not in history", async () => {
    await rejects(service.navigate(owner, { history: "back" }, call()), "invalid_input");
  });
  await check("click", async () => {
    const result = await act({ action: "click", ref: ref('button "Go"') });
    expect(tree().includes("clicked 1"), tree());
    expect("update" in result && result.update?.text.includes("clicked 1"), "no update");
  });
  await check("the preview shows the page and where the agent clicked", async () => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const picture = shown.findLast((event) => event.type === "frame");
    const size =
      picture && nativeImage.createFromBuffer(Buffer.from(picture.image.data, "base64")).getSize();
    expect(size?.width === 720, size);
    const pointers = shown.filter((event) => event.type === "pointer");
    expect(pointers.map((event) => event.pointer.phase).join() === "move,down,up", pointers);
    expect(!pointers.some((event) => event.pointer.visible), "pointer over a hidden tab");
    expect(tabState(frame().tabId)?.agent, "the tab does not show control");
    // A still page must not leave the preview on an old picture once something changes.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const still = shown.length;
    keep(await service.evaluate(owner, frame().id, "document.body.style.background='red'", call()));
    keep(await service.observe(owner, undefined, call()));
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const fresh = shown.slice(still).findLast((event) => event.type === "frame");
    expect(fresh, "no picture after the change");
    const pixels = nativeImage.createFromBuffer(Buffer.from(fresh.image.data, "base64")).toBitmap();
    const at = 4 * (720 * 300 + 700);
    expect(pixels[at + 2]! > 200 && pixels[at]! < 60, [...pixels.subarray(at, at + 4)]);
    keep(await service.evaluate(owner, frame().id, "document.body.style.background=''", call()));
    keep(await service.observe(owner, undefined, call()));
  });
  await check("a consumed frame is refused", async () => {
    const { id } = frame();
    await act({ action: "hover", ref: ref('button "Go"') });
    await rejects(
      service.input(owner, id, { action: "press", keys: ["Enter"] }, call()),
      "stale_frame",
    );
  });
  await check("fill replaces text and submits", async () => {
    const result = await act({
      action: "fill",
      ref: ref('textbox "Name"'),
      text: "张三 😀",
      enter: true,
    });
    expect(result.verification?.status === "satisfied", result.verification);
    expect(tree().includes("sent 张三 😀"), tree());
  });
  await check("fill clears a field", async () => {
    const result = await act({ action: "fill", ref: ref('textbox "Name"'), text: "" });
    expect(result.verification?.status === "satisfied", result.verification);
  });
  await check("fill a date and a contenteditable", async () => {
    const day = await act({ action: "fill", ref: ref('"Day"'), text: "2026-12-29" });
    expect(day.verification?.status === "satisfied", day.verification);
    const notes = await act({ action: "fill", ref: ref('"Notes"'), text: "one\ntwo" });
    expect(notes.verification?.status === "satisfied", notes.verification);
  });
  await check("shortcut selects all, app shortcuts stay untouched", async () => {
    await act({ action: "fill", ref: ref('textbox "Name"'), text: "abc" });
    const mac = process.platform === "darwin";
    await act({ action: "press", keys: [mac ? "Meta" : "Control", "a"] });
    await act({ action: "type", text: "Z" });
    const { value } = await service.evaluate(
      owner,
      frame().id,
      "document.querySelector('[name=name]').value",
      call(),
    );
    expect(value === "Z", value);
    keep(await service.observe(owner, undefined, call()));
    await act({ action: "press", keys: [mac ? "Meta" : "Control", "w"] });
    expect(!events.some((event) => event.type === "shortcut"), "Eta handled an agent key");
  });
  await check("select and check read back their state", async () => {
    const city = await act({ action: "select", ref: ref('"City"'), values: ["Tokyo"] });
    expect(
      city.verification?.status === "satisfied" && tree().includes("city t"),
      city.verification,
    );
    const agree = await act({ action: "check", ref: ref('checkbox "Agree"'), state: true });
    expect(agree.verification?.status === "satisfied", agree.verification);
    const again = await act({ action: "check", ref: ref('checkbox "Agree"'), state: true });
    expect(again.verification?.noOp && again.applied === "no", again.verification);
  });
  await check("refused inputs keep the frame", async () => {
    const { id } = frame();
    const send = (input: BrowserInput) => service.input(owner, id, input, call());
    await rejects(send({ action: "fill", ref: ref('"Locked"'), text: "x" }), "unsupported_action");
    await rejects(send({ action: "click", ref: ref('"Upload"') }), "unsupported_action");
    const covered = await rejects(
      send({ action: "click", ref: ref('button "Under"') }),
      "target_obscured",
    );
    expect(String(covered).includes("cover"), String(covered));
    await rejects(send({ action: "press", keys: ["Meta", "v"] }), "unsupported_action");
    await act({ action: "click", ref: ref('button "Go"') });
  });
  await check("a control under its own ::before decoration is not covered", async () => {
    await act({ action: "click", ref: ref('button "Flip"') });
    expect(tree().includes("flipped"), tree());
  });
  await check("reading with a script keeps the page usable", async () => {
    const read = await service.evaluate(owner, frame().id, "document.title", call());
    expect("frame" in read && read.frame && !("snapshot" in read), read);
    const changed = await service.evaluate(
      owner,
      read.frame.id,
      "document.querySelector('#out').textContent = 'scripted'",
      call(),
    );
    expect("update" in changed && changed.update?.text.includes("scripted"), changed);
    keep(await service.observe(owner, undefined, call()));
    const { recent } = "problems" in last && last.problems ? last.problems : { recent: [] };
    expect(!JSON.stringify(recent).includes("Electron"), recent);
  });
  await check("a clickable without a role has a ref", async () => {
    await act({ action: "click", ref: ref('clickable "Open card"') });
    expect(tree().includes('"card"'), tree());
  });
  await check("a same-process iframe is readable and operable", async () => {
    await act({ action: "click", ref: ref('button "Inner button"') });
    expect(tree().includes("inner done"), tree());
  });
  await check("wait for an asynchronous change", async () => {
    await act({ action: "click", ref: ref('button "Late"') });
    const result = keep(
      await service.wait(owner, frame().id, { kind: "text", text: "loaded late" }, 5000, call()),
    );
    expect(result.condition === "satisfied" && tree().includes("loaded late"), tree());
  });
  await check("console errors and failed requests are reported", async () => {
    const result = await act({ action: "click", ref: ref('button "Fail"') });
    const text = "problems" in result ? JSON.stringify(result.problems) : "";
    expect(text.includes("boom") && text.includes("404"), text);
  });
  await check("a dialog is returned and answered", async () => {
    const asked = await act({ action: "click", ref: ref('button "Ask"') });
    expect(asked.dialog?.message === "Sure?" && asked.applied === "yes", asked);
    await rejects(
      service.input(owner, frame().id, { action: "press", keys: ["a"] }, call()),
      "stale_frame",
    );
    keep(await service.dialog(owner, { accept: true }, call()));
    expect(tree().includes('"yes"'), tree());
  });
  await check("a link to a new tab is reported, not opened", async () => {
    const before = events.filter((event) => event.type === "open").length;
    const result = await act({ action: "click", ref: ref('link "Pop"') });
    expect(result.popups?.[0]?.endsWith("/popup"), result.popups);
    expect(events.filter((event) => event.type === "open").length === before, "opened a tab");
  });
  await check("a redirect to an unapproved site never leaves the machine", async () => {
    const result = await act({ action: "click", ref: ref('link "Away"') });
    expect(result.blocked?.startsWith(external), result);
    expect(frame().url.startsWith(base) && externalHits === 0, {
      hits: externalHits,
      frame: frame(),
    });
    const denied = await rejects(
      service.navigate(owner, { url: `${base}/away` }, call()),
      "approval_required",
    );
    expect(
      (denied as BrowserError).url?.startsWith(external) && externalHits === 0,
      String(denied),
    );
  });
  await check(
    "the user can take the same tab to any site; reading it then needs approval",
    async () => {
      keep(await service.observe(owner, undefined, call()));
      await manager.navigate(frame().tabId, `${external}/user`);
      expect(externalHits === 1, externalPaths);
      await rejects(service.observe(owner, undefined, call()), "approval_required");
      const [tab] = await service.tabs(owner, call());
      expect(tab?.url === external && tab.title === "", tab);
      const approved = {
        access: { unrestricted: false, approvedOrigins: new Set([external]) },
        signal: call().signal,
      };
      const read = await service.observe(owner, undefined, approved);
      expect("snapshot" in read && read.snapshot?.includes("outside content"), read);
      await reopen();
    },
  );
  await check("a screenshot matches the viewport and maps points", async () => {
    keep(await service.observe(owner, undefined, call(), { image: { maxWidth: 640 } }));
    expect("image" in last && last.image, "no image");
    const { value } = await service.evaluate(
      owner,
      frame().id,
      "(()=>{const r=document.querySelector('#go').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()",
      call(),
    );
    const [x, y] = JSON.parse(value) as [number, number];
    keep(await service.observe(owner, undefined, call(), { image: { maxWidth: 640 } }));
    await act({ action: "click", point: { x: x / 2, y: y / 2 } });
    expect(tree().includes("clicked 1"), tree());
    await rejects(
      service.input(owner, frame().id, { action: "click", point: { x: 5, y: 5 } }, call()),
      "invalid_input",
    );
  });
  await check("screenshots show the current page, hidden and shown", async () => {
    const shot = async (color: string) => {
      await service.evaluate(
        owner,
        frame().id,
        `document.body.style.background="${color}"`,
        call(),
      );
      keep(await service.observe(owner, undefined, call(), { image: {} }));
      expect("image" in last && last.image, "no image");
      const image = nativeImage.createFromBuffer(Buffer.from(last.image.data, "base64"));
      const { width, height } = image.getSize();
      expect(width === frame().viewport.width, { width, viewport: frame().viewport });
      const offset = (width * (height - 5) + width - 5) * 4;
      const [blue, , red] = image.toBitmap().subarray(offset, offset + 3);
      expect(red! > 200 === (color === "red") && blue! > 200 === (color === "blue"), {
        color,
        red,
        blue,
      });
    };
    for (const color of ["red", "blue", "red", "blue"]) await shot(color);
    const { tabId } = frame();
    window.showInactive();
    await manager.command({
      type: "show",
      id: tabId,
      bounds: { x: 0, y: 0, width: 900, height: 600 },
    });
    for (const color of ["red", "blue"]) await shot(color);
    keep(await service.observe(owner, undefined, call()));
    await act({ action: "click", ref: ref('button "Go"') });
    expect(tree().includes("clicked"), tree());
    expect(frame().viewport.width === 900, frame().viewport);
    window.hide();
    await shot("red");
    await manager.command({ type: "hide", id: tabId });
  });
  await check("scroll", async () => {
    await act({ action: "scroll", deltaY: 600 });
    expect(frame().scroll.y === 600, frame().scroll);
    await act({ action: "scroll", ref: ref('button "Go"') });
    expect(frame().scroll.y < 100, frame().scroll);
  });
  await check("navigating by link invalidates refs", async () => {
    const old = ref('button "Go"');
    await act({ action: "click", ref: ref('link "Second"') });
    expect(frame().title === "Second", frame());
    await rejects(
      service.input(owner, frame().id, { action: "click", ref: old }, call()),
      "stale_ref",
    );
    keep(await service.navigate(owner, { history: "back" }, call()));
    expect(frame().title === "Fixture", frame());
  });
  await check("script errors and results", async () => {
    await rejects(service.evaluate(owner, frame().id, "null.x", call()), "eval_failed");
    keep(await service.observe(owner, undefined, call()));
    const { value } = await service.evaluate(
      owner,
      frame().id,
      "const r = await fetch('/second'); r.status",
      call(),
    );
    expect(value === "200", value);
    keep(await service.observe(owner, undefined, call()));
  });
  await check("a server that is not running", async () => {
    const error = await rejects(
      service.open(owner, `http://localhost:${closed.port}`, call()),
      "navigation_failed",
    );
    expect(
      /ERR_/.test(String(error)) && error instanceof BrowserError && error.applied === "no",
      error,
    );
  });
  await check("another run cannot use a tab in use, and gets it after release", async () => {
    const other = { active: () => true };
    const { tabId } = frame();
    await rejects(service.observe(other, tabId, call()), "busy");
    active = false;
    await service.release(owner);
    await rejects(service.observe(owner, tabId, call()), "cancelled");
    const taken = await service.observe(other, tabId, call());
    expect("frame" in taken && taken.frame, taken);
    const running = service.wait(
      other,
      taken.frame.id,
      { kind: "text", text: "never" },
      9000,
      call(),
    );
    running.catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 300));
    manager.closeTab(tabId);
    await rejects(running, "target_closed").catch(async () => {
      const result = await running;
      expect(result.unreadable?.code === "target_closed", result);
    });
    await service.release(other);
  });
  await check("the stop in the tab ends the agent's control", async () => {
    const run = { active: () => true };
    const opened = await service.open(run, base, call());
    expect("frame" in opened && opened.frame, opened);
    const { id, tabId } = opened.frame;
    const running = service.wait(run, id, { kind: "text", text: "never" }, 9000, call());
    running.catch(() => {});
    await manager.command({ type: "interrupt", id: tabId });
    await rejects(running, "user_interrupted");
    await rejects(service.observe(run, tabId, call()), "user_interrupted");
    const state = tabState(tabId);
    expect(state && !state.agent, state);
  });
  finish();
}

void app
  .whenReady()
  .then(verify)
  .catch((error: unknown) => {
    failures++;
    console.error(error);
  })
  .finally(() => {
    console.log(failures ? `${failures} failed` : "all passed");
    app.exit(failures ? 1 : 0);
  });
