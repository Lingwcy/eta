import { useDeferredValue, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Bot,
  Eraser,
  FileDiff,
  Folder,
  MessageSquarePlus,
  Minimize2,
  Sparkles,
  Square,
  Terminal,
} from "lucide-react";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { FileTypeIcon } from "@/components/files/file-type-icon";
import {
  ScrollAreaContent,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaViewport,
} from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import type { BuiltinSlashCommandId } from "./slash-commands";

export type AutocompleteRowIcon =
  | { readonly kind: "file"; readonly name: string }
  | { readonly kind: "folder" }
  | { readonly kind: "diff" }
  | { readonly kind: "terminal" }
  | { readonly kind: "skill" }
  | { readonly kind: "agent" }
  | { readonly kind: "command"; readonly id: BuiltinSlashCommandId };

export interface AutocompleteRow {
  readonly id: string;
  readonly section: string;
  readonly label: string;
  readonly detail?: string;
  readonly badge?: string;
  readonly icon: AutocompleteRowIcon;
  readonly modified?: boolean;
  readonly disabled?: boolean;
}

function RowIcon({ icon, active }: { icon: AutocompleteRowIcon; active: boolean }) {
  const iconClass = cn("size-3.5 shrink-0 stroke-[1.7]", active ? "text-white" : "text-subtle");
  switch (icon.kind) {
    case "file":
      return (
        <FileTypeIcon
          name={icon.name}
          size={14}
          className={active ? "text-white dark:text-white" : undefined}
        />
      );
    case "folder":
      return <Folder className={iconClass} aria-hidden="true" />;
    case "diff":
      return <FileDiff className={iconClass} aria-hidden="true" />;
    case "terminal":
      return <Terminal className={iconClass} aria-hidden="true" />;
    case "skill":
      return <Sparkles className={iconClass} aria-hidden="true" />;
    case "agent":
      return <Bot className={iconClass} aria-hidden="true" />;
    case "command":
      switch (icon.id) {
        case "compact":
          return <Minimize2 className={iconClass} aria-hidden="true" />;
        case "new":
          return <MessageSquarePlus className={iconClass} aria-hidden="true" />;
        case "terminal":
          return <Terminal className={iconClass} aria-hidden="true" />;
        case "diff":
          return <FileDiff className={iconClass} aria-hidden="true" />;
        case "skills":
          return <Sparkles className={iconClass} aria-hidden="true" />;
        case "clear":
          return <Eraser className={iconClass} aria-hidden="true" />;
        case "stop":
          return <Square className={iconClass} aria-hidden="true" />;
      }
  }
}

