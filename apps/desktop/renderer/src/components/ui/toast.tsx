import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { Toast } from "@base-ui/react/toast";
import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import { Button } from "./button";
import { localizedMessage, renderMessage, type Message } from "@/i18n/messages";

const Notices = createContext<Map<string, string> | null>(null);
const NoticeVisibility = createContext(true);
const defaultTitle = localizedMessage("common:toast.theActionCouldNotBeCompleted");

function LocalizedNotice({ message }: { message: Message }) {
  useTranslation();
  return renderMessage(message);
}

export function ToastScope({ active, children }: { active: boolean; children: ReactNode }) {
  const parent = useContext(NoticeVisibility);
  return <NoticeVisibility.Provider value={active && parent}>{children}</NoticeVisibility.Provider>;
}

/** One application viewport, including notifications raised inside dialogs and hidden tabs. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const notices = useRef(new Map<string, string>());
  return (
    <Notices.Provider value={notices.current}>
      <Toast.Provider timeout={8000} limit={3}>
        {children}
        <ToastViewport />
      </Toast.Provider>
    </Notices.Provider>
  );
}

function ToastViewport() {
  useTranslation();
  const { toasts } = Toast.useToastManager();
  return (
    <Toast.Portal>
      <Toast.Viewport
        aria-label={t("common:toast.notifications")}
        className="pointer-events-none fixed top-14 right-4 z-[100] flex w-[360px] max-w-[calc(100vw-32px)] flex-col gap-2 outline-none"
      >
        {toasts.map((toast) => {
          const Icon =
            toast.type === "success" ? CircleCheck : toast.type === "info" ? Info : CircleAlert;
          const iconTone =
            toast.type === "success"
              ? "text-success-text-600"
              : toast.type === "info"
                ? "text-info-text-600"
                : "text-danger-text-600";
          return (
            <Toast.Root
              key={toast.id}
              toast={toast}
              swipeDirection="right"
              className="eta-toast-motion pointer-events-auto rounded-[14px] bg-raised/92 px-3 py-2.5 text-heading ring-1 ring-contrast/[0.08] shadow-popup backdrop-blur-xl motion-safe:data-starting-style:translate-x-4 motion-safe:data-starting-style:scale-[0.97] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:translate-x-4 data-ending-style:opacity-0 data-limited:hidden"
            >
              <Toast.Content className="flex items-start gap-2.5">
                <Icon size={15} className={`mt-[1px] shrink-0 ${iconTone}`} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <Toast.Title className="text-xs/4 font-medium text-heading" />
                  <Toast.Description className="mt-0.5 text-xs/4.5 break-words whitespace-pre-wrap text-subtle" />
                  {toast.actionProps && (
                    <div className="mt-2">
                      <Toast.Action render={<Button variant="secondary" size="compact" />} />
                    </div>
                  )}
                </div>
                <span className="-mt-0.5 -mr-1 shrink-0">
                  <Toast.Close
                    aria-label={t("common:toast.closeNotification")}
                    render={<Button variant="ghost-muted" size="icon-tiny" />}
                  >
                    <X size={12} aria-hidden="true" />
                  </Toast.Close>
                </span>
              </Toast.Content>
            </Toast.Root>
          );
        })}
      </Toast.Viewport>
    </Toast.Portal>
  );
}

/** Report each error episode once; background views wait until they become visible. */
export function ToastNotice({
  message,
  title = defaultTitle,
  type = "error",
  active = true,
  onRetry,
}: {
  message?: Message | null;
  title?: Message;
  type?: "error" | "success" | "info";
  active?: boolean;
  onRetry?: () => void;
}) {
  const manager = Toast.useToastManager();
  const notices = useContext(Notices);
  const visible = useContext(NoticeVisibility);
  const latest = useRef({ manager, onRetry });
  latest.current = { manager, onRetry };
  const shown = useRef<{ message: Message; key: string; id?: string } | undefined>(undefined);
  useEffect(() => {
    const { manager } = latest.current;
    const previous = shown.current;
    // A resolved or replaced condition must not leave its old notice on screen.
    if (!message || previous?.message !== message) {
      if (previous?.id) {
        manager.close(previous.id);
        if (notices?.get(previous.key) === previous.id) notices.delete(previous.key);
      }
      shown.current = undefined;
    }
    if (!message) return;
    if (!active || !visible || shown.current?.message === message) return;
    const key = `${type}:${JSON.stringify(message)}`;
    if (notices?.has(key)) {
      // Another view already reported this failure; do not take ownership of its notice.
      shown.current = { message, key };
      return;
    }
    const id = manager.add({
      title: <LocalizedNotice message={title} />,
      description: <LocalizedNotice message={message} />,
      type,
      onClose: () => notices?.delete(key),
      ...(latest.current.onRetry
        ? {
            actionProps: {
              children: <LocalizedNotice message={localizedMessage("common:toast.retry")} />,
              onClick: () => {
                manager.close(id);
                latest.current.onRetry?.();
              },
            },
          }
        : {}),
    });
    shown.current = { message, key, id };
    notices?.set(key, id);
  }, [message, title, type, active, visible, notices]);
  return null;
}
