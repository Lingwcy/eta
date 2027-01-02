import { useTranslation } from "react-i18next";
import { ArrowLeft } from "lucide-react";
import { t } from "@/i18n";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SearchInput } from "@/components/ui/search-input";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { settingsGroups } from "./settings-categories";

export function SettingsSidebar({
  query,
  onQuery,
  onClose,
}: {
  query: string;
  onQuery: (query: string) => void;
  onClose: () => void;
}) {
  useTranslation();
  const search = query.trim().toLocaleLowerCase();
  return (
    <aside className="flex w-[var(--sidebar-width)] shrink-0 flex-col px-2 pt-2 pb-2">
      <h1 className="px-2 pb-2 text-[14px] font-semibold tracking-tight text-heading">
        {t("settings:settingsSidebar.settings")}
      </h1>
      <div className="mb-2">
        <SearchInput
          aria-label={t("settings:settingsSidebar.searchSettingsCategories")}
          placeholder={t("settings:settingsSidebar.search")}
          value={query}
          onValueChange={onQuery}
        />
      </div>
      <ScrollArea className="-mr-2 flex-1">
        <TabsList
          variant="sidebar"
          aria-label={t("settings:settingsSidebar.settingsCategories")}
          activateOnFocus={false}
          className="flex flex-col"
        >
          {settingsGroups().map((group) => {
            const items = group.items.filter(
              (item) =>
                !search || `${item.label} ${item.title}`.toLocaleLowerCase().includes(search),
            );
            if (!items.length) return null;
            return (
              <div key={group.id} className="mb-2.5">
                <h2 className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-muted">
                  {group.label}
                </h2>
                {items.map((item) => (
                  <TabsTrigger key={item.id} variant="sidebar" value={item.id}>
                    <item.icon aria-hidden="true" />
                    <span className="truncate">{item.label}</span>
                  </TabsTrigger>
                ))}
              </div>
            );
          })}
        </TabsList>
        {search &&
          !settingsGroups().some((group) =>
            group.items.some((item) =>
              `${item.label} ${item.title}`.toLocaleLowerCase().includes(search),
            ),
          ) && (
            <p className="px-2 py-4 text-xs text-muted">
              {t("settings:settingsSidebar.noMatchingSettingsCategories")}
            </p>
          )}
      </ScrollArea>
      <div className="mt-1.5 border-t border-contrast/[0.06] pt-1.5">
        <Button variant="ghost" size="row-compact" onClick={onClose}>
          <ArrowLeft size={14} className="text-muted" aria-hidden="true" />
          {t("settings:settingsSidebar.backToChat")}
        </Button>
      </div>
    </aside>
  );
}
