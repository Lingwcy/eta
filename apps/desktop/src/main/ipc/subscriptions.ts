import type { SnapshotResponse } from "@eta/core/agent/protocol";
import { ipcMain } from "electron";
import type { WebContents } from "electron";
import { encodeIpcSnapshotDelta } from "../../ipc-snapshot-delta.ts";
import type { AgentIpcEvent, IpcSnapshotDelta } from "../../ipc-snapshot-delta.ts";
import { LocalizedError } from "../../shared/i18n/messages.ts";
import type { DesktopApplication } from "../bootstrap.ts";
import { sessionId } from "./validation.ts";

function streamKey(id: string, path: string | undefined): string {
  return path === undefined ? `root:${id}` : `child:${id}\0${path}`;
}

export function createAgentSubscriptions(service: () => Pick<DesktopApplication, "subscribe">) {
  interface Subscriber {
    readonly token: symbol;
    readonly subscriptionId: string;
    readonly stream: Stream;
    revision?: number;
    lastTranscript?: SnapshotResponse["snapshot"]["transcript"];
  }

  interface Stream {
    readonly token: symbol;
    readonly key: string;
    readonly contentsId: number;
    readonly contents: WebContents;
    readonly sessionId: string;
    readonly path: string | undefined;
    readonly subscribers: Map<string, Subscriber>;
    unsubscribe?: () => void;
    lastSnapshot?: SnapshotResponse;
    closed: boolean;
  }

  interface WindowState {
    /** Per-subscriptionId ledger so renderer components can watch/unwatch independently. */
    readonly subscribers: Map<string, Subscriber>;
    /** Coalesced upstream streams keyed by (sessionId, path) within one window. */
    readonly streams: Map<string, Stream>;
  }

  const windows = new Map<number, WindowState>();

  function getWindow(contentsId: number): WindowState {
    let state = windows.get(contentsId);
    if (!state) {
      state = { subscribers: new Map(), streams: new Map() };
      windows.set(contentsId, state);
    }
    return state;
  }

  function cleanupWindowIfEmpty(contentsId: number) {
    const state = windows.get(contentsId);
    if (state && state.subscribers.size === 0 && state.streams.size === 0) {
      windows.delete(contentsId);
    }
  }

  function sendToSubscriber(subscriber: Subscriber, agentEvent: AgentIpcEvent) {
    const { stream } = subscriber;
    const state = windows.get(stream.contentsId);
    if (
      stream.closed ||
      stream.contents.isDestroyed() ||
      state?.subscribers.get(subscriber.subscriptionId)?.token !== subscriber.token
    ) {
      return;
    }
    stream.contents.send("agent:event", {
      sessionId: stream.sessionId,
      subscriptionId: subscriber.subscriptionId,
      event: agentEvent,
    });
  }

  function deliverSnapshot(
    subscriber: Subscriber,
    value: SnapshotResponse,
    sharedDelta?: {
      readonly previousTranscript: SnapshotResponse["snapshot"]["transcript"];
      readonly delta: IpcSnapshotDelta;
    },
  ) {
    if (subscriber.revision === undefined || subscriber.lastTranscript === undefined) {
      subscriber.revision = 0;
      subscriber.lastTranscript = value.snapshot.transcript;
      sendToSubscriber(subscriber, { type: "snapshot", value });
      return;
    }
    const base = subscriber.revision;
    const delta =
      sharedDelta && sharedDelta.previousTranscript === subscriber.lastTranscript
        ? { ...sharedDelta.delta, base, revision: base + 1 }
        : encodeIpcSnapshotDelta(subscriber.lastTranscript, base, value);
    subscriber.revision = delta.revision;
    subscriber.lastTranscript = value.snapshot.transcript;
    sendToSubscriber(subscriber, { type: "snapshot-delta", value: delta });
  }

  function closeStream(stream: Stream) {
    if (stream.closed) return;
    stream.closed = true;
    stream.lastSnapshot = undefined;
    const state = windows.get(stream.contentsId);
    if (state?.streams.get(stream.key)?.token === stream.token) {
      state.streams.delete(stream.key);
    }
    for (const subscriber of stream.subscribers.values()) {
      stream.subscribers.delete(subscriber.subscriptionId);
      if (state?.subscribers.get(subscriber.subscriptionId)?.token === subscriber.token) {
        state.subscribers.delete(subscriber.subscriptionId);
      }
    }
    const unsubscribe = stream.unsubscribe;
    stream.unsubscribe = undefined;
    unsubscribe?.();
    cleanupWindowIfEmpty(stream.contentsId);
  }

  function stopWatching(contentsId: number, subscriptionId: string) {
    const state = windows.get(contentsId);
    const subscriber = state?.subscribers.get(subscriptionId);
    if (!subscriber || !state) return;
    state.subscribers.delete(subscriptionId);
    subscriber.stream.subscribers.delete(subscriptionId);
    if (subscriber.stream.subscribers.size === 0) {
      closeStream(subscriber.stream);
    } else {
      cleanupWindowIfEmpty(contentsId);
    }
  }

  function openStream(
    state: WindowState,
    contents: WebContents,
    id: string,
    path: string | undefined,
    key: string,
  ): Stream {
    const stream: Stream = {
      token: Symbol(),
      key,
      contentsId: contents.id,
      contents,
      sessionId: id,
      path,
      subscribers: new Map(),
      closed: false,
    };
    state.streams.set(key, stream);

    const isCurrentStream = () =>
      !stream.closed &&
      !contents.isDestroyed() &&
      windows.get(contents.id)?.streams.get(key)?.token === stream.token;

    void Promise.resolve()
      .then(() =>
        service().subscribe(
          id,
          (value) => {
            if (!isCurrentStream()) return;
            const previousTranscript = stream.lastSnapshot?.snapshot.transcript;
            stream.lastSnapshot = value;
            const currentSubscribers = Array.from(stream.subscribers.values());
            let sharedDelta:
              | {
                  readonly previousTranscript: SnapshotResponse["snapshot"]["transcript"];
                  readonly delta: IpcSnapshotDelta;
                }
              | undefined;
            if (
              previousTranscript !== undefined &&
              currentSubscribers.some(
                (sub) => sub.revision !== undefined && sub.lastTranscript === previousTranscript,
              )
            ) {
              sharedDelta = {
                previousTranscript,
                delta: encodeIpcSnapshotDelta(previousTranscript, 0, value),
              };
            }
            for (const subscriber of currentSubscribers) {
              deliverSnapshot(subscriber, value, sharedDelta);
            }
          },
          (message) => {
            if (!isCurrentStream()) return;
            for (const subscriber of Array.from(stream.subscribers.values())) {
              sendToSubscriber(subscriber, { type: "error", message });
            }
          },
          path,
        ),
      )
      .then((unsubscribe) => {
        if (!isCurrentStream()) {
          unsubscribe();
          return;
        }
        stream.unsubscribe = unsubscribe;
      })
      .catch((error: unknown) => {
        if (!isCurrentStream()) return;
        const agentEvent: AgentIpcEvent = {
          type: "error",
          message: error instanceof Error ? error.message : String(error),
          ...(error instanceof LocalizedError ? { localization: error.reference } : {}),
        };
        for (const subscriber of Array.from(stream.subscribers.values())) {
          sendToSubscriber(subscriber, agentEvent);
        }
        closeStream(stream);
      });

    return stream;
  }

  ipcMain.on(
    "agent:watch",
    (event, rawId: unknown, rawSubscriptionId: unknown, rawPath?: unknown) => {
      let id: string;
      let subscriptionId: string;
      let path: string | undefined;
      try {
        id = sessionId(rawId);
        subscriptionId = sessionId(rawSubscriptionId);
        if (rawPath !== undefined) path = sessionId(rawPath);
      } catch (error) {
        event.sender.send("agent:event", {
          sessionId: typeof rawId === "string" ? rawId : "",
          subscriptionId: typeof rawSubscriptionId === "string" ? rawSubscriptionId : "",
          event: {
            type: "error",
            message: error instanceof Error ? error.message : String(error),
            ...(error instanceof LocalizedError ? { localization: error.reference } : {}),
          },
        });
        return;
      }
      const contents = event.sender;
      const state = getWindow(contents.id);
      if (state.subscribers.has(subscriptionId)) return;

      const key = streamKey(id, path);
      let stream = state.streams.get(key);
      if (!stream || stream.closed) {
        stream = openStream(state, contents, id, path, key);
      }
      const subscriber: Subscriber = {
        token: Symbol(),
        subscriptionId,
        stream,
      };
      state.subscribers.set(subscriptionId, subscriber);
      stream.subscribers.set(subscriptionId, subscriber);

      // Replay the latest snapshot synchronously so late joiners receive a full baseline
      // before any subsequent upstream snapshot-delta can be emitted on this stream.
      if (stream.lastSnapshot !== undefined) {
        deliverSnapshot(subscriber, stream.lastSnapshot);
      }
    },
  );

  ipcMain.on("agent:unwatch", (event, rawId: unknown) => {
    if (typeof rawId === "string") stopWatching(event.sender.id, rawId);
  });

  const disposeWindow = (contentsId: number) => {
    const state = windows.get(contentsId);
    if (!state) return;
    for (const stream of state.streams.values()) {
      closeStream(stream);
    }
    windows.delete(contentsId);
  };
  const dispose = () => {
    for (const contentsId of windows.keys()) disposeWindow(contentsId);
  };
  return { disposeWindow, dispose };
}
