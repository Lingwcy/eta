const collapsedCount = 5;

/** A collapsed list keeps the open chat and any pinned chats in view above the fold. */
export function visibleThreads<Thread extends { id: string }>(
  threads: readonly Thread[],
  {
    expanded,
    threadId,
    pinnedThreadIds,
  }: {
    expanded: boolean;
    threadId: string | null;
    pinnedThreadIds?: ReadonlySet<string>;
  },
): readonly Thread[] {
  if (expanded || threads.length <= collapsedCount) return threads;
  return threads.filter(
    (thread, index) =>
      index < collapsedCount || thread.id === threadId || pinnedThreadIds?.has(thread.id),
  );
}
