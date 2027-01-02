import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { lazy, Suspense, useCallback, useEffect, useId, useState } from "react";
import { PreviewCard } from "@base-ui/react/preview-card";
import { ArrowLeft, ArrowRight, ChevronDown, PanelLeft, PanelRight, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { withRippleHandlers } from "@/components/ui/ripple";
import { cn } from "@/lib/utils";
import type { DesktopTabState, DesktopTabs } from "@/agent/desktop-tabs";
import type { TabPresentation } from "@/agent/tab-presentations";
import { TabIcon } from "./tab-icon";
import { TabContextMenu } from "./tab-context-menu";
import { useWindowControlsInset } from "./use-window-controls-inset";

const TabListMenu = lazy(() =>
  import("./tab-list-menu").then((module) => ({ default: module.TabListMenu })),
);

export function DesktopTabBar({
  state,
  tabs,
  items,
  collapsed,
  onToggle,
  inspectorAvailable,
  inspectorOpen,
  onToggleInspector,
  onOverlay,
  onPreview,
}: {
  state: DesktopTabState;
  tabs: DesktopTabs;
  items: readonly TabPresentation[];
  collapsed: boolean;
  onToggle: () => void;
  inspectorAvailable: boolean;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onOverlay: (open: boolean) => void;
  onPreview: (id: string) => void;
}) {
  useTranslation();
  const [handle] = useState(() => PreviewCard.createHandle<TabPresentation>());
  const [previewOpen, setPreviewOpen] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [tabMenuCount, setTabMenuCount] = useState(0);
  const menuTriggerId = useId();
  const tabRipple = withRippleHandlers("subtle", {});
  const browsing = tabs.activeTab.kind === "browser";
  const single = state.tabs.length === 1;
  const sidebar =
    !browsing &&
    (tabs.activeTab.kind === "settings" ||
      tabs.activeTab.kind === "compute" ||
      tabs.activeTab.kind === "plugins" ||
      !collapsed);
  const mac = navigator.userAgent.includes("Mac");
  const windowControlsInset = useWindowControlsInset();
  const handleTabMenuOpen = useCallback((open: boolean) => {
    if (open) setPreviewOpen(false);
    setTabMenuCount((count) => Math.max(0, count + (open ? 1 : -1)));
  }, []);
  useEffect(() => {
    onOverlay(previewOpen || listOpen || tabMenuCount > 0);
  }, [previewOpen, listOpen, tabMenuCount, onOverlay]);
  useEffect(() => () => onOverlay(false), [onOverlay]);
  useEffect(() => {
    setPreviewOpen(false);
    setListOpen(false);
    document
      .getElementById(`tab-${state.activeId}`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [state.activeId]);
  const select = (id: string) => {
    setPreviewOpen(false);
    setListOpen(false);
    tabs.select(id);
  };
  return (
    <header
      style={{ paddingRight: `calc(${windowControlsInset}px + 0.5rem)` }}
      className={cn(
        "relative flex h-[42px] shrink-0 items-center bg-shell [-webkit-app-region:drag]",
        browsing && (mac ? "pl-[98px]" : "pl-2"),
      )}
    >
      {!browsing && (
        <div
          className={cn(
            "relative flex h-full shrink-0 items-center pr-2 transition-[width] duration-(--eta-duration-panel) ease-(--eta-ease-out) motion-reduce:transition-none",
            mac ? "pl-[98px]" : "pl-2",
            sidebar
              ? "w-[calc(var(--rail-width)+var(--sidebar-width))]"
              : mac
                ? "w-[194px]"
                : "w-[104px]",
          )}
        >
          <div className="flex items-center gap-0.5 [-webkit-app-region:no-drag]">
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t("navigation:desktopTabBar.goToThePreviousTab")}
              title={t("navigation:desktopTabBar.back")}
              disabled={state.historyIndex === 0}
              onClick={() => tabs.navigate(-1)}
            >
              <ArrowLeft size={15.5} />
            </Button>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t("navigation:desktopTabBar.goToTheNextTab")}
              title={t("navigation:desktopTabBar.forward")}
              disabled={state.historyIndex >= state.history.length - 1}
              onClick={() => tabs.navigate(1)}
            >
              <ArrowRight size={15.5} />
            </Button>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={
                collapsed
                  ? t("navigation:desktopTabBar.showSidebar")
                  : t("navigation:desktopTabBar.hideSidebar")
              }
              title={t("navigation:desktopTabBar.toggleSidebarB")}
              aria-expanded={!collapsed}
              onClick={onToggle}
            >
              <PanelLeft size={15.5} />
            </Button>
          </div>
        </div>
      )}
      {single ? (
        <div className="flex min-w-0 flex-1 select-none items-center gap-2 pl-3 text-[13px] font-medium text-heading">
          <TabIcon item={items[0]!} />
          <TabContextMenu
            tab={state.tabs[0]!}
            state={state}
            tabs={tabs}
            onOpenChange={handleTabMenuOpen}
          >
            <span id={`tab-${state.activeId}`} className="truncate [-webkit-app-region:no-drag]">
              {items[0]!.title}
            </span>
          </TabContextMenu>
        </div>
      ) : (
        <div
          role="tablist"
          aria-label={t("navigation:desktopTabBar.openTabs")}
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5 pl-1 [scrollbar-width:none] [-webkit-app-region:drag]"
          onKeyDown={(event) => {
            const index = state.tabs.findIndex((tab) => tab.id === state.activeId);
            const next =
              event.key === "ArrowRight"
                ? (index + 1) % state.tabs.length
                : event.key === "ArrowLeft"
                  ? (index + state.tabs.length - 1) % state.tabs.length
                  : event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? state.tabs.length - 1
                      : undefined;
            if (next !== undefined) {
              event.preventDefault();
              select(state.tabs[next]!.id);
              document.getElementById(`tab-${state.tabs[next]!.id}`)?.focus();
            } else if (event.key === "Delete") {
              event.preventDefault();
              tabs.close(state.activeId);
            }
          }}
        >
          {items.map((item) => {
            const active = item.id === state.activeId;
            const tab = state.tabs.find((tab) => tab.id === item.id);
            if (!tab) return null;
            return (
              <TabContextMenu
                key={item.id}
                tab={tab}
                state={state}
                tabs={tabs}
                onOpenChange={handleTabMenuOpen}
              >
                <div
                  className={cn(
                    "group/tab relative flex h-8 min-w-[120px] max-w-[280px] flex-[1_0_180px] items-center rounded-lg transition-[background-color,color,box-shadow] duration-(--eta-duration-fast) ease-(--eta-ease-out) [-webkit-app-region:no-drag]",
                    active
                      ? "bg-raised text-heading shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:ring-1 dark:ring-white/[0.06]"
                      : "text-secondary hover:bg-surface-hover/60",
                    !active &&
                      "after:absolute after:right-0 after:top-1/2 after:h-3.5 after:w-px after:-translate-y-1/2 after:bg-contrast/10 after:transition-opacity after:duration-(--eta-duration-fast) after:content-[''] hover:after:opacity-0",
                  )}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData("application/x-eta-tab", item.id);
                    event.dataTransfer.effectAllowed = "move";
                    setPreviewOpen(false);
                  }}
                  onDragOver={(event) => {
                    if (event.dataTransfer.types.includes("application/x-eta-tab")) {
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                    }
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    tabs.move(event.dataTransfer.getData("application/x-eta-tab"), item.id);
                  }}
                  onAuxClick={(event) => {
                    if (event.button === 1) {
                      event.preventDefault();
                      tabs.close(item.id);
                    }
                  }}
                >
                  <PreviewCard.Trigger
                    id={`tab-${item.id}`}
                    handle={handle}
                    payload={item}
                    delay={500}
                    closeDelay={100}
                    render={
                      <button
                        type="button"
                        role="tab"
                        aria-selected={active}
                        aria-controls={`panel-${item.id}`}
                        tabIndex={active ? 0 : -1}
                        onClick={() => select(item.id)}
                        className="relative flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg pr-8 pl-3 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-400"
                        {...tabRipple}
                      />
                    }
                  >
                    <TabIcon item={item} />
                    <span className={cn("truncate", active && "font-medium")}>{item.title}</span>
                  </PreviewCard.Trigger>
                  <div
                    className={cn(
                      "absolute right-1.5 transition-opacity duration-(--eta-duration-fast) motion-reduce:transition-none [-webkit-app-region:no-drag]",
                      !active &&
                        "opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 [@media(hover:none)]:opacity-100",
                    )}
                  >
                    <button
                      type="button"
                      aria-label={t("navigation:desktopTabBar.close", { title: item.title })}
                      title={t("navigation:desktopTabBar.closeTabW")}
                      tabIndex={-1}
                      onClick={() => {
                        setPreviewOpen(false);
                        tabs.close(item.id);
                      }}
                      className="eta-press-motion relative flex size-6 cursor-pointer items-center justify-center rounded-md text-muted outline-none hover:bg-contrast/[0.08] hover:text-strong focus-visible:ring-2 focus-visible:ring-focus-ring-400 motion-safe:active:scale-[0.965]"
                      {...tabRipple}
                    >
                      <X size={13.5} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </TabContextMenu>
            );
          })}
        </div>
      )}
      <div className="flex shrink-0 items-center gap-1 pl-1 [-webkit-app-region:no-drag]">
        <Button
          variant="ghost-muted"
          size="icon-xs"
          aria-label={t("navigation:desktopTabBar.newBrowserTab")}
          title={t("navigation:desktopTabBar.newTabT")}
          onClick={() => tabs.newBrowser()}
        >
          <Plus size={15.5} />
        </Button>
        <Suspense
          fallback={
            <Button
              id={menuTriggerId}
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t("navigation:desktopTabBar.tabList")}
              title={t("navigation:desktopTabBar.tabList")}
              aria-expanded={listOpen}
              onClick={() => {
                setPreviewOpen(false);
                setListOpen(true);
              }}
            >
              <ChevronDown size={15} />
            </Button>
          }
        >
          <TabListMenu
            triggerId={menuTriggerId}
            tabs={tabs}
            items={items}
            open={listOpen}
            onSelect={select}
            onOpenChange={(open) => {
              setPreviewOpen(false);
              setListOpen(open);
            }}
          />
        </Suspense>
      </div>
      {inspectorAvailable && (
        <div className="flex shrink-0 items-center [-webkit-app-region:no-drag]">
          <span aria-hidden="true" className="mx-1.5 h-3.5 w-px shrink-0 bg-contrast/10" />
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={
              inspectorOpen
                ? t("navigation:desktopTabBar.hideRightSidebar")
                : t("navigation:desktopTabBar.showRightSidebar")
            }
            title={t("navigation:desktopTabBar.rightSidebarAlt")}
            aria-expanded={inspectorOpen}
            aria-controls="desktop-inspector"
            onClick={onToggleInspector}
          >
            <PanelRight size={15.5} />
          </Button>
        </div>
      )}
      <PreviewCard.Root
        handle={handle}
        open={previewOpen}
        onOpenChange={(open, details) => {
          setPreviewOpen(open && !listOpen);
          if (open && !listOpen && details.trigger) onPreview(details.trigger.id.slice(4));
        }}
      >
        {({ payload: selected }) => {
          const payload = items.find((item) => item.id === selected?.id);
          const previewText = payload?.text?.trim();
          const statusDot = payload?.running
            ? "bg-brand"
            : payload?.unread === "failed"
              ? "bg-danger-fill-500"
              : payload?.unread === "completed"
                ? "bg-info-fill-500"
                : undefined;
          return (
            payload && (
              <PreviewCard.Portal>
                <PreviewCard.Positioner side="bottom" align="start" sideOffset={4} className="z-50">
                  <PreviewCard.Popup className="w-64 max-w-[calc(100vw-32px)] origin-(--transform-origin) overflow-hidden rounded-xl bg-raised/94 p-2.5 text-xs text-heading shadow-popup ring-1 ring-contrast/[0.08] outline-none backdrop-blur-xl transition-[opacity,translate,scale] duration-(--eta-duration-normal) ease-(--eta-ease-out) motion-safe:data-starting-style:translate-y-1 motion-safe:data-starting-style:scale-[0.96] data-starting-style:opacity-0 data-ending-style:duration-(--eta-duration-exit) data-ending-style:ease-(--eta-ease-in) motion-safe:data-ending-style:scale-[0.97] data-ending-style:opacity-0 motion-reduce:duration-(--eta-duration-fast) [-webkit-app-region:no-drag]">
                    <p className="truncate font-medium">{payload.title}</p>
                    <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted">
                      {statusDot && (
                        <span
                          aria-hidden="true"
                          className={cn("size-1.5 shrink-0 rounded-full", statusDot)}
                        />
                      )}
                      <span className="min-w-0 truncate">
                        {payload.running
                          ? t("navigation:desktopTabBar.running")
                          : payload.unread === "failed"
                            ? t("navigation:desktopTabBar.failed")
                            : payload.unread === "completed"
                              ? t("navigation:desktopTabBar.unread")
                              : ""}
                        {payload.subtitle}
                      </span>
                    </p>
                    {payload.preview ? (
                      <img
                        src={payload.preview}
                        alt={t("navigation:desktopTabBar.pagePreviewFor", { title: payload.title })}
                        className="mt-2 aspect-video w-full rounded-[6px] object-cover object-top"
                      />
                    ) : previewText ? (
                      <div className="mt-2 rounded-lg bg-contrast/[0.04] px-2.5 py-1.5 text-[11.5px]/4.5 text-subtle">
                        <p className="line-clamp-3 whitespace-pre-wrap">{previewText}</p>
                      </div>
                    ) : null}
                  </PreviewCard.Popup>
                </PreviewCard.Positioner>
              </PreviewCard.Portal>
            )
          );
        }}
      </PreviewCard.Root>
    </header>
  );
}
