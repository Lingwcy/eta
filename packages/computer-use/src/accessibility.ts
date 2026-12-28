const position = (line: string) => /^\s*(\[\d+\])/.exec(line)?.[1];

/** Keep the full native map internally; only shorten observations when every changed line is retained. */
export function accessibilityDiff(previous: string, current: string) {
  const lines = current.split("\n");
  const before = new Set(previous.split("\n"));
  const after = new Set(lines);
  const removed = [...before].filter((line) => !after.has(line));
  const added: string[] = [];
  lines.forEach((line, index) => {
    if (before.has(line)) return;
    // Stable indexes do not reveal where a new control sits; name the unchanged line above it.
    const above =
      index > 0 && before.has(lines[index - 1]!) ? position(lines[index - 1]!) : undefined;
    if (above) added.push(`(after ${above})`);
    added.push(line);
  });
  const update = [
    "Accessibility update. Unchanged lines retain their indexes; use this result's NEW frameId for all actions.",
    ...(removed.length ? ["Removed:", ...removed] : []),
    ...(added.length ? ["Added/changed:", ...added] : []),
    ...(!removed.length && !added.length ? ["No accessibility changes."] : []),
  ].join("\n");
  return update.length < current.length ? update : current;
}
