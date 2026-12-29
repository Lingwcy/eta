import type { BrowserEmulation } from "./protocol.ts";

type Command = readonly [method: string, params: Record<string, unknown>];

const DEVICES = {
  iphone: {
    width: 390,
    height: 844,
    scale: 3,
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
  },
  android: {
    width: 412,
    height: 915,
    scale: 2.625,
    userAgent:
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
  },
  ipad: {
    width: 820,
    height: 1180,
    scale: 2,
    userAgent:
      "Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
  },
  desktop: undefined,
} as const;

/** Bytes per second and milliseconds, as in Chrome's own presets. */
const NETWORKS = {
  offline: { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
  "slow-3g": {
    offline: false,
    latency: 2000,
    downloadThroughput: 50_000,
    uploadThroughput: 50_000,
  },
  "fast-3g": {
    offline: false,
    latency: 560,
    downloadThroughput: 180_000,
    uploadThroughput: 84_000,
  },
  online: { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 },
} as const;

/** A new device replaces the size chosen before it. */
export function mergeEmulation(
  current: BrowserEmulation,
  change: BrowserEmulation,
): BrowserEmulation {
  const { width: _width, height: _height, mobile: _mobile, ...rest } = current;
  return { ...(change.device ? rest : current), ...change };
}

/** The window the page should believe it has, or undefined for the real one. */
export function emulatedScreen(emulation: BrowserEmulation) {
  const device = emulation.device && DEVICES[emulation.device];
  const { width = device?.width, height = device?.height } = emulation;
  if (width === undefined && height === undefined) return undefined;
  return {
    width: width ?? 1280,
    height: height ?? 800,
    deviceScaleFactor: device?.scale ?? 0,
    mobile: emulation.mobile ?? device !== undefined,
  };
}

/** `scale` only changes how large the page is drawn, not what it believes. */
export function screenCommand(emulation: BrowserEmulation, scale = 1): Command {
  const screen = emulatedScreen(emulation);
  return screen
    ? ["Emulation.setDeviceMetricsOverride", { ...screen, scale }]
    : ["Emulation.clearDeviceMetricsOverride", {}];
}

/** Everything besides the screen; unlike it, these apply to every process of the page. */
export function emulationCommands(emulation: BrowserEmulation): Command[] {
  const device = emulation.device && DEVICES[emulation.device];
  return [
    ["Emulation.setTouchEmulationEnabled", { enabled: emulatedScreen(emulation)?.mobile ?? false }],
    // An empty value restores the browser's own.
    ["Emulation.setUserAgentOverride", { userAgent: device?.userAgent ?? "" }],
    [
      "Emulation.setEmulatedMedia",
      {
        features: [
          { name: "prefers-color-scheme", value: emulation.colorScheme ?? "" },
          { name: "prefers-reduced-motion", value: emulation.reducedMotion ? "reduce" : "" },
        ],
      },
    ],
    ["Network.emulateNetworkConditions", NETWORKS[emulation.network ?? "online"]],
    ["Emulation.setCPUThrottlingRate", { rate: emulation.cpuSlowdown ?? 1 }],
  ];
}
