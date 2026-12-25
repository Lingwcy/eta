import type { ComputeSnapshot } from "@eta/compute/types";
import type { DesktopPluginsSnapshot } from "../../../../src/shared/plugins.ts";

const computeCache = new WeakMap<object, ComputeSnapshot>();
const computePending = new WeakMap<object, Promise<void>>();
const pluginsCache = new WeakMap<object, DesktopPluginsSnapshot>();
const pluginsPending = new WeakMap<object, Promise<void>>();

function currentBridge(): Window["eta"] | undefined {
  return typeof window === "undefined" ? undefined : window.eta;
}

export function readCachedComputeSnapshot(): ComputeSnapshot | null {
  const bridge = currentBridge();
  return bridge ? (computeCache.get(bridge) ?? null) : null;
}

export function writeCachedComputeSnapshot(
  bridge: Window["eta"] | undefined,
  snapshot: ComputeSnapshot,
): void {
  if (bridge && currentBridge() === bridge) computeCache.set(bridge, snapshot);
}

/** Pre-warms the local compute snapshot so switching to Compute paints data on frame one. */
export function warmComputeSnapshot(): void {
  const bridge = currentBridge();
  if (!bridge || typeof bridge.computeSnapshot !== "function") return;
  if (computeCache.has(bridge) || computePending.has(bridge)) return;
  const request = Promise.resolve(bridge.computeSnapshot())
    .then((next) => {
      if (next && currentBridge() === bridge && !computeCache.has(bridge)) {
        computeCache.set(bridge, next);
      }
    })
    .catch(() => {})
    .finally(() => {
      if (computePending.get(bridge) === request) computePending.delete(bridge);
    });
  computePending.set(bridge, request);
}

export function readCachedPluginsSnapshot(): DesktopPluginsSnapshot | null {
  const bridge = currentBridge();
  return bridge ? (pluginsCache.get(bridge) ?? null) : null;
}

export function writeCachedPluginsSnapshot(
  bridge: Window["eta"] | undefined,
  snapshot: DesktopPluginsSnapshot,
): void {
  if (bridge && currentBridge() === bridge) pluginsCache.set(bridge, snapshot);
}

/** Pre-warms the local plugins snapshot so switching to Plugins paints data on frame one. */
export function warmPluginsSnapshot(): void {
  const bridge = currentBridge();
  if (!bridge || typeof bridge.pluginsSnapshot !== "function") return;
  if (pluginsCache.has(bridge) || pluginsPending.has(bridge)) return;
  const request = Promise.resolve(bridge.pluginsSnapshot())
    .then((next) => {
      if (next && currentBridge() === bridge && !pluginsCache.has(bridge)) {
        pluginsCache.set(bridge, next);
      }
    })
    .catch(() => {})
    .finally(() => {
      if (pluginsPending.get(bridge) === request) pluginsPending.delete(bridge);
    });
  pluginsPending.set(bridge, request);
}
