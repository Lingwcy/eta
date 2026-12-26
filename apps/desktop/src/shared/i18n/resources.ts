import enBrowser from "./locales/en/browser.ts";
import enChat from "./locales/en/chat.ts";
import enCommon from "./locales/en/common.ts";
import enCompute from "./locales/en/compute.ts";
import enErrors from "./locales/en/errors.ts";
import enDiff from "./locales/en/diff.ts";
import enInspector from "./locales/en/inspector.ts";
import enNative from "./locales/en/native.ts";
import enNavigation from "./locales/en/navigation.ts";
import enPlugins from "./locales/en/plugins.ts";
import enSchedules from "./locales/en/schedules.ts";
import enSettings from "./locales/en/settings.ts";
import enTerminal from "./locales/en/terminal.ts";
import zhBrowser from "./locales/zh-CN/browser.ts";
import zhChat from "./locales/zh-CN/chat.ts";
import zhCommon from "./locales/zh-CN/common.ts";
import zhCompute from "./locales/zh-CN/compute.ts";
import zhErrors from "./locales/zh-CN/errors.ts";
import zhDiff from "./locales/zh-CN/diff.ts";
import zhInspector from "./locales/zh-CN/inspector.ts";
import zhNative from "./locales/zh-CN/native.ts";
import zhNavigation from "./locales/zh-CN/navigation.ts";
import zhPlugins from "./locales/zh-CN/plugins.ts";
import zhSchedules from "./locales/zh-CN/schedules.ts";
import zhSettings from "./locales/zh-CN/settings.ts";
import zhTerminal from "./locales/zh-CN/terminal.ts";

export const resources = {
  en: {
    browser: enBrowser,
    chat: enChat,
    common: enCommon,
    compute: enCompute,
    errors: enErrors,
    diff: enDiff,
    inspector: enInspector,
    native: enNative,
    navigation: enNavigation,
    plugins: enPlugins,
    schedules: enSchedules,
    settings: enSettings,
    terminal: enTerminal,
  },
  "zh-CN": {
    browser: zhBrowser,
    chat: zhChat,
    common: zhCommon,
    compute: zhCompute,
    errors: zhErrors,
    diff: zhDiff,
    inspector: zhInspector,
    native: zhNative,
    navigation: zhNavigation,
    plugins: zhPlugins,
    schedules: zhSchedules,
    settings: zhSettings,
    terminal: zhTerminal,
  },
} as const;
