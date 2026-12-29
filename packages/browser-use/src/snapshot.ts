export interface AxValue {
  value?: unknown;
}
/** The parts of CDP `Accessibility.AXNode` the snapshot reads. */
export interface AxNode {
  nodeId: string;
  ignored: boolean;
  role?: AxValue;
  name?: AxValue;
  value?: AxValue;
  description?: AxValue;
  properties?: { name: string; value: AxValue }[];
  childIds?: string[];
  parentId?: string;
  backendDOMNodeId?: number;
}

const INTERACTIVE = new Set([
  "button",
  "checkbox",
  "combobox",
  "gridcell",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "scrollbar",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
  "ColorWell",
  "Date",
  "DateTime",
  "InputTime",
  "DisclosureTriangle",
]);
/** Layout-only roles: their children are shown in their place. */
const TRANSPARENT = new Set(["none", "presentation", "generic", "InlineTextBox", "LayoutTable"]);
const STATES = ["disabled", "expanded", "selected", "required", "readonly", "focused"];
const MAX_NAME = 300;
const MAX_DEPTH = 40;

const clean = (value: unknown) =>
  (typeof value === "string"
    ? value
    : typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : ""
  )
    .replace(/\s+/g, " ")
    .trim();
const clip = (text: string, limit = MAX_NAME) =>
  text.length > limit ? `${text.slice(0, limit)}…` : text;

/** A DOM node. Node numbers are only unique within a process, hence the session of its frame. */
export interface NodeRef {
  id: number;
  session?: string;
}
const nodeKey = ({ id, session = "" }: NodeRef) => `${session}:${id}`;

/** Assigns `e1`, `e2`, … to DOM nodes. A node keeps its ref for as long as its document lives. */
export class BrowserRefs {
  private readonly byNode = new Map<string, string>();
  private readonly byRef = new Map<string, NodeRef>();
  private next = 1;

  assign(node: NodeRef) {
    const key = nodeKey(node);
    let ref = this.byNode.get(key);
    if (!ref) {
      ref = `e${this.next++}`;
      this.byNode.set(key, ref);
      this.byRef.set(ref, node);
    }
    return ref;
  }

  node(ref: string) {
    return this.byRef.get(ref);
  }

  /** Numbers are not reused, so a ref from the previous document cannot select a new control. */
  clear() {
    this.byNode.clear();
    this.byRef.clear();
  }
}

export interface SnapshotFrame {
  /** Heading of an embedded frame; the main frame has none. */
  title?: string;
  session?: string;
  nodes: readonly AxNode[];
  /** Elements that react to clicks without exposing a role, common in code under development. */
  clickable?: ReadonlySet<number>;
}
export interface SnapshotOptions {
  maxChars: number;
  /** Start at this element instead of the document. */
  root?: NodeRef;
  interactive?: boolean;
  depth?: number;
  find?: string;
}
type Line = { depth: number; text: string };

