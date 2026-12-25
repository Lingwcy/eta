import { createContext, useContext, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export const EntranceAnimation = createContext(true);

const entrances = {
  rise: "transition-[opacity,translate] duration-(--eta-duration-panel) ease-(--eta-ease-out) motion-safe:starting:translate-y-1.5 starting:opacity-0 motion-reduce:duration-(--eta-duration-fast)",
  /** Lifts off from the composer below, toward its place in the chat. */
  send: "origin-bottom-right motion-safe:animate-[eta-message-send_380ms_cubic-bezier(0.2,1.15,0.35,1)_both] motion-reduce:transition-opacity motion-reduce:duration-(--eta-duration-fast) motion-reduce:starting:opacity-0",
};

/** A brief entrance transition; text updates do not replay it or keep repainting at rest. */
export function Reveal({
  children,
  entrance = "rise",
}: {
  children: ReactNode;
  entrance?: keyof typeof entrances;
}) {
  // Decided on mount: the next streamed update must not cut a running entrance short.
  const [animate] = useState(useContext(EntranceAnimation));
  return <div className={cn("min-w-0", animate && entrances[entrance])}>{children}</div>;
}
