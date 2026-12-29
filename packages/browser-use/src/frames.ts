/** A document inside the page. `session` is set when it runs in another process than the page. */
export interface PageFrame {
  /** `f1` is the page itself. */
  label: string;
  id: string;
  session?: string;
  url: string;
  name: string;
  /** Whether the run may read the site it shows. */
  readable: boolean;
}

interface ChildSession {
  frameId: string;
  parent?: string;
  ready: Promise<unknown>;
}

const contextKey = (frameId: string, session = "") => `${session}|${frameId}`;

/** Follows which cross-site frames have a session, and where scripts of each frame run. */
export class FrameSessions {
  readonly children = new Map<string, ChildSession>();
  private readonly contexts = new Map<string, number>();
  private readonly labels = new Map<string, string>();

  /** `prepare` sets up a session that was just attached. */
  constructor(private readonly prepare: (session: string) => Promise<unknown>) {}

  /** Labels are not reused, so one from an earlier document cannot name another frame. */
  label(frameId: string, main: boolean) {
    if (main) return "f1";
    let label = this.labels.get(frameId);
    if (!label) {
      label = `f${this.labels.size + 2}`;
      this.labels.set(frameId, label);
    }
    return label;
  }

  context(frame: PageFrame) {
    return this.contexts.get(contextKey(frame.id, frame.session));
  }

  sessions(): (string | undefined)[] {
    return [undefined, ...this.children.keys()];
  }

  event(method: string, params: Record<string, unknown>, session?: string) {
    switch (method) {
      case "Target.attachedToTarget": {
        const target = params.targetInfo as { type: string; targetId: string };
        if (target.type !== "iframe") return;
        const id = params.sessionId as string;
        const ready = this.prepare(id);
        ready.catch(() => {});
        this.children.set(id, {
          frameId: target.targetId,
          ...(session ? { parent: session } : {}),
          ready,
        });
        break;
      }
      case "Target.detachedFromTarget": {
        this.children.delete(params.sessionId as string);
        this.forget(params.sessionId as string);
        break;
      }
      case "Runtime.executionContextCreated": {
        const context = params.context as {
          id: number;
          auxData?: { frameId?: string; isDefault?: boolean };
        };
        if (context.auxData?.isDefault && context.auxData.frameId)
          this.contexts.set(contextKey(context.auxData.frameId, session), context.id);
        break;
      }
      case "Runtime.executionContextDestroyed":
        for (const [key, id] of this.contexts)
          if (id === params.executionContextId && key.startsWith(`${session ?? ""}|`))
            this.contexts.delete(key);
        break;
      case "Runtime.executionContextsCleared":
        this.forget(session);
        break;
      default:
    }
  }

  private forget(session = "") {
    for (const key of this.contexts.keys())
      if (key.startsWith(`${session}|`)) this.contexts.delete(key);
  }
}
