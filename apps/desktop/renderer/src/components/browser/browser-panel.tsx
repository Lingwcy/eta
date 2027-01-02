import { localizedMessage } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import {
  ArrowLeft,
  ArrowRight,
  Globe2,
  MessageCircle,
  Search,
  Settings2,
  RotateCw,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { RunningIndicator } from "@/components/ui/running-indicator";
import { Spinner } from "@/components/ui/spinner";
import { ToastNotice } from "@/components/ui/toast";
import type { BrowserTab, DesktopTabs } from "@/agent/desktop-tabs";
import { useBrowserPage } from "@/browser/use-browser-page";
import type { BrowserClient, BrowserViewState } from "@/browser/client";

type Screen = NonNullable<BrowserViewState["page"]>["screen"] & {};

const deviceStyle = ({ x, y, width, height, radius }: Screen, edge = 0) => ({
  left: x - edge,
  top: y - edge,
  width: width + 2 * edge,
  height: height + 2 * edge,
  borderRadius: radius + edge,
});

/** Drawn around the native page, which covers everything inside its own bounds. */
function DeviceEdge({ screen }: { screen: Screen }) {
  return (
    <div
      aria-hidden
      className="absolute bg-surface-subtle shadow-lg ring-1 ring-contrast/[0.06]"
      style={deviceStyle(screen, 8)}
    />
  );
}

export function BrowserPanel({
  tab,
  state,
  client,
  visible,
  tabs,
}: {
  tab: BrowserTab;
  state?: BrowserViewState;
  client: BrowserClient;
  visible: boolean;
  tabs: DesktopTabs;
}) {
  useTranslation();
  const { address, setAddress, addressInput, viewport, ready, navigate, command, page, error } =
    useBrowserPage(tab, visible, client, state);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-surface">
      <div className="flex h-10 shrink-0 items-center gap-1.5 px-2.5">
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t("browser:browserPanel.goBack")}
            title={t("browser:browserPanel.goBack")}
            disabled={!page?.canGoBack}
            onClick={() => command("back")}
          >
            <ArrowLeft size={15} aria-hidden="true" />
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={t("browser:browserPanel.goForward")}
            title={t("browser:browserPanel.goForward")}
            disabled={!page?.canGoForward}
            onClick={() => command("forward")}
          >
            <ArrowRight size={15} aria-hidden="true" />
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={
              page?.loading
                ? t("browser:browserPanel.stopLoading")
                : t("browser:browserPanel.reloadPage")
            }
            title={
              page?.loading
                ? t("browser:browserPanel.stopLoading")
                : t("browser:browserPanel.reloadPage")
            }
            disabled={!ready}
            onClick={() => command(page?.loading ? "stop" : "reload")}
          >
            {page?.loading ? (
              <X size={14} aria-hidden="true" />
            ) : (
              <RotateCw size={14} aria-hidden="true" />
            )}
          </Button>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void navigate();
          }}
          className="group/address mx-auto flex h-7 min-w-0 max-w-[1100px] flex-1 items-center gap-1.5 rounded-full bg-contrast/[0.045] pr-1.5 pl-2.5 transition-[background-color,box-shadow] duration-(--eta-duration-fast) hover:bg-contrast/[0.07] focus-within:bg-surface focus-within:ring-2 focus-within:ring-focus-ring-400/50"
        >
          {tab.url ? (
            <Globe2 size={13} className="shrink-0 text-muted" aria-hidden="true" />
          ) : (
            <Search size={13} className="shrink-0 text-muted" aria-hidden="true" />
          )}
          <input
            ref={addressInput}
            id={`browser-address-${tab.id}`}
            aria-label={t("browser:browserPanel.urlOrSearchQuery")}
            placeholder={t("browser:browserPanel.searchOrEnterAUrl")}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            onFocus={(event) => event.target.select()}
            className="min-w-0 flex-1 bg-transparent text-xs text-strong outline-none placeholder:text-subtle"
          />
          {address.length > 0 && (
            <button
              type="button"
              aria-label={t("common:searchInput.clear")}
              title={t("common:searchInput.clear")}
              onClick={() => {
                setAddress("");
                addressInput.current?.focus();
              }}
              className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full bg-contrast/[0.08] text-subtle opacity-0 outline-none transition-[opacity,background-color,color] duration-(--eta-duration-fast) hover:bg-contrast/[0.14] hover:text-heading group-hover/address:opacity-100 group-focus-within/address:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-focus-ring-400 [@media(hover:none)]:opacity-100"
            >
              <X size={10} strokeWidth={2.2} aria-hidden="true" />
            </button>
          )}
        </form>
        {page?.agent && (
          <div className="flex shrink-0 items-center gap-1.5 rounded-full bg-contrast/[0.045] py-0.5 pr-0.5 pl-2.5">
            <div
              role="status"
              className="flex items-center gap-1.5 text-[11.5px] font-medium text-heading"
            >
              <RunningIndicator active={visible} />
              {t("browser:browserPanel.agentActive")}
            </div>
            <Button variant="secondary" size="pill-compact" onClick={() => command("interrupt")}>
              {t("browser:browserPanel.stopAgent")}
            </Button>
          </div>
        )}
      </div>
      <ToastNotice
        message={error}
        active={visible}
        title={localizedMessage("browser:browserPanel.thePageCouldNotBeLoaded")}
        onRetry={() => command("reload")}
      />
      <div ref={viewport} className="relative min-h-0 flex-1 overflow-hidden">
        {tab.url ? (
          <>
            {page?.screen && <DeviceEdge screen={page.screen} />}
            {page?.preview && (
              <img
                src={page.preview}
                alt=""
                className={cn("absolute object-fill", !page.screen && "inset-0 size-full")}
                style={page.screen && deviceStyle(page.screen)}
              />
            )}
            {!ready && (
              <output className="flex h-full items-center justify-center gap-2 text-xs text-subtle">
                <Spinner size="xs" />
                <span>{t("browser:browserPanel.openingPage")}</span>
              </output>
            )}
          </>
        ) : (
          <div className="mx-auto flex h-full max-w-[560px] flex-col items-center justify-center px-8 pb-14">
            <div className="mb-3.5 flex size-10 items-center justify-center rounded-xl bg-contrast/[0.04]">
              <Globe2 size={19} strokeWidth={1.6} className="text-subtle" />
            </div>
            <h1 className="text-[16px] font-semibold tracking-tight text-heading">
              {t("browser:browserPanel.startHere")}
            </h1>
            <p className="mt-1 text-xs text-muted">
              {t("browser:browserPanel.browseTheWebOrOpenANew")}
            </p>
            <div className="mt-5 flex items-center gap-1.5">
              <Button variant="secondary" size="compact" onClick={() => tabs.newConversation()}>
                <MessageCircle size={13.5} />
                {t("browser:browserPanel.newChat")}
              </Button>
              <Button variant="ghost-muted" size="compact" onClick={() => tabs.openSettings()}>
                <Settings2 size={13.5} />
                {t("browser:browserPanel.settings")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
