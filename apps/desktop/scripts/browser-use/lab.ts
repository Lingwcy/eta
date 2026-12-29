import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nativeImage } from "electron";
import type { BrowserImage, BrowserInput, BrowserResult } from "@eta/browser-use/protocol";
import type { BrowserReadOptions, BrowserService } from "@eta/browser-use/service";

export const labFrame = `<title>Partner</title><button onclick="this.textContent='partner clicked'">Partner</button>
<input aria-label="Partner name"><input type=file aria-label="Partner file" onchange="document.querySelector('p').textContent=this.files[0].name"><p></p>
<script>setTimeout(()=>document.body.append("partner ready"),300)</script>`;

export const labPage = (external: string) => `<!doctype html><title>Lab</title>
<meta name=viewport content="width=device-width">
<style>body{margin:0;font:16px sans-serif}#hero{height:50vh;background:rgb(255,0,0)}#long{height:3000px;background:rgb(0,0,255)}
#foot{height:40px;background:rgb(0,255,0)}#a,#b{display:inline-block;width:90px;height:50px;background:#ddd}
#slider{width:300px;height:20px;background:#eee}#knob{width:20px;height:20px;background:#333}#sheet{position:fixed;left:200px;top:200px;animation:slide .8s}#veil{position:absolute;inset:0;margin:0;background:#fff}@keyframes slide{from{transform:translateY(-200px)}}#low{color:#bbb;background:#fff}
@media (prefers-color-scheme:dark){#theme::after{content:"dark"}}</style>
<output id=out></output><div id=theme></div>
<div id=a draggable=true role=button>Item</div><div id=b role=button aria-label=Bin>Bin</div>
<div id=slider><div id=knob role=slider aria-label=Knob></div></div>
<form id=form onsubmit="event.preventDefault()"><label>First <input name=first></label><label>Agree <input type=checkbox name=agree></label>
<label>Tags <select multiple name=tags><option>red<option>green<option>blue</select></label></form>
<input type=file id=hidden multiple style="display:none"><button onclick="document.querySelector('#hidden').click()">Attach</button>
<div id=zone role=button aria-label=Zone style="height:40px">Zone</div>
<a href="/report.csv">Report</a> <button onclick="load()">Load</button> <button></button><img src="/missing"><p id=low>Low contrast</p>
<button onclick="sheet.hidden=false;setTimeout(()=>veil.remove(),900)">Sheet</button><div id=sheet hidden><button onclick="sheet.hidden=true;out.textContent='sheet done'">Done</button><h2 id=veil>Veil</h2></div>
<button onclick="setTimeout(()=>document.querySelector('#gone').remove(),400)">Remove</button><b id=gone>temporary</b>
<div id=hero></div><iframe id=partner src="${external}/lab-frame" style="border:3px solid;width:300px;height:120px"></iframe>
<div id=long></div><div id=foot></div>
<script>const out=document.querySelector('#out'),$=(s)=>document.querySelector(s);
a.ondragstart=(e)=>e.dataTransfer.setData('text','item');b.ondragover=(e)=>e.preventDefault();b.ondrop=(e)=>{e.preventDefault();out.textContent='dropped '+e.dataTransfer.getData('text')};
let held;knob.onpointerdown=(e)=>held=e.clientX;onpointermove=(e)=>{if(held!==undefined)knob.style.marginLeft=e.clientX-held+'px'};onpointerup=()=>{if(held!==undefined)out.textContent='moved '+parseInt(knob.style.marginLeft);held=undefined};
$('#hidden').onchange=(e)=>out.textContent='attached '+[...e.target.files].map(f=>f.name);
zone.ondragover=(e)=>e.preventDefault();zone.ondrop=(e)=>{e.preventDefault();e.dataTransfer.files[0].text().then(t=>out.textContent='zone '+t)};
async function load(){try{const r=await fetch('/api',{headers:{authorization:'Bearer secret'}});out.textContent=r.status+' '+await r.text()}catch{out.textContent='load failed'}}
window.kept=[];class LeakyThing{constructor(){this.data=new Array(50).fill(1)}}window.leak=()=>{for(let i=0;i<500;i++)kept.push(new LeakyThing())};
function busyWork(){const end=performance.now()+120;while(performance.now()<end);}</script>`;

type Expect = (condition: unknown, detail: unknown) => asserts condition;