/** Lines containing the text, each with the lines it is nested in. */
function matching(lines: readonly Line[], wanted: string): Line[] {
  const needle = wanted.toLowerCase().replace(/\s+/g, " ").trim();
  const keep = new Set<number>();
  const parents: number[] = [];
  lines.forEach(({ depth, text }, index) => {
    parents.length = Math.min(parents.length, depth);
    // Compared without the escapes that quoting added.
    if (
      text
        .replace(/\\(["\\])/g, "$1")
        .toLowerCase()
        .includes(needle)
    )
      for (const kept of [...parents, index]) if (kept !== undefined) keep.add(kept);
    parents[depth] = index;
  });
  return lines.filter((_line, index) => keep.has(index));
}

/** Render accessibility trees as indented lines. */
export function renderSnapshot(
  frames: readonly SnapshotFrame[],
  refs: BrowserRefs,
  options: SnapshotOptions,
): { text: string; truncated: boolean } {
  const found: Line[] = [];
  const { root: wanted, interactive: onlyInteractive, depth: maxDepth = Infinity } = options;
  // A search reads the whole page; only its result has to fit.
  const limit = options.find ? Math.max(options.maxChars, 2_000_000) : options.maxChars;
  let size = 0;
  let truncated = false;
  const push = (depth: number, text: string) => {
    if (truncated) return;
    size += text.length + 2 * Math.min(depth, MAX_DEPTH) + 1;
    if (size > limit) truncated = true;
    else found.push({ depth: Math.min(depth, MAX_DEPTH), text });
  };
  for (const frame of frames) {
    const { session, clickable: reacting } = frame;
    const byId = new Map(frame.nodes.map((node) => [node.nodeId, node]));
    const textOf = (node: AxNode, limit: number): string => {
      let text = "";
      const pending = [node];
      while (pending.length && text.length < limit) {
        const current = pending.pop()!;
        if (current.role?.value === "StaticText") text += ` ${clean(current.name?.value)}`;
        else
          for (const id of current.childIds?.toReversed() ?? []) {
            const child = byId.get(id);
            if (child) pending.push(child);
          }
      }
      return clip(clean(text), limit);
    };
    const root = wanted
      ? frame.session === wanted.session &&
        frame.nodes.find((node) => node.backendDOMNodeId === wanted.id)
      : frame.nodes.find((node) => !node.parentId);
    if (!root && wanted) continue;
    let base = 0;
    if (frame.title !== undefined && !wanted) {
      push(0, `- iframe ${frame.title}`);
      base = 1;
    }
    if (!root) continue;
    // An explicit stack: generated pages can nest deeper than the JavaScript call stack allows.
    const stack: { node: AxNode; depth: number; parentName: string }[] = [
      { node: root, depth: base, parentName: "" },
    ];
    const visited = new Set<string>();
    while (stack.length && !truncated) {
      const { node, depth, parentName } = stack.pop()!;
      if (visited.has(node.nodeId)) continue;
      visited.add(node.nodeId);
      const role = clean(node.role?.value);
      const backend = node.backendDOMNodeId;
      const clickable = backend !== undefined && Boolean(reacting?.has(backend));
      let name = clip(clean(node.name?.value));
      let childDepth = depth;
      let childName = parentName;
      if (role === "StaticText") {
        // A control's own label repeats as its text child.
        if (name && !parentName.includes(name) && !onlyInteractive)
          push(depth, `- text ${JSON.stringify(name)}`);
        continue;
      }
      const transparent = node.ignored || TRANSPARENT.has(role) || role === "RootWebArea";
      const interactive = !node.ignored && INTERACTIVE.has(role);
      const value = clip(clean(node.value?.value));
      const properties = new Map(
        node.properties?.map((property) => [property.name, property.value.value]),
      );
      if (clickable && !interactive) name ||= textOf(node, 80);
      const shown =
        interactive ||
        clickable ||
        (!onlyInteractive &&
          !transparent &&
          // Unnamed structure adds depth without information.
          (name || value || role === "image" || role === "dialog"));
      if (shown) {
        const states = STATES.filter((state) => {
          const current = properties.get(state);
          return state === "expanded" ? current !== undefined : current === true;
        }).map((state) =>
          state === "expanded" ? (properties.get(state) ? "expanded" : "collapsed") : state,
        );
        const checked = properties.get("checked") ?? properties.get("pressed");
        const level = role === "heading" ? properties.get("level") : undefined;
        push(
          depth,
          [
            `- ${transparent ? "clickable" : role}`,
            ...(name ? [JSON.stringify(name)] : []),
            ...(backend !== undefined && (interactive || clickable)
              ? [`[${refs.assign({ id: backend, ...(session ? { session } : {}) })}]`]
              : []),
            ...(value && value !== name ? [`value=${JSON.stringify(value)}`] : []),
            ...(checked === undefined ? [] : [`checked=${clean(checked)}`]),
            ...(level === undefined ? [] : [`level=${clean(level)}`]),
            ...states,
          ].join(" "),
        );
        childDepth = depth + 1;
        childName = `${name} ${value}`;
      }
      if (childDepth - base >= maxDepth) continue;
      for (const id of node.childIds?.toReversed() ?? []) {
        const child = byId.get(id);
        if (child) stack.push({ node: child, depth: childDepth, parentName: childName });
      }
    }
  }
  let lines = found;
  if (options.find) {
    lines = matching(found, options.find);
    let used = 0;
    const end = lines.findIndex(
      ({ depth, text }) => (used += text.length + 2 * depth + 1) > options.maxChars,
    );
    if (end >= 0) {
      lines = lines.slice(0, end);
      truncated = true;
    }
  }
  return {
    text: lines.map(({ depth, text }) => `${"  ".repeat(depth)}${text}`).join("\n"),
    truncated,
  };
}

/**
 * Changed lines with the unchanged line above each group, or undefined when that is not
 * meaningfully shorter than the tree itself.
 */
export function snapshotUpdate(previous: string, current: string): string | undefined {
  const before = previous.split("\n");
  const after = current.split("\n");
  const count = (lines: readonly string[]) => {
    const counts = new Map<string, number>();
    for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
    return counts;
  };
  // Repeated lines (rows of a table) are compared by how often they occur.
  const kept = count(before);
  const added: string[] = [];
  let above: string | undefined;
  for (const line of after) {
    const available = kept.get(line) ?? 0;
    if (available) {
      kept.set(line, available - 1);
      above = line;
      continue;
    }
    if (above !== undefined) added.push(`(after ${above.trim()})`);
    above = undefined;
    added.push(line);
  }
  const removed = [...kept].flatMap(([line, times]) => Array<string>(times).fill(line));
  // Sorting a list changes no line at all; a line-based update would hide it.
  const without = (lines: readonly string[], excluded: readonly string[]) => {
    const drop = count(excluded);
    return lines
      .filter((line) => {
        const times = drop.get(line) ?? 0;
        if (times) drop.set(line, times - 1);
        return !times;
      })
      .join("\n");
  };
  const inserted = added.filter((line) => !line.startsWith("(after "));
  if (without(before, removed) !== without(after, inserted)) return undefined;
  const text = [
    ...(removed.length ? ["Removed:", ...removed] : []),
    ...(added.length ? ["Added or changed:", ...added] : []),
    ...(!removed.length && !added.length ? ["No visible changes."] : []),
  ].join("\n");
  return text.length < current.length / 2 ? text : undefined;
}
