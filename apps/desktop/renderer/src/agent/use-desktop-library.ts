import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { i18n } from "@/i18n";
import { defaultLocale } from "../../../src/shared/i18n/locales.ts";
import { DesktopLibraryClient } from "@/desktop/library-client";
import type { ModelSelection } from "@/desktop/selectors";

type ActiveModelSelection = ModelSelection & { tabId: string; threadId?: string; cloud: boolean };

/** Catalog state comes from main; the last active conversation model is separate UI context. */
export function useDesktopLibrary() {
  const [client] = useState(() => new DesktopLibraryClient(window.eta));
  const state = useSyncExternalStore(client.subscribe, client.getSnapshot);
  const locale = state.library?.settings.locale ?? defaultLocale;
  const loaded = state.library !== null;
  useLayoutEffect(() => {
    if (!loaded) return;
    void i18n.changeLanguage(locale);
    document.documentElement.lang = locale;
  }, [locale, loaded]);
  const [mainModel, setMainModel] = useState<ActiveModelSelection>();
  const selectMainModel = useCallback((model: ActiveModelSelection | undefined) => {
    setMainModel((current) =>
      current?.provider === model?.provider &&
      current?.modelId === model?.modelId &&
      current?.tabId === model?.tabId &&
      current?.threadId === model?.threadId &&
      current?.cloud === model?.cloud
        ? current
        : model,
    );
  }, []);
  useEffect(() => {
    client.connect();
    return () => client.dispose();
  }, [client]);
  return useMemo(
    () => ({
      ...state,
      mainModel,
      selectMainModel,
      refresh: client.refresh,
      reload: client.reload,
      act: client.act,
      updateSettings: client.updateSettings,
      clearError: client.clearError,
    }),
    [state, mainModel, selectMainModel, client],
  );
}

export type DesktopLibraryController = ReturnType<typeof useDesktopLibrary>;
