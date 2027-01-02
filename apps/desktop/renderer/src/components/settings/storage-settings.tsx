import { describeError, type Message } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t, currentFormatLocale } from "@/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Folder, ListTree, RefreshCw, SlidersHorizontal } from "lucide-react";
import type { StorageReport, StorageTarget } from "../../../../src/shared/storage.ts";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ToastNotice } from "@/components/ui/toast";
import { SearchInput } from "@/components/ui/search-input";
import {
  ScrollAreaRoot,
  ScrollAreaViewport,
  ScrollAreaContent,
  ScrollAreaScrollbar,
} from "@/components/ui/scroll-area";

const sizes = () => new Intl.NumberFormat(currentFormatLocale(), { maximumFractionDigits: 1 });
function bytes(value: number | null) {
  if (value === null) return t("settings:storageSettings.cannotCalculate");
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unit =
    value > 0 ? Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1) : 0;
  return `${sizes().format(value / 1024 ** unit)} ${units[unit]}`;
}
const batchSize = 30;

export function StorageSettings({ active }: { active: boolean }) {
  useTranslation();
  const [report, setReport] = useState<StorageReport>();
  const [error, setError] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("size");
  const [visibleCount, setVisibleCount] = useState(batchSize);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setBusy(true);
    setError(undefined);
    void window.eta
      .storage()
      .then((next) => {
        if (!cancelled) setReport(next);
      })
      .catch((error: unknown) => {
        if (!cancelled) setError(describeError(error, String(error)));
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active, revision]);
  useEffect(() => {
    setVisibleCount(batchSize);
    if (viewport.current) viewport.current.scrollTop = 0;
  }, [query, sort, report]);
  const reveal = async (target: StorageTarget) => {
    setError(undefined);
    try {
      await window.eta.revealStorage(target);
    } catch (error) {
      setError(describeError(error, String(error)));
    }
  };
  const finder = navigator.userAgent.includes("Mac")
    ? t("settings:storageSettings.showInFinder")
    : navigator.userAgent.includes("Windows")
      ? t("settings:storageSettings.showInFileExplorer")
      : t("settings:storageSettings.showInFileManager");
  const sessions = useMemo(
    () =>
      (report?.sessions ?? [])
        .filter((session) =>
          `${session.title} ${session.project ?? ""}`
            .toLocaleLowerCase()
            .includes(query.trim().toLocaleLowerCase()),
        )
        .sort((a, b) =>
          sort === "name" ? a.title.localeCompare(b.title) : (b.bytes ?? -1) - (a.bytes ?? -1),
        ),
    [report, query, sort],
  );
  return (
    <div className="space-y-6">
      <ToastNotice message={error} />
      <section>
        <div className="mb-2 flex items-center justify-between gap-3 px-1">
          <div className="flex items-baseline gap-2">
            <h2 className="text-[11px] font-medium text-muted">
              {t("settings:storageSettings.sessionStorage")}
            </h2>
            <span
              className="inline-flex items-center gap-1.5 text-[13px] font-semibold tabular-nums text-heading"
              title={
                report?.issues.length
                  ? t("settings:storageSettings.onlyIncludesSessionFilesThatCouldBe")
                  : undefined
              }
            >
              {!report && busy && <Spinner size="xs" />}
              {report
                ? bytes(report.sessionBytes)
                : busy
                  ? t("settings:storageSettings.calculating")
                  : "—"}
            </span>
            {report && (
              <span className="rounded-full bg-contrast/[0.055] px-2 py-px text-[11px] font-medium tabular-nums text-subtle">
                {t("settings:storageSettings.sessions", { count: report.sessions.length })}
              </span>
            )}
          </div>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            disabled={busy}
            aria-label={t("settings:storageSettings.refreshSessionStorage")}
            title={t("settings:storageSettings.refresh")}
            onClick={() => setRevision((value) => value + 1)}
          >
            <RefreshCw size={13.5} className={cn(busy && "motion-safe:animate-spin")} />
          </Button>
        </div>
        {report && (
          <div className="divide-y divide-contrast/[0.06] overflow-hidden rounded-xl bg-contrast/[0.028]">
            {[
              {
                label: t("settings:storageSettings.sessionDirectory"),
                path: report.paths.sessions,
                icon: Folder,
                target: { kind: "sessions" } as const,
              },
              {
                label: t("settings:storageSettings.modelConfiguration"),
                path: report.paths.modelConfiguration,
                icon: SlidersHorizontal,
                target: { kind: "configuration", id: "settings.json" } as const,
              },
              {
                label: "Catalog",
                path: report.paths.catalog,
                icon: ListTree,
                target: { kind: "configuration", id: "catalog.json" } as const,
              },
            ].map(({ label, path, icon: Icon, target }) => (
              <button
                key={label}
                type="button"
                title={`${path}\n${finder}`}
                onClick={() => void reveal(target)}
                className="group flex w-full cursor-pointer items-center gap-3 px-3.5 py-2 text-left text-xs outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.035] focus-visible:bg-contrast/[0.05] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-400"
              >
                <span className="grid size-6 shrink-0 place-items-center rounded-md bg-contrast/[0.045] text-muted">
                  <Icon size={13} aria-hidden="true" />
                </span>
                <span className="w-32 shrink-0 truncate font-medium text-heading sm:w-36">
                  {label}
                </span>
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-subtle">
                  {path}
                </span>
                <ArrowUpRight
                  size={13}
                  className="shrink-0 text-subtle opacity-0 transition-opacity duration-(--eta-duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                  aria-hidden="true"
                />
              </button>
            ))}
          </div>
        )}
      </section>
      <div className="overflow-hidden rounded-xl bg-contrast/[0.028]">
        <div className="flex items-center gap-2 px-2.5 pt-2.5 pb-1.5">
          <div className="min-w-0 flex-1">
            <SearchInput
              placeholder={t("settings:storageSettings.searchSessionsOrProjects")}
              aria-label={t("settings:storageSettings.searchLocalSessions")}
              value={query}
              onValueChange={setQuery}
            />
          </div>
          <Select
            value={sort}
            options={[
              { value: "size", label: t("settings:storageSettings.size") },
              { value: "name", label: t("settings:storageSettings.name") },
            ]}
            label={t("settings:storageSettings.sortSessions")}
            size="compact"
            variant="menu"
            onValueChange={setSort}
          />
        </div>
        <ScrollAreaRoot>
          <ScrollAreaViewport
            ref={viewport}
            className="h-auto max-h-[min(420px,50vh)]"
            onScroll={(event) => {
              const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
              if (scrollHeight - scrollTop - clientHeight < 120)
                setVisibleCount((count) => Math.min(count + batchSize, sessions.length));
            }}
          >
            <ScrollAreaContent gutter="overlay">
              <div className="divide-y divide-contrast/[0.06]">
                {sessions.slice(0, visibleCount).map((session) => (
                  <button
                    key={session.path}
                    type="button"
                    disabled={session.bytes === null}
                    title={finder}
                    aria-label={t("settings:storageSettings.revealSession", {
                      action: finder,
                      title: session.title || t("settings:storageSettings.unnamedSession"),
                    })}
                    onClick={() => void reveal({ kind: "session", id: session.id })}
                    className="group flex w-full cursor-pointer items-center gap-4 px-3.5 py-2.5 text-left outline-none transition-colors duration-(--eta-duration-fast) hover:bg-contrast/[0.035] focus-visible:bg-contrast/[0.05] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring-400 disabled:cursor-default"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-heading">
                        {session.title || t("settings:storageSettings.unnamedSession")}
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-subtle">
                        {session.project ?? t("settings:storageSettings.noProject")}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5">
                      <span className="rounded-md bg-contrast/[0.04] px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-subtle">
                        {bytes(session.bytes)}
                      </span>
                      <ArrowUpRight
                        size={12}
                        className="text-subtle opacity-0 transition-opacity duration-(--eta-duration-fast) group-hover:opacity-100 group-focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                        aria-hidden="true"
                      />
                    </span>
                  </button>
                ))}
              </div>
              {!sessions.length && (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-subtle">
                  {busy && !report && <Spinner size="xs" />}
                  <span>
                    {busy && !report
                      ? t("settings:storageSettings.readingSessions")
                      : t("settings:storageSettings.noMatchingSessions")}
                  </span>
                </div>
              )}
            </ScrollAreaContent>
          </ScrollAreaViewport>
          <ScrollAreaScrollbar />
        </ScrollAreaRoot>
      </div>
    </div>
  );
}
