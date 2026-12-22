export interface DesktopPluginToolInfo {
  readonly name: string;
  readonly label?: string;
  readonly description: string;
}

export interface DesktopPluginTaskProgress {
  readonly kind: "install" | "uninstall";
  readonly phase: "downloading-pixi" | "installing-env" | "post-install" | "uninstalling";
  readonly step: number;
  readonly totalSteps: number;
  readonly detail?: string;
}

export interface DesktopPluginRuntimeInfo {
  readonly kind: "pixi" | "none";
  readonly installed: boolean;
  readonly binaryAvailable: boolean;
  readonly estimatedSize?: string;
  readonly manifestPath?: string;
  readonly runtimeDir?: string;
}

export interface DesktopPluginHealthResult {
  readonly ok: boolean;
  readonly summary: string;
  readonly details?: Record<string, unknown>;
}

export interface DesktopPluginInfo {
  readonly id: string;
  readonly name: string;
  readonly nameZh?: string;
  readonly version: string;
  readonly publisher?: string;
  readonly license?: string;
  readonly icon?: string;
  readonly description: string;
  readonly descriptionZh?: string;
  readonly category?: string;
  readonly tags: readonly string[];
  readonly readme?: string;
  readonly readmeZh?: string;
  readonly rootDir: string;
  readonly enabled: boolean;
  readonly status: "disabled" | "enabled" | "error";
  readonly error?: string;
  readonly samplePrompt?: string;
  readonly samplePromptZh?: string;
  readonly tools: readonly DesktopPluginToolInfo[];
  readonly declaredTools: readonly DesktopPluginToolInfo[];
  readonly skillCount: number;
  readonly supportsHealthCheck: boolean;
  readonly canUninstall: boolean;
  readonly removablePackage: boolean;
  readonly runtime?: DesktopPluginRuntimeInfo;
  readonly task?: DesktopPluginTaskProgress;
}

export interface DesktopPluginsSnapshot {
  readonly plugins: readonly DesktopPluginInfo[];
  readonly searchRoots: readonly string[];
}
