import { mkdirSync, mkdtempSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { analyzeCpu, analyzeTrace, HeapSnapshot } from "./analysis.ts";
import type { TraceEvent } from "./analysis.ts";
import { BrowserError } from "./protocol.ts";
import type { BrowserDownload, BrowserFile, BrowserFileKind } from "./protocol.ts";

/** A forgotten recording slows the page and grows; it is finished after this time. */
const RECORDING_LIMIT_MS = 30_000;
const TRACE_EVENTS = 400_000;
/** Snapshots are parsed in the host's process. */
const HEAP_BYTES = 150_000_000;
const TRACE_CATEGORIES = [
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "blink.user_timing",
  "loading",
  "v8.execute",
];

const EXTENSIONS = { trace: "trace.json", cpu: "profile.cpuprofile", heap: "memory.heapsnapshot" };
type Recorded = keyof typeof EXTENSIONS;
type Send = <T = Record<string, unknown>>(
  method: string,
  params?: Record<string, unknown>,
) => Promise<T>;

export interface AnalysisQuery {
  /** Heap: objects whose name contains this. */
  name?: string;
  /** Heap: one object by its id. */
  object?: number;
  /** Heap: the id of an earlier snapshot to compare with. */
  before?: string;
  limit?: number;
}

/** Files that came out of a page: downloads and performance recordings. */
export class PageFiles {
  readonly all: BrowserFile[] = [];
  /** Undefined while the host has nowhere to keep files. */
  constructor(private readonly directory: () => string | undefined) {}

  add(kind: BrowserFileKind, name: string): BrowserFile | undefined {
    const directory = this.directory();
    if (!directory) return undefined;
    const id = `d${this.all.length + 1}`;
    // The site chose this name.
    const safe = name
      .replace(/[^\p{L}\p{N}._ ()-]/gu, "_")
      .replace(/^\.+/, "_")
      .slice(-120);
    mkdirSync(directory, { recursive: true });
    // Commands of the run can write here; an unpredictable folder cannot be prepared as a link.
    const folder = mkdtempSync(join(directory, `${kind}-${id}-`));
    const file: BrowserFile = {
      id,
      kind,
      name: safe || "file",
      state: "pending",
      bytes: 0,
      path: join(folder, safe || "file"),
    };
    this.all.push(file);
    return file;
  }

  /** Where to save a download, or undefined to let the host ask the user. */
  download({ name, finished }: BrowserDownload, changed: () => void) {
    const file = this.add("download", name);
    if (!file) return undefined;
    void finished.then(
      ({ completed, bytes }) => {
        file.state = completed ? "completed" : "failed";
        file.bytes = bytes;
        changed();
      },
      () => {
        file.state = "failed";
        changed();
      },
    );
    return file.path;
  }

  async write(kind: Recorded, content: string) {
    const file = this.add(kind, EXTENSIONS[kind]);
    if (!file) throw new BrowserError("unavailable", "没有可以保存文件的目录");
    try {
      await writeFile(file.path, content);
    } catch (error) {
      file.state = "failed";
      throw error;
    }
    file.state = "completed";
    file.bytes = Buffer.byteLength(content);
    return file;
  }

  find(id: string) {
    const file = this.all.find((entry) => entry.id === id);
    if (!file) throw new BrowserError("invalid_input", `没有文件 ${id}，请用 files 查看`);
    return file;
  }

  async analyze(id: string, query: AnalysisQuery) {
    const { limit = 20 } = query;
    const read = async (entry: BrowserFile) => {
      if ((await stat(entry.path)).size > HEAP_BYTES * 1.1)
        throw new BrowserError("invalid_input", "文件太大，无法在应用内分析");
      return JSON.parse(await readFile(entry.path, "utf8")) as never;
    };
    const file = this.find(id);
    if (file.state !== "completed") throw new BrowserError("invalid_input", "该文件还没有完成");
    switch (file.kind) {
      case "download":
        throw new BrowserError("invalid_input", "只能分析 record 产生的性能文件");
      case "trace":
        return analyzeTrace(
          ((await read(file)) as { traceEvents: TraceEvent[] }).traceEvents,
          limit,
        );
      case "cpu":
        return analyzeCpu(await read(file), limit);
      case "heap": {
        if (query.before !== undefined) {
          const earlier = this.find(query.before);
          if (earlier.kind !== "heap")
            throw new BrowserError("invalid_input", "before 必须是另一份内存快照");
          const before = new HeapSnapshot(await read(earlier));
          return new HeapSnapshot(await read(file)).since(before, limit);
        }
        const heap = new HeapSnapshot(await read(file));
        if (query.object !== undefined) return heap.object(query.object, limit);
        return query.name === undefined ? heap.summary(limit) : heap.query(query.name, limit);
      }
    }
  }
}

/** Performance recordings of one page. */
export class Recorder {
  private running?: { kind: "trace" | "cpu"; finish: () => Promise<BrowserFile> };
  private events: TraceEvent[] = [];
  private flushed?: () => void;
  private chunks?: string[];
  private size = 0;

  constructor(
    private readonly send: Send,
    private readonly files: PageFiles,
    private readonly processId: () => number,
  ) {}

  event(method: string, params: Record<string, unknown>) {
    if (method === "Tracing.dataCollected") {
      // Tracing covers the whole application; only the page's own process is kept.
      const process = this.processId();
      for (const event of params.value as TraceEvent[])
        if (event.pid === process && this.events.length < TRACE_EVENTS) this.events.push(event);
    } else if (method === "Tracing.tracingComplete") this.flushed?.();
    else if (method === "HeapProfiler.addHeapSnapshotChunk" && this.chunks) {
      const chunk = params.chunk as string;
      this.size += chunk.length;
      if (this.size > HEAP_BYTES) this.chunks.length = 0;
      else this.chunks.push(chunk);
    }
  }

  async start(kind: "trace" | "cpu") {
    if (this.running) throw new BrowserError("busy", `正在录制 ${this.running.kind}，请先停止`);
    if (kind === "trace") {
      this.events = [];
      await this.send("Tracing.start", {
        transferMode: "ReportEvents",
        traceConfig: { includedCategories: TRACE_CATEGORIES },
      }).catch((error: unknown) => {
        throw new BrowserError("busy", "另一个标签页正在录制性能追踪", { cause: error });
      });
    } else {
      await this.send("Profiler.enable");
      await this.send("Profiler.start");
    }
    let result: Promise<BrowserFile> | undefined;
    const finish = () => {
      clearTimeout(timer);
      return (result ??= kind === "trace" ? this.finishTrace() : this.finishCpu());
    };
    const timer = setTimeout(() => void finish().catch(() => {}), RECORDING_LIMIT_MS);
    timer.unref?.();
    this.running = { kind, finish };
  }

  async stop(kind: "trace" | "cpu") {
    const { running } = this;
    if (running?.kind !== kind)
      throw new BrowserError("invalid_input", `没有正在进行的 ${kind} 录制，请先开始`);
    this.running = undefined;
    return running.finish();
  }

  async heap() {
    if (this.chunks) throw new BrowserError("busy", "正在生成内存快照");
    this.chunks = [];
    this.size = 0;
    try {
      // Otherwise the snapshot counts what is only waiting to be freed.
      await this.send("HeapProfiler.collectGarbage");
      await this.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
      if (this.size > HEAP_BYTES)
        throw new BrowserError("unavailable", "页面占用的内存太大，无法生成快照");
      return await this.files.write("heap", this.chunks.join(""));
    } finally {
      this.chunks = undefined;
    }
  }

  private async finishTrace() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flushed = new Promise<boolean>((resolve) => {
      this.flushed = () => resolve(true);
      timer = setTimeout(() => resolve(false), 10_000);
    });
    try {
      await this.send("Tracing.end");
      if (!(await flushed)) throw new BrowserError("timeout", "性能追踪没有完整结束，请重试");
      return await this.files.write("trace", JSON.stringify({ traceEvents: this.events }));
    } finally {
      clearTimeout(timer);
      this.flushed = undefined;
      this.events = [];
    }
  }

  private async finishCpu() {
    const { profile } = await this.send<{ profile: unknown }>("Profiler.stop");
    await this.send("Profiler.disable");
    return this.files.write("cpu", JSON.stringify(profile));
  }

  /** A trace outlives the connection that started it unless it is ended. */
  dispose() {
    if (this.running?.kind === "trace") this.send("Tracing.end").catch(() => {});
    this.running = undefined;
  }
}
