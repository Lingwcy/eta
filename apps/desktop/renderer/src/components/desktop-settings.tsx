import { useTranslation } from "react-i18next";
import { settingsPanels } from "./settings/settings-panels";
import type { SettingsPanelProps } from "./settings/settings-panels";
import { useEffect, useState } from "react";
import { ToastScope } from "@/components/ui/toast";
import { Tabs, TabsPanel } from "@/components/ui/tabs";
import { DesktopLayout } from "./desktop-layout";
import { NavigationRail } from "./sidebar/navigation-rail";
import { SettingsSidebar } from "./settings/settings-sidebar";
import { SettingsPage } from "./settings/settings-page";
import type { SettingsItem } from "./settings/settings-categories";
import { settingsGroups } from "./settings/settings-categories";
import { chooseCategory } from "./settings/settings-category";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { Message } from "@/i18n/messages";

interface Props extends Omit<SettingsPanelProps, "active"> {
  active?: boolean;
  inspectorOpen?: boolean;
  initialCategory?: string;
  categoryRevision?: number;
  onSchedules?: () => void;
  onCompute?: () => void;
  onPlugins?: () => void;
  error: Message | null;
  onClose: () => void;
}
export function DesktopSettings(props: Props) {
  useTranslation();
  const known = new Set(settingsGroups().flatMap((group) => group.items.map((item) => item.id)));
  const defaultProvider = props.library.settings.defaultProvider;
  const fallback =
    props.library.credentials.find((credential) => credential.providerId === defaultProvider)
      ?.type === "api_key" ||
    props.library.customProviders?.some((provider) => provider.id === defaultProvider)
      ? "api-keys"
      : "accounts";
  const [category, setCategory] = useState(chooseCategory(props.initialCategory, known, fallback));
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (props.initialCategory) setCategory(chooseCategory(props.initialCategory, known, fallback));
  }, [props.initialCategory, props.categoryRevision]);
  useEffect(() => {
    if (props.active === false) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT")
      ) {
        target.blur();
        return;
      }
      props.onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props.onClose, props.active]);
  return (
    <Tabs
      value={category}
      onValueChange={(value) => setCategory(chooseCategory(String(value), known, category))}
      orientation="vertical"
      className="contents"
    >
      <DesktopLayout
        inspectorOpen={props.inspectorOpen}
        sidebar={
          <>
            <NavigationRail
              onSchedules={props.onSchedules}
              onCompute={props.onCompute}
              onPlugins={props.onPlugins}
              settingsActive
              onHome={props.onClose}
              onSettings={(next) => setCategory(chooseCategory(next ?? undefined, known, fallback))}
            />
            <SettingsSidebar query={query} onQuery={setQuery} onClose={props.onClose} />
          </>
        }
      >
        <ScrollArea className="flex-1">
          {settingsGroups()
            .flatMap<SettingsItem>((group) => group.items)
            .map((item) => (
              <TabsPanel key={item.id} value={item.id}>
                <SettingsPage title={item.id === "storage" ? undefined : item.title}>
                  <ToastScope active={props.active !== false && category === item.id}>
                    {settingsPanels[item.id]({
                      ...props,
                      active: props.active !== false && category === item.id,
                    })}
                  </ToastScope>
                </SettingsPage>
              </TabsPanel>
            ))}
        </ScrollArea>
      </DesktopLayout>
    </Tabs>
  );
}
