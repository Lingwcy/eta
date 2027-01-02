export interface QuitGuardEvent {
  preventDefault(): void;
}

export interface QuitGuardOptions {
  readonly runningCount: () => number;
  readonly confirm: (runningCount: number) => Promise<boolean>;
  readonly shutdown: () => Promise<void>;
  readonly quit: () => void;
  readonly onCancel?: () => void;
  readonly scheduleQuit?: (callback: () => void) => void;
}

type QuitPhase = "idle" | "confirming" | "shutting-down" | "ready-to-quit";

/**
 * Coordinates Electron `before-quit` with a confirmation prompt while local agent tasks are
 * running, ensuring graceful async teardown without duplicate dialogs or premature exit.
 */
export function createQuitGuard(options: QuitGuardOptions) {
  let phase: QuitPhase = "idle";
  let enabled = true;
  let bypassNextConfirmation = false;
  const scheduleQuit = options.scheduleQuit ?? ((callback: () => void) => setImmediate(callback));

  const beginShutdown = () => {
    if (phase === "shutting-down" || phase === "ready-to-quit") return;
    phase = "shutting-down";
    let pending: Promise<void>;
    try {
      pending = Promise.resolve(options.shutdown());
    } catch (error) {
      pending = Promise.reject(error);
    }
    void pending
      .catch(() => {
        // Shutdown errors are reported by the caller; always allow Electron to exit afterward.
      })
      .finally(() => {
        phase = "ready-to-quit";
        scheduleQuit(() => options.quit());
      });
  };

  return {
    configure(nextEnabled: boolean) {
      enabled = nextEnabled;
    },
    bypassConfirmation() {
      bypassNextConfirmation = true;
    },
    isQuitting() {
      return phase === "shutting-down" || phase === "ready-to-quit";
    },
    isConfirming() {
      return phase === "confirming";
    },
    handleBeforeQuit(event: QuitGuardEvent) {
      if (phase === "ready-to-quit") return;
      event.preventDefault();
      if (phase === "shutting-down" || phase === "confirming") return;

      const bypass = bypassNextConfirmation;
      bypassNextConfirmation = false;

      let activeRuns = 0;
      if (!bypass && enabled) {
        try {
          const count = options.runningCount();
          activeRuns = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
        } catch {
          activeRuns = 0;
        }
      }

      if (!bypass && enabled && activeRuns > 0) {
        phase = "confirming";
        void Promise.resolve()
          .then(() => options.confirm(activeRuns))
          .then(
            (confirmed) => {
              if (phase !== "confirming") return;
              if (confirmed) {
                beginShutdown();
              } else {
                phase = "idle";
                options.onCancel?.();
              }
            },
            () => {
              if (phase !== "confirming") return;
              phase = "idle";
              options.onCancel?.();
            },
          );
        return;
      }

      beginShutdown();
    },
  };
}

export type QuitGuard = ReturnType<typeof createQuitGuard>;
