import { useCallback, useEffect, useRef, useState } from "react";
import type {
  SshAuthPrompt,
  SshBinding,
  SshConnectState,
  SshProbeErrorCode,
} from "@eta/core/shared/ssh";
import { t } from "@/i18n";

const POLL_INTERVAL_MS = 120;

export type SshConnectionView =
  | { readonly status: "idle" }
  | { readonly status: "connecting"; readonly sessionId?: string }
  | {
      readonly status: "prompt";
      readonly sessionId: string;
      readonly prompt: SshAuthPrompt;
      readonly submitting?: boolean;
    }
  | {
      readonly status: "connected";
      readonly latencyMs: number;
      readonly homeDir?: string;
      readonly cwd?: string;
      readonly connectedTick: number;
    }
  | {
      readonly status: "failed";
      readonly error: string;
      readonly errorCode?: SshProbeErrorCode;
    };

/** Stable host identity excluding `remoteCwd` so changing folders does not re-probe the host. */
export function sshHostKey(binding: SshBinding | undefined): string | undefined {
  if (!binding) return undefined;
  return JSON.stringify([
    binding.target,
    binding.host ?? "",
    binding.user ?? "",
    binding.port ?? 22,
    binding.identityFile ?? "",
    binding.proxyJump ?? "",
    binding.configFile ?? "",
  ]);
}

export function useSshConnection(enabled: boolean, binding: SshBinding | undefined) {
  const [view, setView] = useState<SshConnectionView>({ status: "idle" });
  const runIdRef = useRef(0);
  const activeSessionRef = useRef<string | undefined>(undefined);
  const activePromptIdRef = useRef<string | undefined>(undefined);
  const bindingRef = useRef<SshBinding | undefined>(binding);
  bindingRef.current = binding;

  const cancelActiveSession = useCallback(() => {
    const activeId = activeSessionRef.current;
    activeSessionRef.current = undefined;
    activePromptIdRef.current = undefined;
    if (activeId) {
      void window.eta.sshConnectCancel(activeId).catch(() => {});
    }
  }, []);

  const startConnection = useCallback(
    (target: SshBinding) => {
      const runId = ++runIdRef.current;
      cancelActiveSession();
      setView({ status: "connecting" });

      void (async () => {
        let initial: SshConnectState;
        try {
          initial = await window.eta.sshConnectStart(target);
        } catch (cause) {
          if (runIdRef.current !== runId) return;
          setView({
            status: "failed",
            error: cause instanceof Error ? cause.message : String(cause),
          });
          return;
        }

        if (runIdRef.current !== runId) {
          void window.eta.sshConnectCancel(initial.id).catch(() => {});
          return;
        }

        const sessionId = initial.id;
        activeSessionRef.current = sessionId;

        const applyState = (state: SshConnectState): boolean => {
          if (state.status === "connected") {
            if (activeSessionRef.current === sessionId) activeSessionRef.current = undefined;
            setView((previous) => ({
              status: "connected",
              latencyMs: state.result.latencyMs,
              ...(state.result.homeDir ? { homeDir: state.result.homeDir } : {}),
              ...(state.result.cwd ? { cwd: state.result.cwd } : {}),
              connectedTick: previous.status === "connected" ? previous.connectedTick + 1 : 1,
            }));
            return true;
          }
          if (state.status === "failed") {
            if (activeSessionRef.current === sessionId) activeSessionRef.current = undefined;
            setView({
              status: "failed",
              error: state.error,
              ...(state.errorCode ? { errorCode: state.errorCode } : {}),
            });
            return true;
          }
          if (state.status === "cancelled") {
            if (activeSessionRef.current === sessionId) activeSessionRef.current = undefined;
            setView({
              status: "failed",
              error: t("chat:sshAuth.cancelled"),
            });
            return true;
          }
          if (state.status === "prompt") {
            activePromptIdRef.current = state.prompt.id;
            setView((previous) =>
              previous.status === "prompt" &&
              previous.sessionId === sessionId &&
              previous.prompt.id === state.prompt.id
                ? previous
                : { status: "prompt", sessionId, prompt: state.prompt },
            );
            return false;
          }
          activePromptIdRef.current = undefined;
          setView((previous) =>
            previous.status === "connecting" && previous.sessionId === sessionId
              ? previous
              : { status: "connecting", sessionId },
          );
          return false;
        };

        if (applyState(initial)) return;

        while (runIdRef.current === runId) {
          await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
          if (runIdRef.current !== runId) return;
          try {
            const next = await window.eta.sshConnectState(sessionId);
            if (runIdRef.current !== runId) return;
            if (!next) {
              if (activeSessionRef.current === sessionId) activeSessionRef.current = undefined;
              setView({ status: "failed", error: t("chat:sshAuth.cancelled") });
              return;
            }
            if (applyState(next)) return;
          } catch (cause) {
            if (runIdRef.current !== runId) return;
            if (activeSessionRef.current === sessionId) activeSessionRef.current = undefined;
            setView({
              status: "failed",
              error: cause instanceof Error ? cause.message : String(cause),
            });
            return;
          }
        }
      })();
    },
    [cancelActiveSession],
  );

  const hostKey = enabled ? sshHostKey(binding) : undefined;

  useEffect(() => {
    if (!hostKey || !bindingRef.current) {
      runIdRef.current++;
      cancelActiveSession();
      setView({ status: "idle" });
      return;
    }
    startConnection(bindingRef.current);
    return () => {
      runIdRef.current++;
      cancelActiveSession();
    };
  }, [hostKey, startConnection, cancelActiveSession]);

  const retry = useCallback(() => {
    if (!enabled || !bindingRef.current) return;
    startConnection(bindingRef.current);
  }, [enabled, startConnection]);

  const answerPrompt = useCallback(async (value: string) => {
    const activeId = activeSessionRef.current;
    const promptId = activePromptIdRef.current;
    if (!activeId || !promptId) return;
    setView((previous) =>
      previous.status === "prompt" ? { ...previous, submitting: true } : previous,
    );
    await window.eta.sshConnectAnswer(activeId, promptId, value);
  }, []);

  const cancelPrompt = useCallback(() => {
    const activeId = activeSessionRef.current;
    if (activeId) {
      activeSessionRef.current = undefined;
      void window.eta.sshConnectCancel(activeId).catch(() => {});
    }
    runIdRef.current++;
    setView({ status: "failed", error: t("chat:sshAuth.cancelled") });
  }, []);

  return {
    view,
    retry,
    answerPrompt,
    cancelPrompt,
  };
}
