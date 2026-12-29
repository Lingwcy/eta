/*
 * Ported from OpenCode's trace, CPU profile and heap snapshot analyzers
 * (packages/desktop/crates/browser-pane/src/tools/profiling.rs, https://github.com/anomalyco/opencode).
 *
 * MIT License. Copyright (c) 2025 opencode
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
 * associated documentation files (the "Software"), to deal in the Software without restriction,
 * including without limitation the rights to use, copy, modify, merge, publish, distribute,
 * sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or
 * substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
 * NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
 * OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
import { BrowserError } from "./protocol.ts";

const NAME_LIMIT = 200;
const clip = (value: string, limit = NAME_LIMIT) =>
  value.length > limit ? `${value.slice(0, limit)}…` : value;
const round = (value: number) => Math.round(value * 100) / 100;
const invalid = (message: string) => new BrowserError("invalid_input", message);

export interface TraceEvent {
  name?: string;
  ph?: string;
  dur?: number;
  pid?: number;
}

export function analyzeTrace(events: readonly TraceEvent[], limit: number) {
  const totals = new Map<string, { count: number; totalMs: number; maxMs: number }>();
  const longTasks: number[] = [];
  for (const { ph, name, dur } of events) {
    if (ph !== "X" || !name || !Number.isFinite(dur)) continue;
    const ms = dur! / 1000;
    const entry = totals.get(name) ?? { count: 0, totalMs: 0, maxMs: 0 };
    entry.count++;
    entry.totalMs += ms;
    entry.maxMs = Math.max(entry.maxMs, ms);
    totals.set(name, entry);
    if ((name === "RunTask" || name === "ThreadControllerImpl::RunTask") && ms > 50)
      longTasks.push(ms);
  }
  return {
    recordedEvents: events.length,
    longTasks: longTasks.length,
    longestTaskMs: round(longTasks.reduce((max, ms) => Math.max(max, ms), 0)),
    blockingMs: round(longTasks.reduce((sum, ms) => sum + ms - 50, 0)),
    events: [...totals]
      .map(([name, { count, totalMs, maxMs }]) => ({
        name: clip(name),
        count,
        totalMs: round(totalMs),
        maxMs: round(maxMs),
      }))
      .sort((a, b) => b.totalMs - a.totalMs || a.name.localeCompare(b.name))
      .slice(0, limit),
    note: "Event durations nest and overlap; do not add them up.",
  };
}

interface CpuProfile {
  startTime: number;
  endTime: number;
  nodes: {
    id: number;
    callFrame: { functionName: string; url: string; lineNumber: number };
  }[];
  samples?: number[];
  timeDeltas?: number[];
}

export function analyzeCpu(profile: CpuProfile, limit: number) {
  if (!Array.isArray(profile?.nodes) || !Number.isFinite(profile.startTime))
    throw invalid("该文件不是 CPU 性能记录");
  const selfMs = new Map<number, number>();
  profile.samples?.forEach((node, index) => {
    selfMs.set(node, (selfMs.get(node) ?? 0) + (profile.timeDeltas?.[index] ?? 0) / 1000);
  });
  return {
    durationMs: round(Math.max(0, (profile.endTime - profile.startTime) / 1000)),
    functions: profile.nodes
      .map(({ id, callFrame }) => ({
        name: clip(callFrame.functionName || "(anonymous)"),
        url: clip(callFrame.url, 500),
        line: callFrame.lineNumber + 1,
        selfMs: round(selfMs.get(id) ?? 0),
      }))
      .filter((entry) => entry.selfMs > 0)
      .sort((a, b) => b.selfMs - a.selfMs || a.name.localeCompare(b.name))
      .slice(0, limit),
    note: "Self time is sampled, not measured exactly.",
  };
}

interface HeapFile {
  snapshot: {
    meta: {
      node_fields: string[];
      node_types: (string[] | string)[];
      edge_fields: string[];
      edge_types: (string[] | string)[];
    };
  };
  nodes: number[];
  edges: number[];
  strings: string[];
}
type ClassTotal = { count: number; bytes: number };

export class HeapSnapshot {
  private readonly width: number;
  private readonly edgeWidth: number;
  private readonly node: { type: number; name: number; id: number; size: number; edges: number };
  private readonly edge: { type: number; name: number; to: number };
  private readonly classes = new Map<string, ClassTotal>();
  private bytes = 0;

  constructor(private readonly file: HeapFile) {
    const meta = file?.snapshot?.meta;
    if (!meta || !Array.isArray(file.nodes) || !Array.isArray(file.edges))
      throw invalid("该文件不是完整的内存快照");
    const node = (name: string) => meta.node_fields.indexOf(name);
    const edge = (name: string) => meta.edge_fields.indexOf(name);
    this.width = meta.node_fields.length;
    this.edgeWidth = meta.edge_fields.length;
    this.node = {
      type: node("type"),
      name: node("name"),
      id: node("id"),
      size: node("self_size"),
      edges: node("edge_count"),
    };
    this.edge = { type: edge("type"), name: edge("name_or_index"), to: edge("to_node") };
    if ([...Object.values(this.node), ...Object.values(this.edge)].some((index) => index < 0))
      throw invalid("内存快照的格式不受支持");
    for (let offset = 0; offset < file.nodes.length; offset += this.width) {
      const name = this.name(offset);
      const size = file.nodes[offset + this.node.size]!;
      const total = this.classes.get(name) ?? { count: 0, bytes: 0 };
      total.count++;
      total.bytes += size;
      this.classes.set(name, total);
      this.bytes += size;
    }
  }

  private name(offset: number) {
    return clip(this.file.strings[this.file.nodes[offset + this.node.name]!] ?? "");
  }

  private describe(offset: number) {
    const { nodes, snapshot } = this.file;
    return {
      id: nodes[offset + this.node.id]!,
      name: this.name(offset),
      type: snapshot.meta.node_types[this.node.type]?.[nodes[offset + this.node.type]!] ?? "",
      selfBytes: nodes[offset + this.node.size]!,
    };
  }

  summary(limit: number) {
    return {
      objects: this.file.nodes.length / this.width,
      selfBytes: this.bytes,
      classes: [...this.classes]
        .map(([name, total]) => ({ name, ...total }))
        .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
        .slice(0, limit),
      note: "Bytes are shallow sizes. One snapshot does not prove a leak.",
    };
  }

  query(wanted: string, limit: number) {
    const needle = wanted.toLowerCase();
    const found: number[] = [];
    for (let offset = 0; offset < this.file.nodes.length; offset += this.width)
      if (this.name(offset).toLowerCase().includes(needle)) found.push(offset);
    const size = (offset: number) => this.file.nodes[offset + this.node.size]!;
    return {
      total: found.length,
      objects: found
        .sort((a, b) => size(b) - size(a) || a - b)
        .slice(0, limit)
        .map((offset) => this.describe(offset)),
    };
  }

  object(id: number, limit: number) {
    const { nodes, edges, strings, snapshot } = this.file;
    let target = -1;
    for (let offset = 0; offset < nodes.length && target < 0; offset += this.width)
      if (nodes[offset + this.node.id] === id) target = offset;
    if (target < 0) throw invalid(`快照中没有对象 ${id}，请先按名称查询`);
    type Link = { name: string; object: ReturnType<HeapSnapshot["describe"]> };
    const references: Link[] = [];
    const retainers: Link[] = [];
    let truncated = false;
    let position = 0;
    for (let offset = 0; offset < nodes.length; offset += this.width)
      for (let left = nodes[offset + this.node.edges]!; left > 0; left--) {
        const to = edges[position + this.edge.to]!;
        if (offset === target || to === target) {
          const type =
            snapshot.meta.edge_types[this.edge.type]?.[edges[position + this.edge.type]!];
          const raw = edges[position + this.edge.name]!;
          const name =
            type === "element" || type === "hidden" ? String(raw) : clip(strings[raw] ?? "");
          const add = (list: Link[], other: number) => {
            if (list.length < limit) list.push({ name, object: this.describe(other) });
            else truncated = true;
          };
          if (offset === target) add(references, to);
          if (to === target && type !== "weak") add(retainers, offset);
        }
        position += this.edgeWidth;
      }
    return { object: this.describe(target), references, retainers, truncated };
  }

  /** Growth since an earlier snapshot, by class. */
  since(before: HeapSnapshot, limit: number) {
    const none: ClassTotal = { count: 0, bytes: 0 };
    return {
      bytesDelta: this.bytes - before.bytes,
      classes: [...new Set([...this.classes.keys(), ...before.classes.keys()])]
        .map((name) => {
          const now = this.classes.get(name) ?? none;
          const then = before.classes.get(name) ?? none;
          return { name, countDelta: now.count - then.count, bytesDelta: now.bytes - then.bytes };
        })
        .filter(({ countDelta, bytesDelta }) => countDelta || bytesDelta)
        .sort((a, b) => b.bytesDelta - a.bytesDelta || a.name.localeCompare(b.name))
        .slice(0, limit),
      note: "Growth between two snapshots is not proof of a leak.",
    };
  }
}
