import { renderMessage } from "@/i18n/messages";
import { describeError, localizedMessage, type Message } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useEffect, useState } from "react";
import { BookOpen, X } from "lucide-react";
import type { ActiveSkill, SkillCatalog } from "@eta/core/skills/types";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverSeparator, PopoverTrigger } from "@/components/ui/popover";
import {
  ScrollAreaContent,
  ScrollAreaRoot,
  ScrollAreaScrollbar,
  ScrollAreaViewport,
} from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";

export function SkillPicker({
  cwd,
  workspaceId,
  threadId,
  activeSkills = [],
  active,
  disabled,
  onSelect,
  onSettings,
}: {
  cwd?: string;
  workspaceId?: string | null;
  threadId?: string;
  activeSkills?: readonly ActiveSkill[];
  active: boolean;
  disabled: boolean;
  onSelect: (name: string) => void;
  onSettings: () => void;
}) {
  useTranslation();
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<SkillCatalog>();
  const [error, setError] = useState<Message>();
  const [revision, setRevision] = useState(0);
  const [unloadingName, setUnloadingName] = useState<string | null>(null);
  const busy = unloadingName !== null;
  useEffect(() => {
    if (!active) {
      setOpen(false);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || disabled) return;
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, disabled]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setCatalog(undefined);
    setError(undefined);
    window.eta
      .skills(cwd, workspaceId ?? undefined)
      .then((value) => {
        if (!cancelled) setCatalog(value);
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setError(describeError(error, localizedMessage("chat:skillPicker.cannotDiscoverSkills")));
      });
    const unsubscribe = window.eta.subscribeLibrary(() => setRevision((value) => value + 1));
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [open, cwd, workspaceId, revision]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="icon-xs"
            selected={open}
            disabled={disabled}
            aria-label={t("chat:skillPicker.chooseASkill")}
            title={t("chat:skillPicker.chooseASkillCmdCtrlShiftK")}
          />
        }
      >
        <BookOpen size={15} aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        variant="menu"
        size="medium"
        sideOffset={4}
        aria-label={t("chat:skillPicker.chooseASkill")}
      >
        <div className="flex h-[26px] shrink-0 items-center justify-between pr-1 pl-2">
          <span className="text-[11px] font-medium text-muted">{t("chat:skillPicker.skills")}</span>
          <Button
            variant="ghost-muted"
            size="toolbar"
            onClick={() => {
              setOpen(false);
              onSettings();
            }}
          >
            {t("chat:skillPicker.manage")}
          </Button>
        </div>
        <PopoverSeparator />
        <ScrollAreaRoot>
          <ScrollAreaViewport className="h-auto max-h-60">
            <ScrollAreaContent gutter="overlay">
              <div className="space-y-0.5">
                {activeSkills.length > 0 && (
                  <>
                    {activeSkills.map((skill) => {
                      const unloading = unloadingName === skill.name;
                      return (
                        <div
                          key={skill.id}
                          className="flex h-[26px] items-center gap-1.5 rounded-[5px] bg-contrast/[0.05] pr-1 pl-2"
                        >
                          <span
                            className="size-1.5 shrink-0 rounded-full bg-success-text-500"
                            aria-hidden="true"
                          />
                          <span
                            className="min-w-0 flex-1 truncate text-xs font-medium text-heading"
                            title={skill.directory}
                          >
                            {skill.name}
                            <span className="font-normal text-[11px] text-subtle">
                              {t("chat:skillPicker.loaded")}
                            </span>
                          </span>
                          <Button
                            variant="ghost-muted"
                            size="icon-tiny"
                            disabled={disabled || busy || !threadId}
                            aria-label={t("chat:skillPicker.removeLoadedSkill", {
                              name: skill.name,
                            })}
                            onClick={() => {
                              if (!threadId) return;
                              setUnloadingName(skill.name);
                              void window.eta
                                .unloadSkill(threadId, skill.name)
                                .catch((error: unknown) => {
                                  setError(
                                    describeError(
                                      error,
                                      localizedMessage("chat:skillPicker.cannotRemoveTheSkill"),
                                    ),
                                  );
                                })
                                .finally(() => setUnloadingName(null));
                            }}
                          >
                            {unloading ? <Spinner size="xs" /> : <X size={12} aria-hidden="true" />}
                          </Button>
                        </div>
                      );
                    })}
                    <PopoverSeparator />
                  </>
                )}
                {catalog?.skills
                  .filter((skill) => skill.enabled)
                  .map((skill) => (
                    <Button
                      key={skill.id}
                      variant="menu"
                      size="menu-option"
                      disabled={disabled || busy}
                      title={skill.description}
                      onClick={() => {
                        onSelect(skill.name);
                        setOpen(false);
                      }}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate leading-4">{skill.name}</span>
                        {skill.description && (
                          <span className="mt-0.5 block truncate text-[11px]/3.5 opacity-65">
                            {skill.description}
                          </span>
                        )}
                      </span>
                    </Button>
                  ))}
                {!catalog && !error && (
                  <p className="flex items-center gap-2 px-2 py-2 text-xs text-subtle">
                    <Spinner size="xs" />
                    <span>{t("chat:skillPicker.discoveringSkills")}</span>
                  </p>
                )}
                {catalog && !catalog.skills.some((skill) => skill.enabled) && (
                  <p className="px-2 py-2 text-xs text-subtle">
                    {t("chat:skillPicker.noEnabledSkillsAddSkillDirectoriesIn")}
                  </p>
                )}
                {error && (
                  <div className="p-1">
                    <Alert size="compact">{renderMessage(error)}</Alert>
                  </div>
                )}
              </div>
            </ScrollAreaContent>
          </ScrollAreaViewport>
          <ScrollAreaScrollbar />
        </ScrollAreaRoot>
      </PopoverContent>
    </Popover>
  );
}
