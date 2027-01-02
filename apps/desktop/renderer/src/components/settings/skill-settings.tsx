import { describeError, localizedMessage, type Message } from "@/i18n/messages";
import { useTranslation } from "react-i18next";
import { t } from "@/i18n";
import { useEffect, useState } from "react";
import { CircleAlert } from "lucide-react";
import type { DesktopLibrary } from "../../../../src/bridge.ts";
import type { SkillCatalog } from "@eta/core/skills/types";
import type { DesktopSettings } from "../../../../src/shared/settings.ts";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ToastNotice } from "@/components/ui/toast";
import { SettingsRow, SettingsSection } from "./settings-section";

export function SkillSettings({
  library,
  busy,
  active,
  onChange,
}: {
  library: DesktopLibrary;
  busy: boolean;
  active: boolean;
  onChange: (patch: Partial<DesktopSettings>) => Promise<void>;
}) {
  useTranslation();
  const [cwd, setCwd] = useState("");
  const [loaded, setLoaded] = useState<{ cwd: string; catalog: SkillCatalog }>();
  const catalog = loaded?.cwd === cwd ? loaded.catalog : undefined;
  const [error, setError] = useState<Message>();
  const [loading, setLoading] = useState(false);
  const [revision, setRevision] = useState(0);
  const [openingDirectory, setOpeningDirectory] = useState<string>();
  const settings = library.settings;
  const openDirectory = async (path: string) => {
    setOpeningDirectory(path);
    setError(undefined);
    try {
      await window.eta.openSkillsDirectory(path, cwd || undefined);
      setRevision((value) => value + 1);
    } catch (error) {
      setError(
        describeError(
          error,
          localizedMessage("settings:skillSettings.cannotOpenTheSkillDirectory"),
        ),
      );
    } finally {
      setOpeningDirectory(undefined);
    }
  };
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    setLoading(true);
    setError(undefined);
    window.eta
      .skills(cwd || undefined)
      .then((value) => {
        if (!cancelled) setLoaded({ cwd, catalog: value });
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setError(
            describeError(error, localizedMessage("settings:skillSettings.cannotReadSkills")),
          );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    active,
    cwd,
    revision,
    settings.skillDirectories,
    settings.disabledSkills,
    settings.skillsEnabled,
  ]);
  return (
    <>
      <ToastNotice message={error} />
      <SettingsSection title={t("settings:skillSettings.skills")}>
        <SettingsRow
          title={t("settings:skillSettings.loadSkillsOnDemand")}
          description={t("settings:skillSettings.provideTheAgentWithNamesAndDescriptions")}
        >
          <Switch
            checked={settings.skillsEnabled !== false}
            disabled={busy}
            aria-label={t("settings:skillSettings.loadSkillsOnDemand")}
            onCheckedChange={(checked) => void onChange({ skillsEnabled: checked })}
          />
        </SettingsRow>
        <SettingsRow
          title={t("settings:skillSettings.scope")}
          description={t("settings:skillSettings.userSkillsComeFromAgentsSkillsProject")}
        >
          <div className="max-w-64">
            <Select
              value={cwd}
              options={[
                { value: "", label: t("settings:skillSettings.userAndCustomDirectories") },
                ...library.workspaces.map((workspace) => ({
                  value: workspace.cwd,
                  label: workspace.cwd,
                })),
              ]}
              label={t("settings:skillSettings.skillProjectScope")}
              size="compact"
              variant="menu"
              popupSizing="content"
              onValueChange={setCwd}
            />
          </div>
        </SettingsRow>
        <SettingsRow
          title={t("settings:skillSettings.refreshSkillDirectories")}
          description={t("settings:skillSettings.directoryChangesAreDiscoveredBeforeTheNext")}
        >
          <Button
            variant="secondary"
            size="compact"
            disabled={loading}
            onClick={() => setRevision((value) => value + 1)}
          >
            {loading && <Spinner size="xs" />}
            {loading ? t("settings:skillSettings.refreshing") : t("settings:skillSettings.refresh")}
          </Button>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("settings:skillSettings.skillDirectories")}>
        {catalog?.directories.map(({ path, source, configuredPaths }) => (
          <SettingsRow
            key={path}
            title={<span className="font-mono text-xs">{path}</span>}
            description={
              {
                user: t("settings:skillSettings.userDirectory"),
                custom: t("settings:skillSettings.customDirectory"),
                project: t("settings:skillSettings.projectDirectory"),
              }[source]
            }
          >
            <div className="flex items-center gap-1.5">
              <Button
                variant="secondary"
                size="compact"
                disabled={busy || loading || Boolean(openingDirectory)}
                aria-label={t("settings:skillSettings.openSkillDirectory", { path: path })}
                onClick={() => void openDirectory(path)}
              >
                {openingDirectory === path && <Spinner size="xs" />}
                {openingDirectory === path
                  ? t("settings:skillSettings.opening")
                  : t("settings:skillSettings.openDirectory")}
              </Button>
              {configuredPaths && (
                <Button
                  variant="ghost-destructive"
                  size="compact"
                  disabled={busy || loading || Boolean(openingDirectory)}
                  onClick={() =>
                    void onChange({
                      skillDirectories: settings.skillDirectories?.filter(
                        (value) => !configuredPaths.includes(value),
                      ),
                    })
                  }
                >
                  {t("settings:skillSettings.removeCustomConfiguration")}
                </Button>
              )}
            </div>
          </SettingsRow>
        ))}
        <SettingsRow
          title={t("settings:skillSettings.addASkillDirectory")}
          description={t("settings:skillSettings.chooseADirectoryContainingSkillFoldersOr")}
        >
          <Button
            variant="secondary"
            size="compact"
            disabled={busy}
            onClick={() => {
              void window.eta
                .chooseDirectory()
                .then((path) => {
                  if (path)
                    return onChange({
                      skillDirectories: [...new Set([...(settings.skillDirectories ?? []), path])],
                    });
                })
                .catch((error: unknown) =>
                  setError(
                    describeError(
                      error,
                      localizedMessage("settings:skillSettings.cannotAddTheDirectory"),
                    ),
                  ),
                );
            }}
          >
            {t("settings:skillSettings.addDirectory")}
          </Button>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("settings:skillSettings.availableSkills")}>
        {catalog?.skills.map((skill) => (
          <SettingsRow
            key={skill.id}
            title={skill.name}
            description={
              <div className="space-y-1">
                {skill.description && <p className="text-xs/4 text-subtle">{skill.description}</p>}
                <p className="truncate font-mono text-[11px]/4 text-subtle/75" title={skill.path}>
                  {skill.path}
                </p>
                {(skill.shadowedBy || skill.compatibility) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {skill.shadowedBy && (
                      <span className="inline-flex items-center rounded-full bg-contrast/[0.06] px-1.5 py-px text-[10px]/4 font-medium text-subtle">
                        {t("settings:skillSettings.overriddenBy", { path: skill.shadowedBy })}
                      </span>
                    )}
                    {skill.compatibility && (
                      <span className="inline-flex items-center rounded-full bg-contrast/[0.06] px-1.5 py-px text-[10px]/4 text-subtle">
                        {skill.compatibility}
                      </span>
                    )}
                  </div>
                )}
              </div>
            }
          >
            <Switch
              checked={skill.enabled}
              disabled={
                busy || loading || settings.skillsEnabled === false || Boolean(skill.shadowedBy)
              }
              aria-label={`${skill.enabled ? t("settings:skillSettings.disable") : t("settings:skillSettings.enable")} ${skill.name}`}
              onCheckedChange={(checked) =>
                void onChange({
                  disabledSkills: checked
                    ? (settings.disabledSkills ?? []).filter((id) => id !== skill.id)
                    : [...(settings.disabledSkills ?? []), skill.id],
                })
              }
            />
          </SettingsRow>
        ))}
        {!catalog?.skills.length && (
          <SettingsRow
            title={
              loading ? (
                <span className="inline-flex items-center gap-1.5">
                  <Spinner size="xs" />
                  <span>{t("settings:skillSettings.discoveringSkills")}</span>
                </span>
              ) : (
                t("settings:skillSettings.noSkillsFound")
              )
            }
            description={t("settings:skillSettings.placeSkillFoldersContainingSkillMdIn")}
          >
            {null}
          </SettingsRow>
        )}
        {Boolean(catalog?.issues.length) && (
          <div className="space-y-2 py-2.5">
            {catalog?.issues.map((issue) => (
              <Alert key={issue.path} tone="warning" size="compact">
                <div className="flex items-start gap-2">
                  <CircleAlert size={13.5} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="truncate font-mono text-[11px] font-medium" title={issue.path}>
                      {issue.path}
                    </p>
                    <p className="text-xs/4.5 opacity-90">{issue.message}</p>
                  </div>
                </div>
              </Alert>
            ))}
          </div>
        )}
      </SettingsSection>
    </>
  );
}