/** Everything beyond basic input, on one page made for it. */
export async function verifyLab(options: {
  check: (name: string, run: () => Promise<unknown>) => Promise<void>;
  expect: Expect;
  rejects: (promise: Promise<unknown>, code: string) => Promise<unknown>;
  service: BrowserService;
  url: string;
  external: string;
  directory: string;
  focused(): number;
  /** Show the page in a panel of `area`, as the window does, or hide it again. */
  shown(visible: boolean): Promise<unknown>;
  area: { width: number; height: number };
  /** Hide or bring back the whole window. */
  window(visible: boolean): void;
  placement(): { x: number; width: number; height: number };
}) {
  const { check, rejects, service, url, external, directory } = options;
  const expect: Expect = options.expect;
  const owner = { active: () => true };
  const call = (...origins: string[]) => ({
    access: { unrestricted: false, approvedOrigins: new Set(origins) },
    signal: new AbortController().signal,
    directory,
  });
  const partner = () => call(external);
  let page: BrowserResult = {};
  const keep = (result: BrowserResult) => {
    page = result;
    return result;
  };
  const tree = () => ("snapshot" in page ? (page.snapshot ?? "") : "");
  const ref = (label: string) => {
    const line = tree()
      .split("\n")
      .find((text) => text.includes(label) && /\[e\d+\]/.test(text));
    expect(line, `no ref for ${label} in\n${tree()}`);
    return /\[(e\d+)\]/.exec(line)![1]!;
  };
  // Actions name no frame here, as models usually leave it out.
  const act = async (input: BrowserInput) => keep(await service.input(owner, {}, input, partner()));
  const observe = async (read?: BrowserReadOptions) =>
    keep(await service.observe(owner, undefined, partner(), read));
  const run = async (script: string, target = {}) =>
    (await service.evaluate(owner, {}, script, partner(), target)).value;
  const picture = (image?: BrowserImage) => {
    expect(image, "no image");
    const bitmap = nativeImage.createFromBuffer(Buffer.from(image.data, "base64"));
    const { width, height } = bitmap.getSize();
    const pixels = bitmap.toBitmap();
    const at = (x: number, y: number) => {
      const start = 4 * (Math.floor(y) * width + Math.floor(x));
      const [blue, green, red] = pixels.subarray(start, start + 3);
      return red! > 180 && blue! < 80
        ? "red"
        : blue! > 180 && red! < 80
          ? "blue"
          : green! > 180 && green! > red! + 80 && green! > blue! + 80
            ? "green"
            : "other";
    };
    return { width, height, at };
  };
  const image = () => ("image" in page ? page.image : undefined);

  await check("a cross-site frame is named, and read only after approval", async () => {
    keep(await service.open(owner, url, call()));
    expect(/\[f\d+\].*needs approval/.test(tree()) && !tree().includes('"Partner"'), tree());
    const label = /\[(f\d+)\]/.exec(tree())![1]!;
    await rejects(service.evaluate(owner, {}, "1", call(), { frame: label }), "approval_required");
    await observe();
    expect(tree().includes('button "Partner"'), tree());
  });
  await check("controls in a cross-site frame work", async () => {
    await act({ action: "click", ref: ref('button "Partner"') });
    expect(tree().includes("partner clicked"), tree());
    const typed = await act({ action: "fill", ref: ref('"Partner name"'), text: "Ada 李" });
    expect(typed.verification?.status === "satisfied", typed.verification);
    await act({ action: "press", keys: ["Backspace"] });
    const label = /\[(f\d+)\]/.exec(tree())![1]!;
    const value = await run("document.querySelector('input').value + document.title", {
      frame: label,
    });
    expect(value === "Ada Partner", value);
    await observe({ view: { frame: label } });
    expect(tree().includes("Partner name") && !tree().includes("Attach"), tree());
  });
  await check("observe can search, filter and narrow", async () => {
    await observe({ view: { find: "tags" } });
    expect(tree().includes("Tags") && !tree().includes("Attach"), tree());
    const tags = ref('"Tags"');
    await observe({ view: { interactive: true } });
    expect(tree().includes("Attach") && !tree().includes('- text "'), tree());
    await observe({ view: { ref: tags } });
    expect(tree().includes("green") && !tree().includes("Attach"), tree());
  });
  await check("a script may return, use await, or take an element", async () => {
    await observe();
    expect((await run("const r = await fetch('/api'); return r.status")) === "200", "return");
    expect((await run("if (1) { return 'a' } return 'b'")) === "a", "statements");
    const target = { ref: ref('button "Attach"') };
    expect((await run("(el) => el.textContent", target)) === "Attach", "function");
    expect((await run("element.tagName", target)) === "BUTTON", "expression");
    expect((await run("const t = element.id; return t || 'none'", target)) === "none", "body");
    await rejects(run("window.count = (window.count ?? 0) + 1; null.x"), "eval_failed");
    expect((await run("window.count")) === "1", "a failing script ran twice");
    expect((await run("fetch('/api').then((r) => r.status)")) === "200", "promise");
  });
  await check("fill_form fills every kind of field", async () => {
    await observe();
    const fields = [
      { ref: ref('"First"'), text: "Ada" },
      { ref: ref('checkbox "Agree"'), state: true },
      { ref: ref('"Tags"'), values: ["red", "blue"] },
    ];
    const result = await act({ action: "fill_form", fields });
    expect(result.verification?.status === "satisfied" && result.applied === "yes", result);
    const value = await run("JSON.stringify([...new FormData(form)])");
    expect(value === '[["first","Ada"],["agree","on"],["tags","red"],["tags","blue"]]', value);
    await rejects(
      act({
        action: "fill_form",
        fields: [
          { ...fields[0]!, text: "X" },
          { ref: "e9999", text: "" },
        ],
      }),
      "stale_ref",
    );
    expect((await run("form.first.value")) === "Ada", "a half-filled form");
  });
  await check("drag and drop, native and by pointer", async () => {
    await observe();
    await act({ action: "drag", from: { ref: ref('"Item"') }, to: { ref: ref('"Bin"') } });
    expect(tree().includes("dropped item"), tree());
    await act({ action: "drag", from: { ref: ref('"Knob"') }, to: { ref: ref('"Bin"') } });
    expect(/moved \d\d/.test(tree()), tree());
  });
  await check("a control is clicked once its dialog has arrived", async () => {
    await act({ action: "click", ref: ref('button "Sheet"') });
    await act({ action: "click", ref: ref('button "Done"') });
    expect(tree().includes("sheet done"), tree());
  });
  await check("files reach a hidden input, a drop zone and a cross-site frame", async () => {
    await mkdir(directory, { recursive: true });
    const files = [join(directory, "one.txt"), join(directory, "two.txt")];
    for (const file of files) await writeFile(file, "hello");
    const asked = await act({ action: "click", ref: ref('button "Attach"') });
    expect(asked.fileChooser?.multiple, asked.fileChooser);
    await act({ action: "upload", ref: asked.fileChooser.ref, files: [files[0]!] });
    expect(tree().includes("attached one.txt"), tree());
    await act({ action: "upload", ref: ref('button "Attach"'), files });
    expect(tree().includes("attached one.txt,two.txt"), tree());
    await act({ action: "drop", ref: ref('"Zone"'), files: [files[0]!] });
    keep(await service.wait(owner, {}, { kind: "text", text: "zone hello" }, 3000, partner()));
    expect(page.condition === "satisfied", tree());
    await act({ action: "upload", ref: ref('"Partner file"'), files: [files[1]!] });
    expect(tree().includes('"two.txt"'), tree());
  });
  await check("a download is saved without asking the user", async () => {
    const result = await act({ action: "click", ref: ref('link "Report"') });
    expect(result.downloads?.[0]?.name === "report.csv", result.downloads);
    const { files } = await service.files(owner, undefined, partner());
    expect(files[0]?.state === "completed" && files[0].bytes === 3, files);
    expect((await readFile(files[0].path, "utf8")) === "a,b", files);
  });
  await check("requests are listed with bodies and without credentials", async () => {
    await act({ action: "click", ref: ref('button "Load"') });
    expect(tree().includes("from") && tree().includes("server"), tree());
    const { requests } = await service.requests(owner, { url: "/api", type: "fetch" }, call());
    const last = requests.at(-1)!;
    expect(last.status === 200 && last.durationMs !== undefined, last);
    const { request } = await service.request(owner, { id: last.id }, call());
    expect("body" in request && request.body === '{"from":"server"}', request);
    const text = JSON.stringify(request);
    expect(!text.includes("secret") && text.includes("(hidden)"), text);
    const outside = await service.requests(owner, { url: "lab-frame" }, call());
    expect(outside.requests.length, outside);
    await rejects(
      service.request(owner, { id: outside.requests[0]!.id }, call()),
      "approval_required",
    );
  });
  await check("mocked and failed requests, then the real ones again", async () => {
    const mock = (route?: Parameters<BrowserService["mock"]>[2]) =>
      service.mock(owner, undefined, route, partner());
    await mock({ url: "/api", status: 500, body: '{"error":"模拟"}' });
    await act({ action: "click", ref: ref('button "Load"') });
    expect(tree().includes("500") && tree().includes("模拟"), tree());
    await mock({ url: "*/api", fail: true });
    await act({ action: "click", ref: ref('button "Load"') });
    expect(tree().includes("load failed"), tree());
    await mock();
    await act({ action: "click", ref: ref('button "Load"') });
    expect(tree().includes("200"), tree());
  });
  await check("wait infers nothing it cannot see", async () => {
    const wait = async (condition: Parameters<BrowserService["wait"]>[2], ms = 3000) =>
      (await service.wait(owner, {}, condition, ms, partner())).condition;
    await act({ action: "click", ref: ref('button "Remove"') });
    expect((await wait({ kind: "text", text: "temporary", gone: true })) === "satisfied", "gone");
    expect((await wait({ kind: "text", text: "partner ready" })) === "satisfied", "in a frame");
    expect((await wait({ kind: "url", text: "*/lab" })) === "satisfied", "pattern");
    expect((await wait({ kind: "selector", selector: "#hidden" }, 300)) === "timeout", "hidden");
    const started = Date.now();
    expect((await wait({ kind: "delay" }, 500)) === "satisfied", "delay");
    expect(Date.now() - started >= 500, "too short");
  });
  await check("whole-page and element pictures", async () => {
    await observe({ image: { area: "page" } });
    const whole = picture(image());
    const { height } = "frame" in page && page.frame ? page.frame.scroll : { height: 0 };
    expect(whole.height > 3400 && whole.height < 3900 && whole.height >= height, { whole, height });
    expect(whole.at(640, whole.height - 20) === "green", "the end is missing");
    expect(whole.at(640, 300) === "red" || whole.at(640, 500) === "red", "the start is missing");
    expect(whole.at(640, whole.height - 1500) === "blue", "the middle is missing");
    const frame = "frame" in page ? page.frame : undefined;
    expect(frame?.viewport.height === 800, frame);
    await rejects(
      service.input(owner, frame.id, { action: "click", point: { x: 5, y: 5 } }, partner()),
      "invalid_input",
    );
    const styled = await run(
      "[...document.querySelectorAll('[style]')].map(({ id }) => id).join()",
    );
    expect(styled === "knob,hidden,zone,partner", styled);
    await observe();
    const part = await service.observe(owner, undefined, partner(), {
      image: { area: { ref: ref('"Zone"') } },
    });
    const zone = picture("image" in part ? part.image : undefined);
    expect(zone.width === 1280 && zone.height === 40, zone);
  });
  await check("a phone, dark mode and offline, then back", async () => {
    const emulate = async (change?: Parameters<BrowserService["emulate"]>[2]) =>
      keep(await service.emulate(owner, undefined, change, partner(), { image: {} }));
    const size = () =>
      run("[innerWidth, innerHeight, matchMedia('(pointer:coarse)').matches] + ''");
    await emulate({ device: "iphone", colorScheme: "dark" });
    expect((await size()) === "390,844,true", await size());
    const shot = picture(image());
    expect(shot.width === 390 && shot.height === 844, shot);
    expect(tree().includes("dark"), tree());
    await act({ action: "click", ref: ref('button "Load"') });
    expect(tree().includes("200"), tree());
    await observe({ image: { area: "page" } });
    expect(picture(image()).width === 390, "phone page picture");
    await emulate({ network: "offline" });
    await act({ action: "click", ref: ref('button "Load"') });
    expect(tree().includes("load failed"), tree());
    await emulate();
    expect((await size()) === "1280,800,false", await size());
    await act({ action: "click", ref: ref('button "Load"') });
    expect(tree().includes("200") && !tree().includes("dark"), tree());
  });
  for (const shown of [true, false])
    await check(`a phone drawn smaller, ${shown ? "in view" : "in the background"}`, async () => {
      await options.shown(shown);
      if (shown) await service.emulate(owner, undefined, { device: "iphone" }, partner());
      // The window is too low for the phone, so it is drawn smaller than its size.
      const { width, height, x } = options.placement();
      expect(height < 600 && Math.abs(width / height - 390 / 844) < 0.01 && x > 200, {
        width,
        height,
        x,
      });
      await observe();
      const agreed = await run("form.agree.checked");
      await observe();
      await act({ action: "click", ref: ref('checkbox "Agree"') });
      expect((await run("form.agree.checked")) !== agreed, `a click missed, shown: ${shown}`);
      await observe();
      await act({ action: "click", ref: ref('"Partner name"') });
      expect(/"Partner name".*focused/.test(tree()), `shown: ${shown}\n${tree()}`);
      await run("out.textContent = ''; scrollTo(0, 0)");
      await observe();
      await act({ action: "drag", from: { ref: ref('"Item"') }, to: { ref: ref('"Bin"') } });
      expect(tree().includes("dropped item"), tree());
      await act({ action: "scroll", deltaY: 300 });
      const scrolled = await run("new Promise((r) => setTimeout(() => r(scrollY), 300))");
      expect(Math.round(Number(scrolled)) === 300, scrolled);
      await observe({ image: {} });
      expect(picture(image()).height === 844, "the picture is not the phone");
      await act({ action: "scroll", deltaY: 20000 });
      await observe({ image: {} });
      expect(Number(await run("scrollY")) > 1000, "not at the end");
      await observe({ image: {} });
      expect(
        picture(image()).width === 390 && picture(image()).height === 844,
        "cut off at the end of the page",
      );
      await observe({ image: { area: "page" } });
      expect(picture(image()).width === 390 && picture(image()).height > 3000, "whole page");
      expect((await run("innerWidth + ',' + innerHeight")) === "390,844", page);
      if (!shown) await service.emulate(owner, undefined, undefined, partner());
      await observe();
    });
  await check("a minimized window reports that the page cannot be drawn", async () => {
    await options.shown(true);
    options.window(false);
    const whole = { image: { area: "page" } } as const;
    await rejects(service.observe(owner, undefined, partner(), whole), "unavailable");
    options.window(true);
    await observe(whole);
    expect(picture(image()).height > 3000, "no picture after the window came back");
    await options.shown(false);
    await observe();
  });
  await check("the audit finds what is wrong and measures the load", async () => {
    const { findings, metrics } = await service.audit(owner, undefined, call());
    const rules = (findings as { rule: string }[]).map(({ rule }) => rule);
    for (const rule of ["html-lang", "image-alt", "broken-image", "control-name", "contrast", "h1"])
      expect(rules.includes(rule), findings);
    expect(!rules.includes("viewport") && !rules.includes("title"), rules);
    expect(Number(metrics.firstContentfulPaintMs) > 0, metrics);
  });
  await check("performance recordings can be analyzed", async () => {
    const record = (target: Parameters<BrowserService["record"]>[1]) =>
      service.record(owner, target, partner());
    const analyze = async (id: string, query = {}) =>
      JSON.stringify((await service.analyze(owner, { id, ...query }, partner())).analysis);
    const file = (result: object) => (result as { files: { id: string }[] }).files[0]!.id;
    for (const kind of ["trace", "cpu"] as const) {
      await record({ kind, start: true });
      await rejects(record({ kind, start: true }), "busy");
      await run("busyWork()");
      const text = await analyze(file(await record({ kind, start: false })));
      expect(kind === "cpu" ? text.includes("busyWork") : /"longTasks":[1-9]/.test(text), text);
    }
    const before = file(await record({ kind: "heap" }));
    await run("leak()");
    const after = file(await record({ kind: "heap" }));
    const growth = await analyze(after, { before, limit: 200 });
    expect(growth.includes('"LeakyThing","countDelta":500'), growth.slice(0, 600));
    const found = JSON.parse(await analyze(after, { name: "LeakyThing", limit: 5 })) as {
      objects: { id: number; type: string }[];
    };
    const one = found.objects.find(({ type }) => type === "object");
    expect(one, found);
    expect((await analyze(after, { object: one.id })).includes("retainers"), "object");
  });
  await check("reload without cache, stop loading and show", async () => {
    keep(await service.navigate(owner, { history: "reload", fresh: true }, partner()));
    expect(tree().includes("Attach") && !tree().includes("200"), tree());
    keep(await service.stopLoading(owner, undefined, partner()));
    const before = options.focused();
    await service.show(owner, undefined, partner());
    expect(options.focused() === before + 1, "the window was not told");
  });
  await check("ending control restores the real device and network", async () => {
    await service.emulate(owner, undefined, { device: "iphone", network: "offline" }, partner());
    const { tabId } = (await service.requests(owner, {}, call())) as { tabId: string };
    await service.release(owner);
    const next = { active: () => true };
    keep(await service.observe(next, tabId, partner()));
    const { value } = await service.evaluate(
      next,
      {},
      "const r = await fetch('/api'); return innerWidth + ' ' + r.status",
      partner(),
    );
    expect(value === `${options.area.width} 200`, value);
    await service.release(next);
  });
}
