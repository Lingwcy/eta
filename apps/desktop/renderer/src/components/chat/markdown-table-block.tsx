import {
  AlertCircle,
  Check,
  ChevronDown,
  Code2,
  Copy,
  FileSpreadsheet,
  FileText,
  Table2,
} from "lucide-react";
import { useEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Tooltip } from "@/components/ui/tooltip";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { copyTableElement, type TableCopyFormat } from "./markdown-table";

type TableCopyState = "idle" | "copied" | "failed";

const COPY_SUCCESS_RESET_MS = 1500;
const COPY_FAILURE_RESET_MS = 2000;

function copiedStatusMessage(format: TableCopyFormat): string {
  switch (format) {
    case "markdown":
      return t("chat:markdownTable.copiedAsMarkdown");
    case "csv":
      return t("chat:markdownTable.copiedAsCsv");
    case "tsv":
      return t("chat:markdownTable.copiedAsTsv");
    case "html":
      return t("chat:markdownTable.copiedAsHtml");
  }
}

/**
 * Renders a Markdown table inside a keyboard-scrollable region with a compact copy menu
 * supporting Markdown, CSV, TSV, and rich HTML output.
 */
export function MarkdownTableBlock({
  preview = false,
  ...props
}: ComponentPropsWithoutRef<"table"> & { preview?: boolean }) {
  useTranslation();
  const tableRef = useRef<HTMLTableElement>(null);
  const resetTimerRef = useRef<number | undefined>(undefined);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const lastAnnouncementRef = useRef("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [copyState, setCopyState] = useState<TableCopyState>("idle");
  const [statusMessage, setStatusMessage] = useState("");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      if (resetTimerRef.current !== undefined) {
        window.clearTimeout(resetTimerRef.current);
        resetTimerRef.current = undefined;
      }
    };
  }, []);

  if (preview) {
    return (
      <div className="my-4 max-w-full overflow-x-auto">
        <table {...props} className="w-full border-collapse text-left text-[13px]/5 tabular-nums" />
      </div>
    );
  }

  const announce = (raw: string) => {
    // VoiceOver skips identical consecutive status messages even if cleared in between.
    const next = raw === lastAnnouncementRef.current ? `${raw}\u00A0` : raw;
    lastAnnouncementRef.current = next;
    setStatusMessage(next);
  };

  const handleCopy = (format: TableCopyFormat) => {
    const table = tableRef.current;
    if (!table) return;
    const requestId = ++requestIdRef.current;
    if (resetTimerRef.current !== undefined) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = undefined;
    }

    void copyTableElement(table, format).then((result) => {
      if (!mountedRef.current || requestIdRef.current !== requestId) return;
      if (result.ok) {
        setCopyState("copied");
        announce(copiedStatusMessage(result.format));
        resetTimerRef.current = window.setTimeout(() => {
          if (!mountedRef.current || requestIdRef.current !== requestId) return;
          setCopyState("idle");
          setStatusMessage("");
          resetTimerRef.current = undefined;
        }, COPY_SUCCESS_RESET_MS);
      } else {
        setCopyState("failed");
        announce(t("chat:markdownTable.copyFailed"));
        resetTimerRef.current = window.setTimeout(() => {
          if (!mountedRef.current || requestIdRef.current !== requestId) return;
          setCopyState("idle");
          setStatusMessage("");
          resetTimerRef.current = undefined;
        }, COPY_FAILURE_RESET_MS);
      }
    });
  };

  const triggerLabel =
    copyState === "copied"
      ? t("chat:markdownTable.copied")
      : copyState === "failed"
        ? t("chat:markdownTable.copyFailed")
        : t("chat:markdownTable.copy");

  return (
    <div className="group/table my-4 max-w-full">
      <div
        tabIndex={0}
        role="region"
        aria-label={t("chat:markdownTable.regionLabel")}
        className="max-w-full overflow-x-auto rounded-xl bg-contrast/[0.025] outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-400 focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
      >
        <table
          ref={tableRef}
          {...props}
          className="w-full border-collapse text-left text-[13px]/5 tabular-nums [&_tbody_tr]:transition-colors [&_tbody_tr]:duration-(--eta-duration-fast) [&_tbody_tr:hover]:bg-contrast/[0.025] [&_thead_tr]:bg-contrast/[0.03]"
        />
      </div>
      <div
        data-chat-find-ignore
        data-copy-state={copyState}
        className={cn(
          "mt-1 flex select-none items-center justify-end transition-opacity duration-(--eta-duration-fast) motion-reduce:transition-none",
          menuOpen || copyState !== "idle"
            ? "opacity-100"
            : "opacity-65 group-hover/table:opacity-100 group-focus-within/table:opacity-100 [@media(hover:none)]:opacity-100",
        )}
      >
        <Menu open={menuOpen} onOpenChange={setMenuOpen}>
          <Tooltip content={triggerLabel}>
            <MenuTrigger
              aria-label={triggerLabel}
              render={<Button variant="ghost-muted" size="toolbar" selected={menuOpen} />}
            >
              {copyState === "copied" ? (
                <Check size={13} className="text-success-text-600" aria-hidden="true" />
              ) : copyState === "failed" ? (
                <AlertCircle size={13} className="text-danger-text-600" aria-hidden="true" />
              ) : (
                <Copy size={13} aria-hidden="true" />
              )}
              <ChevronDown
                size={11}
                aria-hidden="true"
                className={cn(
                  "opacity-60 transition-transform duration-(--eta-duration-fast) motion-reduce:transition-none",
                  menuOpen && "rotate-180",
                )}
              />
            </MenuTrigger>
          </Tooltip>
          <MenuContent align="end" size="auto">
            <MenuItem onClick={() => handleCopy("markdown")}>
              <FileText size={14} aria-hidden="true" />
              {t("chat:markdownTable.copyAsMarkdown")}
            </MenuItem>
            <MenuItem onClick={() => handleCopy("csv")}>
              <FileSpreadsheet size={14} aria-hidden="true" />
              {t("chat:markdownTable.copyAsCsv")}
            </MenuItem>
            <MenuItem onClick={() => handleCopy("tsv")}>
              <Table2 size={14} aria-hidden="true" />
              {t("chat:markdownTable.copyAsTsv")}
            </MenuItem>
            <MenuItem onClick={() => handleCopy("html")}>
              <Code2 size={14} aria-hidden="true" />
              {t("chat:markdownTable.copyAsHtml")}
            </MenuItem>
          </MenuContent>
        </Menu>
        <span className="sr-only" role="status">
          {statusMessage}
        </span>
      </div>
    </div>
  );
}
