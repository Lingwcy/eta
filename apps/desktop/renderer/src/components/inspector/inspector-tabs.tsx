import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Bot, FileCode2, FileDiff, Github, SquareTerminal } from "lucide-react";

export type InspectorContent = "files" | "github" | "subagents" | "diff" | "terminal";
import { Tabs, TabsList, TabsTrigger, TabsPanel } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

const ToolbarContext = createContext<HTMLDivElement | null>(null);

export function InspectorToolbar({ children }: { children: ReactNode }) {
  const target = useContext(ToolbarContext);
  return target ? createPortal(children, target) : null;
}

export function InspectorTabs({
  value,
  onChange,
  files,
  github,
  subagents,
  diff,
  terminal,
}: {
  value: InspectorContent;
  onChange: (value: InspectorContent) => void;
  files?: ReactNode;
  github?: ReactNode;
  subagents?: ReactNode;
  diff?: ReactNode;
  terminal?: ReactNode;
}) {
  useTranslation();
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const active =
    value === "files" && files
      ? "files"
      : value === "github" && github
        ? "github"
        : value === "subagents" && subagents
          ? "subagents"
          : value === "diff" && diff
            ? "diff"
            : value === "terminal" && terminal
              ? "terminal"
              : files
                ? "files"
                : subagents
                  ? "subagents"
                  : github
                    ? "github"
                    : diff
                      ? "diff"
                      : "terminal";
  return (
    <Tabs
      value={active}
      onValueChange={(next) => {
        if (
          next === "files" ||
          next === "github" ||
          next === "subagents" ||
          next === "diff" ||
          next === "terminal"
        )
          onChange(next);
      }}
      render={<div className="relative flex min-h-0 flex-1 flex-col" />}
    >
      <div
        className={cn(
          "flex h-8 shrink-0 items-center justify-between gap-1 px-2",
          active === "diff" && "absolute top-0 right-0 z-20",
        )}
      >
        <div ref={setToolbar} className="flex min-w-0 flex-1 items-center gap-0.5" />
        <TabsList
          variant="inspector"
          aria-label={t("inspector:inspectorTabs.sidebarFeatures")}
          className="flex items-center gap-1"
        >
          {files && (
            <TabsTrigger
              variant="inspector"
              value="files"
              aria-label={t("inspector:inspectorTabs.files")}
              title={t("inspector:inspectorTabs.files")}
            >
              <FileCode2 aria-hidden="true" />
            </TabsTrigger>
          )}
          {diff && (
            <TabsTrigger
              variant="inspector"
              value="diff"
              aria-label={t("inspector:inspectorTabs.diff")}
              title={t("inspector:inspectorTabs.diff")}
            >
              <FileDiff aria-hidden="true" />
            </TabsTrigger>
          )}
          {github && (
            <TabsTrigger variant="inspector" value="github" aria-label="GitHub" title="GitHub">
              <Github aria-hidden="true" />
            </TabsTrigger>
          )}
          {subagents && (
            <TabsTrigger
              variant="inspector"
              value="subagents"
              aria-label={t("inspector:inspectorTabs.subagents")}
              title={t("inspector:inspectorTabs.subagents")}
            >
              <Bot aria-hidden="true" />
            </TabsTrigger>
          )}
          {terminal && (
            <TabsTrigger
              variant="inspector"
              value="terminal"
              aria-label={t("inspector:inspectorTabs.terminal")}
              title={t("inspector:inspectorTabs.terminal")}
            >
              <SquareTerminal aria-hidden="true" />
            </TabsTrigger>
          )}
        </TabsList>
      </div>
      {files && (
        <TabsPanel value="files" keepMounted className="flex min-h-0 flex-1 flex-col">
          <ToolbarContext.Provider value={active === "files" ? toolbar : null}>
            {files}
          </ToolbarContext.Provider>
        </TabsPanel>
      )}
      {diff && (
        <TabsPanel value="diff" keepMounted className="flex min-h-0 flex-1 flex-col">
          <ToolbarContext.Provider value={active === "diff" ? toolbar : null}>
            {diff}
          </ToolbarContext.Provider>
        </TabsPanel>
      )}
      {github && (
        <TabsPanel value="github" keepMounted className="flex min-h-0 flex-1 flex-col">
          <ToolbarContext.Provider value={active === "github" ? toolbar : null}>
            {github}
          </ToolbarContext.Provider>
        </TabsPanel>
      )}
      {subagents && (
        <TabsPanel value="subagents" keepMounted className="flex min-h-0 flex-1 flex-col">
          <ToolbarContext.Provider value={active === "subagents" ? toolbar : null}>
            {subagents}
          </ToolbarContext.Provider>
        </TabsPanel>
      )}
      {terminal && (
        <TabsPanel value="terminal" keepMounted className="flex min-h-0 flex-1 flex-col">
          <ToolbarContext.Provider value={active === "terminal" ? toolbar : null}>
            {terminal}
          </ToolbarContext.Provider>
        </TabsPanel>
      )}
    </Tabs>
  );
}
