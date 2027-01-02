import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  File,
  Folder,
  FolderOpen,
  HardDrive,
  Home,
  RotateCw,
} from "lucide-react";
import type { SshBinding, SshRemoteDirListing } from "@eta/core/shared/ssh";
import { t } from "@/i18n";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { SearchInput } from "@/components/ui/search-input";
import {
  ScrollAreaContent,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaViewport,
} from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

function formatFolderTrigger(remoteCwd: string | undefined, homeDir: string | undefined): string {
  const path = remoteCwd?.trim();
  if (!path || path === "~" || (homeDir && path === homeDir)) return "~";
  const trimmed = path.replace(/\/+$/, "");
  if (!trimmed) return "/";
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || "/";
}

function buildBreadcrumbs(absPath: string): Array<{ label: string; path: string }> {
  const segments = absPath.split("/").filter(Boolean);
  const crumbs: Array<{ label: string; path: string }> = [];
  let current = "";
  for (const segment of segments) {
    current = `${current}/${segment}`;
    crumbs.push({ label: segment, path: current });
  }
  return crumbs;
}

export function SshFolderPicker({
  binding,
  homeDir,
  disabled,
  onSelectFolder,
}: {
  binding: SshBinding;
  homeDir?: string;
  disabled: boolean;
  onSelectFolder: (remoteCwd: string | undefined) => void;
}) {
  useTranslation();
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<SshRemoteDirListing>();
  const [history, setHistory] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const requestIdRef = useRef(0);
  const currentPathRef = useRef<string | undefined>(undefined);
  const breadcrumbNavRef = useRef<HTMLElement>(null);

  const loadDirectory = useCallback(
    async (targetPath: string | undefined, options?: { pushHistory?: boolean }) => {
      const requestId = ++requestIdRef.current;
      const previousPath = currentPathRef.current;
      setLoading(true);
      setError(undefined);
      try {
        const result = await window.eta.sshListDirs(binding, targetPath);
        if (requestIdRef.current !== requestId) return;
        if (options?.pushHistory && previousPath && previousPath !== result.path) {
          setHistory((stack) => [...stack.slice(-24), previousPath]);
        }
        currentPathRef.current = result.path;
        setListing(result);
        setFilter("");
      } catch (cause) {
        if (requestIdRef.current === requestId) {
          setError(cause instanceof Error ? cause.message : t("chat:sshFolder.loadFailed"));
        }
      } finally {
        if (requestIdRef.current === requestId) {
          setLoading(false);
        }
      }
    },
    [binding],
  );

  useEffect(() => {
    if (!open) {
      setHistory([]);
      setFilter("");
      setError(undefined);
      return;
    }
    currentPathRef.current = undefined;
    void loadDirectory(binding.remoteCwd ?? homeDir ?? "~");
  }, [open, binding.remoteCwd, homeDir, loadDirectory]);

  const navigateTo = (path: string) => {
    void loadDirectory(path, { pushHistory: true });
  };

  const goBack = () => {
    const previous = history[history.length - 1];
    if (!previous) return;
    setHistory((stack) => stack.slice(0, -1));
    void loadDirectory(previous);
  };

  const handleConfirm = () => {
    if (!listing) return;
    const normalized = homeDir && listing.path === homeDir ? undefined : listing.path;
    onSelectFolder(normalized);
    setOpen(false);
  };

  const allEntries = listing?.entries ?? [];
  const hiddenCount = useMemo(
    () => allEntries.filter((entry) => entry.hidden).length,
    [allEntries],
  );
  const visibleEntries = useMemo(() => {
    const q = filter.trim().toLocaleLowerCase();
    return allEntries.filter((entry) => {
      if (!showHidden && entry.hidden) return false;
      if (q && !entry.name.toLocaleLowerCase().includes(q)) return false;
      return true;
    });
  }, [allEntries, showHidden, filter]);

  const crumbs = useMemo(() => (listing ? buildBreadcrumbs(listing.path) : []), [listing]);
  useLayoutEffect(() => {
    const nav = breadcrumbNavRef.current;
    if (!nav) return;
    nav.scrollLeft = nav.scrollWidth;
  }, [listing?.path]);
  const triggerLabel = formatFolderTrigger(binding.remoteCwd, homeDir);
  const fullPath = binding.remoteCwd ?? homeDir ?? "~";
  const isAtHome = Boolean(listing && homeDir && listing.path === homeDir);
  const isAtRoot = listing?.path === "/";

  return (
    <>
      <Button
        variant="ghost"
        size="pill"
        selected={open}
        disabled={disabled}
        aria-label={t("chat:sshFolder.choose")}
        title={fullPath}
        onClick={() => setOpen(true)}
      >
        <Folder size={15} aria-hidden="true" />
        <span className="max-w-36 truncate">{triggerLabel}</span>
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent variant="form" aria-label={t("chat:sshFolder.dialogTitle")}>
          <DialogHeader
            icon={<FolderOpen size={15} className="shrink-0 text-subtle" aria-hidden="true" />}
            title={
              <span className="inline-flex min-w-0 items-center gap-2">
                <span className="truncate">{t("chat:sshFolder.dialogTitle")}</span>
                <span className="max-w-44 shrink-0 truncate rounded-full bg-contrast/[0.055] px-2 py-px font-mono text-[11px] font-normal text-subtle">
                  {binding.label ?? binding.target}
                </span>
              </span>
            }
            closeLabel={t("chat:sshDialog.close")}
          />

          <div className="mt-3 flex flex-wrap items-center gap-1">
            <Button
              variant="ghost-muted"
              size="icon-xs"
              disabled={loading || history.length === 0}
              aria-label={t("chat:sshFolder.back")}
              title={t("chat:sshFolder.back")}
              onClick={goBack}
            >
              <ChevronLeft size={15} aria-hidden="true" />
            </Button>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              disabled={loading || !listing?.parent}
              aria-label={t("chat:sshFolder.parentDir")}
              title={t("chat:sshFolder.parentDir")}
              onClick={() => {
                if (listing?.parent) navigateTo(listing.parent);
              }}
            >
              <ArrowUp size={15} aria-hidden="true" />
            </Button>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              disabled={loading}
              aria-label={t("chat:sshFolder.refresh")}
              title={t("chat:sshFolder.refresh")}
              onClick={() => void loadDirectory(listing?.path ?? fullPath)}
            >
              <RotateCw
                size={14}
                className={loading ? "motion-safe:animate-spin" : undefined}
                aria-hidden="true"
              />
            </Button>

            <span className="mx-1 h-4 w-px bg-contrast/10" aria-hidden="true" />

            <Button
              variant="ghost"
              size="compact"
              selected={isAtHome}
              disabled={loading}
              title={homeDir ?? "~"}
              onClick={() => navigateTo(homeDir ?? "~")}
            >
              <Home size={13} aria-hidden="true" />
              <span>{t("chat:sshFolder.home")}</span>
            </Button>
            <Button
              variant="ghost"
              size="compact"
              selected={isAtRoot}
              disabled={loading}
              title="/"
              onClick={() => navigateTo("/")}
            >
              <HardDrive size={13} aria-hidden="true" />
              <span>{t("chat:sshFolder.root")}</span>
            </Button>

            <div className="ml-auto flex items-center gap-1.5">
              <Button
                variant="ghost-muted"
                size="icon-xs"
                selected={showHidden}
                aria-label={
                  showHidden ? t("chat:sshFolder.hideHidden") : t("chat:sshFolder.showHidden")
                }
                title={showHidden ? t("chat:sshFolder.hideHidden") : t("chat:sshFolder.showHidden")}
                onClick={() => setShowHidden((prev) => !prev)}
              >
                {showHidden ? (
                  <Eye size={14} aria-hidden="true" />
                ) : (
                  <EyeOff size={14} aria-hidden="true" />
                )}
              </Button>
              <div className="w-40">
                <SearchInput
                  value={filter}
                  onValueChange={setFilter}
                  placeholder={t("chat:sshFolder.filterPlaceholder")}
                  aria-label={t("chat:sshFolder.filterPlaceholder")}
                />
              </div>
            </div>
          </div>

          <nav
            ref={breadcrumbNavRef}
            aria-label={t("chat:sshFolder.dialogTitle")}
            className="mt-2.5 flex items-center gap-0.5 overflow-x-auto rounded-xl bg-contrast/[0.035] px-2 py-0.5 text-xs [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <Button
              variant="ghost-muted"
              size="toolbar"
              disabled={loading}
              onClick={() => navigateTo("/")}
            >
              /
            </Button>
            {crumbs.map((crumb, index) => {
              const last = index === crumbs.length - 1;
              return (
                <span key={crumb.path} className="inline-flex shrink-0 items-center gap-0.5">
                  <ChevronRight size={12} className="text-muted" aria-hidden="true" />
                  <Button
                    variant={last ? "ghost" : "ghost-muted"}
                    size="toolbar"
                    disabled={loading}
                    onClick={() => navigateTo(crumb.path)}
                  >
                    <span className={last ? "font-medium text-heading" : undefined}>
                      {crumb.label}
                    </span>
                  </Button>
                </span>
              );
            })}
          </nav>

          <div className="mt-2.5 overflow-hidden rounded-xl bg-contrast/[0.03]">
            {loading && !listing ? (
              <div className="flex h-[280px] items-center justify-center gap-2 text-xs text-muted">
                <Spinner size="xs" />
                <span>{t("chat:sshFolder.loading")}</span>
              </div>
            ) : error ? (
              <div className="flex h-[280px] flex-col items-center justify-center gap-3 px-4 text-center">
                <div className="max-w-sm">
                  <Alert size="compact">{error}</Alert>
                </div>
                <Button
                  variant="secondary"
                  size="compact"
                  onClick={() => void loadDirectory(listing?.path ?? fullPath)}
                >
                  <RotateCw size={13} aria-hidden="true" />
                  {t("chat:sshFolder.retry")}
                </Button>
              </div>
            ) : visibleEntries.length === 0 ? (
              <div className="flex h-[280px] flex-col items-center justify-center gap-2.5 px-4 text-center">
                <p className="text-xs text-muted">
                  {filter.trim() ? t("chat:sshFolder.noMatches") : t("chat:sshFolder.empty")}
                </p>
                {!filter.trim() && (
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {!showHidden && hiddenCount > 0 && (
                      <Button
                        variant="secondary"
                        size="compact"
                        onClick={() => setShowHidden(true)}
                      >
                        <Eye size={13} aria-hidden="true" />
                        {t("chat:sshFolder.showHiddenCount", { count: hiddenCount })}
                      </Button>
                    )}
                    {listing && !isAtRoot && (
                      <Button variant="secondary" size="compact" onClick={() => navigateTo("/")}>
                        <HardDrive size={13} aria-hidden="true" />
                        {t("chat:sshFolder.browseRoot")}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <ScrollAreaRoot
                className={cn(
                  "transition-opacity duration-(--eta-duration-fast)",
                  loading && "opacity-55",
                )}
              >
                <ScrollAreaViewport className="h-[280px]" overscroll="auto">
                  <ScrollAreaContent gutter="overlay">
                    <div className="flex flex-col gap-0.5 p-1">
                      {visibleEntries.map((entry) =>
                        entry.kind === "dir" ? (
                          <Button
                            key={entry.path}
                            variant="menu"
                            size="menu-item"
                            disabled={loading}
                            title={entry.path}
                            onClick={() => navigateTo(entry.path)}
                          >
                            <Folder size={14} className="shrink-0 text-brand" aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate font-medium">
                              {entry.name}
                            </span>
                            <ChevronRight
                              size={13}
                              className="shrink-0 opacity-50"
                              aria-hidden="true"
                            />
                          </Button>
                        ) : (
                          <div
                            key={entry.path}
                            title={entry.path}
                            className="flex h-[26px] items-center gap-1.5 rounded-[5px] px-2 text-xs text-subtle opacity-60 select-none"
                          >
                            <File size={13.5} className="shrink-0 text-muted" aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                          </div>
                        ),
                      )}
                    </div>
                  </ScrollAreaContent>
                </ScrollAreaViewport>
                <ScrollAreaScrollbar />
              </ScrollAreaRoot>
            )}
          </div>

          <div className="mt-3 flex items-center justify-between gap-3">
            <span
              className="min-w-0 flex-1 truncate font-mono text-[11px] text-subtle"
              title={listing?.path ?? fullPath}
            >
              {listing?.path ?? fullPath}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button variant="ghost-muted" size="compact" onClick={() => setOpen(false)}>
                {t("chat:sshAuth.cancel")}
              </Button>
              <Button
                variant="default"
                size="compact"
                disabled={!listing || loading}
                onClick={handleConfirm}
              >
                {t("chat:sshFolder.openFolder")}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
