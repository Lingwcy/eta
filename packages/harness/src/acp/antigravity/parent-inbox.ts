import { watch, type FSWatcher } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  DecodeError,
  FileTooLargeError,
  NOT_A_REGULAR_FILE_MESSAGE,
  isFileMissing,
  readBoundedUserFile,
  shape,
  text,
} from "./support.ts";
import { isSafeAntigravityConversationId } from "./brain-paths.ts";
import {
  applyAntigravityParentDirective,
  type DirectiveApplyContext,
} from "./child-directive-handler.ts";
import { parseParentMessage, type ParentTranscriptDirective } from "./child-parent-directives.ts";

const messageShape = shape({
  id: text,
  recipient: text,
  sender: text,
  timestamp: text,
  content: text,
});

export function createParentInbox(ctx: DirectiveApplyContext, isParentTurnOpen?: () => boolean) {
  const messages = join(ctx.brainDir, ctx.providerSessionId, ".system_generated", "messages");
  const pending = join(messages, "undelivered");
  let watcher: FSWatcher | undefined;
  let dirty = true;
  let seen = new Set<string>();
  const interrupted = () => ctx.isDisposed() || ctx.isPaused() || isParentTurnOpen?.();

  function close(): void {
    watcher?.close();
    watcher = undefined;
    dirty = true;
    seen.clear();
  }

  // agy creates the inbox lazily. Watch its nearest existing ancestor before taking the snapshot.
  function attach(): void {
    dirty = false;
    for (const path of [dirname(messages), messages, pending]) {
      try {
        const target = path === messages ? "undelivered" : "messages";
        const next = watch(path, { persistent: false }, (_, file) => {
          if (!file || path === pending || file === target) {
            dirty = true;
          }
        });
        next.on("error", () => {
          next.close();
          if (watcher === next) {
            watcher = undefined;
          }
        });
        watcher?.close();
        watcher = next;
      } catch (error) {
        if (!isFileMissing(error)) {
          watcher?.close();
          watcher = undefined;
        }
        break;
      }
    }
  }

  async function reconcile(): Promise<void> {
    if (isParentTurnOpen?.() || !ctx.roster.hasChildInState("subagent", "working")) {
      return close();
    }
    if (dirty) {
      attach();
    } else if (watcher) {
      return;
    }
    let ids: string[];
    try {
      ids = await readdir(pending);
    } catch (error) {
      if (!isFileMissing(error)) {
        dirty = true;
      }
      return;
    }
    const handled = new Set(ids);
    const notices: { directive: ParentTranscriptDirective; time: number }[] = [];
    for (const id of ids) {
      if (interrupted()) {
        return close();
      }
      if (seen.has(id) || !isSafeAntigravityConversationId(id)) {
        continue;
      }
      try {
        const bytes = await readBoundedUserFile(join(messages, `${id}.json`));
        const message = bytes && messageShape(JSON.parse(bytes.toString("utf8")));
        if (!message || message.id !== id || message.recipient !== ctx.providerSessionId) {
          continue;
        }
        const [directive] = parseParentMessage({ sender: message.sender, body: message.content });
        const time = Date.parse(message.timestamp);
        if (directive && Number.isFinite(time)) {
          notices.push({ directive, time });
        }
      } catch (error) {
        if (
          error instanceof SyntaxError ||
          error instanceof DecodeError ||
          error instanceof FileTooLargeError ||
          (error instanceof Error && error.message === NOT_A_REGULAR_FILE_MESSAGE)
        ) {
          continue;
        }
        handled.delete(id);
        dirty = true;
      }
    }
    for (const { directive, time } of notices.sort((a, b) => a.time - b.time)) {
      if (interrupted()) {
        return close();
      }
      if ("id" in directive && (ctx.roster.get(directive.id)?.workStartedAt ?? 0) > time) {
        continue;
      }
      await applyAntigravityParentDirective(ctx, directive, time);
    }
    if (!interrupted()) {
      seen = handled;
    }
  }

  return { reconcile, close };
}
