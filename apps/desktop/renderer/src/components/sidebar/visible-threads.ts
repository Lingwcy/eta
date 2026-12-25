const collapsedCount = 5;

/** A collapsed list keeps the open chat in view even when it is older than the first few. */
export function visibleThreads<Thread extends { id: string }>(
  threads: readonly Thread[],
  { expanded, threadId }: { expanded: boolean; threadId: string | null },
): readonly Thread[] {
  if (expanded || threads.length <= collapsedCount) return threads;
  return threads.filter((thread, index) => index < collapsedCount || thread.id === threadId);
}