export function ComposerAutocomplete({
  ariaLabel,
  rows,
  activeIndex,
  selectionSource,
  loading = false,
  emptyMessage,
  onHover,
  onSelect,
}: {
  ariaLabel: string;
  rows: readonly AutocompleteRow[];
  activeIndex: number;
  selectionSource: "keyboard" | "pointer";
  loading?: boolean;
  emptyMessage: string;
  onHover: (index: number) => void;
  onSelect: (index: number) => void;
}) {
  useTranslation();
  const deferredRows = useDeferredValue(rows);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());

  const sections = useMemo(() => {
    const grouped: Array<{
      title: string;
      entries: Array<{ row: AutocompleteRow; index: number }>;
    }> = [];
    const byTitle = new Map<string, (typeof grouped)[number]>();
    deferredRows.forEach((row, index) => {
      let group = byTitle.get(row.section);
      if (!group) {
        group = { title: row.section, entries: [] };
        byTitle.set(row.section, group);
        grouped.push(group);
      }
      group.entries.push({ row, index });
    });
    return grouped;
  }, [deferredRows]);

  const clampedActive =
    deferredRows.length > 0 ? Math.max(0, Math.min(activeIndex, deferredRows.length - 1)) : -1;

  useEffect(() => {
    if (selectionSource !== "keyboard" || clampedActive < 0) return;
    const activeRow = deferredRows[clampedActive];
    if (!activeRow) return;
    rowRefs.current.get(activeRow.id)?.scrollIntoView?.({ block: "nearest" });
  }, [clampedActive, selectionSource, deferredRows]);

  return (
    <div
      role="listbox"
      aria-label={ariaLabel}
      className="absolute inset-x-0 bottom-full z-30 mb-1.5 overflow-clip rounded-[10px] bg-raised/94 text-xs font-normal text-heading ring-1 ring-contrast/[0.08] shadow-popup backdrop-blur-xl select-none motion-safe:transition-[opacity,translate] motion-safe:duration-(--eta-duration-fast) motion-safe:ease-(--eta-ease-out) motion-safe:starting:translate-y-1 motion-safe:starting:opacity-0"
    >
      <ScrollAreaRoot>
        <ScrollAreaViewport className="h-auto max-h-[260px]">
          <ScrollAreaContent gutter="overlay">
            <div className="p-1">
              {sections.length > 0 ? (
                sections.map((section, sectionIndex) => (
                  <div key={section.title} role="group" aria-label={section.title}>
                    {sectionIndex > 0 && (
                      <div aria-hidden="true" className="mx-1.5 my-1 h-px bg-contrast/[0.08]" />
                    )}
                    <div className="flex items-center justify-between px-2 pt-1 pb-0.5 text-[11px] font-medium text-muted">
                      <span className="truncate">{section.title}</span>
                      {loading && sectionIndex === sections.length - 1 && <Spinner size="xs" />}
                    </div>
                    {section.entries.map(({ row, index }) => {
                      const active = index === clampedActive;
                      return (
                        <button
                          key={row.id}
                          ref={(node) => {
                            if (node) rowRefs.current.set(row.id, node);
                            else rowRefs.current.delete(row.id);
                          }}
                          type="button"
                          role="option"
                          aria-selected={active}
                          aria-disabled={row.disabled || undefined}
                          disabled={row.disabled}
                          onMouseDown={(event) => event.preventDefault()}
                          onMouseMove={() => {
                            if (index !== activeIndex) onHover(index);
                          }}
                          onClick={() => {
                            if (!row.disabled) onSelect(index);
                          }}
                          className={cn(
                            "relative flex h-[26px] w-full cursor-default items-center gap-1.5 rounded-[5px] px-2 text-left text-xs outline-none transition-colors duration-(--eta-duration-fast) ease-(--eta-ease-in-out) motion-reduce:transition-none",
                            active ? "bg-menu-selected text-white" : "text-heading",
                            row.disabled && "cursor-not-allowed opacity-35",
                          )}
                        >
                          <RowIcon icon={row.icon} active={active} />
                          <span className="shrink-0 truncate font-medium">{row.label}</span>
                          {row.badge && (
                            <span
                              className={cn(
                                "shrink-0 rounded px-1 text-[10px]",
                                active ? "bg-white/20 text-white" : "bg-contrast/6 text-subtle",
                              )}
                            >
                              {row.badge}
                            </span>
                          )}
                          {row.detail && (
                            <span
                              className={cn(
                                "min-w-0 flex-1 truncate text-right text-[11px]",
                                active ? "text-white/75" : "text-subtle",
                              )}
                            >
                              {row.detail}
                            </span>
                          )}
                          {row.modified && (
                            <span
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                active ? "bg-white" : "bg-brand",
                              )}
                              aria-hidden="true"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                ))
              ) : loading ? (
                <div
                  role="status"
                  className="flex h-[26px] items-center gap-1.5 px-2 text-xs text-subtle"
                >
                  <Spinner size="xs" />
                  <span>{t("chat:composerAutocomplete.searching")}</span>
                </div>
              ) : (
                <div className="flex h-[26px] items-center px-2 text-xs text-subtle">
                  {emptyMessage}
                </div>
              )}
            </div>
          </ScrollAreaContent>
        </ScrollAreaViewport>
        <ScrollAreaScrollbar />
      </ScrollAreaRoot>
    </div>
  );
}
