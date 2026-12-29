import { useEffect, useRef, useState } from "react";
import type { BrowserTab } from "@/agent/desktop-tabs";
import type { BrowserClient, BrowserViewState } from "./client";

export function useBrowserPage(
  tab: BrowserTab,
  visible: boolean,
  client: BrowserClient,
  state: BrowserViewState | undefined,
) {
  const [address, setAddress] = useState(tab.url);
  const [ready, setReady] = useState(false);
  const addressInput = useRef<HTMLInputElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  /** A create only loads its own address, so later submits are serialised and the last one wins. */
  const created = useRef(false);
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const navigation = useRef<Promise<void>>(Promise.resolve());
  const intent = useRef(0);
  const hasUrl = tab.url !== "";
  useEffect(() => {
    client.mount(tab.id);
    return () => {
      client.unmount(tab.id);
      // StrictMode remounts at once; closing then would destroy a page an agent already uses.
      queueMicrotask(() => {
        if (!client.isMounted(tab.id)) void client.command({ type: "close", id: tab.id });
      });
    };
  }, [client, tab.id]);
  useEffect(() => {
    setAddress(state?.page?.url ?? tab.url);
  }, [state?.page?.url, tab.url]);
  useEffect(() => {
    if (!hasUrl) return;
    let cancelled = false;
    setReady(false);
    void client.command({ type: "create", id: tab.id, url: tab.url }).then((started) => {
      if (started) created.current = true;
      if (!cancelled) {
        setReady(started);
        return;
      }
      // The tab closed while its page was being created; a reopened tab keeps the page.
      if (!client.isMounted(tab.id)) void client.command({ type: "close", id: tab.id });
    });
    return () => {
      cancelled = true;
    };
  }, [client, tab.id, hasUrl]);
  useEffect(() => {
    if (!ready || !visible) return;
    const element = viewport.current!;
    const resize = () => {
      const bounds = element.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      void client.command({
        type: "show",
        id: tab.id,
        bounds: {
          x: Math.round(bounds.x),
          y: Math.round(bounds.y),
          width: Math.round(bounds.width),
          height: Math.round(bounds.height),
        },
      });
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => {
      observer.disconnect();
      void client.command({ type: "hide", id: tab.id });
    };
  }, [client, ready, visible, tab.id]);
  useEffect(() => {
    if (visible && !hasUrl) addressInput.current?.focus();
  }, [visible, hasUrl]);
  const navigate = async () => {
    const url = address;
    const ticket = ++intent.current;
    const task = navigation.current.then(async () => {
      // Only the newest queued intent runs; an earlier address is superseded, not replayed.
      if (ticket !== intent.current) return;
      // Main normalizes both addresses and searches before allocating a guest page.
      const success = await client.command({
        type: created.current || readyRef.current ? "navigate" : "create",
        id: tab.id,
        url,
      });
      if (!success) return;
      created.current = true;
      addressInput.current?.blur();
    });
    navigation.current = task.catch(() => {});
    await task;
  };
  const command = async (type: "back" | "forward" | "reload" | "stop" | "interrupt") => {
    if (type === "reload" && !ready) await navigate();
    else await client.command({ type, id: tab.id });
  };
  return {
    address,
    setAddress,
    addressInput,
    viewport,
    ready,
    navigate,
    command,
    page: state?.page,
    error: state?.error ?? state?.page?.error,
  };
}
