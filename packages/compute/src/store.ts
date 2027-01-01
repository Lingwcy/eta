import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import {
  ComputeError,
  DEFAULT_COST_GUARD_POLICY,
  isComputeProviderId,
  type ComputeAuthStrategy,
  type ComputeCostGuardPolicy,
  type StoredComputeAccount,
} from "./types.ts";
import { normalizeApiBaseUrl } from "./http.ts";
import { normalizeCostGuardPolicy } from "./guard.ts";

export interface PersistedComputeState {
  version: 1;
  activeAccountId: string | null;
  accounts: StoredComputeAccount[];
}

export function defaultColabConfigPath(): string {
  return join(homedir(), ".config", "colab-cli", "sessions.json");
}

function isAuthStrategy(value: unknown): value is ComputeAuthStrategy {
  return value === "oauth2" || value === "adc" || value === "token";
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function parseAccount(value: unknown): StoredComputeAccount | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    record.id.length === 0 ||
    !isComputeProviderId(record.provider) ||
    typeof record.label !== "string" ||
    record.label.length === 0 ||
    !isAuthStrategy(record.authStrategy) ||
    typeof record.configPath !== "string" ||
    record.configPath.length === 0 ||
    !isOptionalString(record.oauthConfigPath) ||
    !isOptionalString(record.apiKey) ||
    !isOptionalString(record.apiBaseUrl) ||
    !isOptionalString(record.defaultImage) ||
    !isOptionalString(record.defaultRegion) ||
    typeof record.connected !== "boolean"
  ) {
    return null;
  }

  let normalizedBaseUrl: string | undefined;
  if (record.apiBaseUrl && record.apiBaseUrl.trim()) {
    try {
      normalizedBaseUrl = normalizeApiBaseUrl(record.apiBaseUrl, record.apiBaseUrl);
    } catch {
      return null;
    }
  }

  const costGuard = normalizeCostGuardPolicy(
    record.costGuard && typeof record.costGuard === "object"
      ? (record.costGuard as Partial<ComputeCostGuardPolicy>)
      : undefined,
    DEFAULT_COST_GUARD_POLICY,
  );
  const apiKey = record.apiKey?.trim() || undefined;
  return {
    id: record.id,
    provider: record.provider,
    label: record.label,
    authStrategy: record.authStrategy,
    configPath: record.configPath,
    ...(record.oauthConfigPath ? { oauthConfigPath: record.oauthConfigPath } : {}),
    ...(apiKey ? { apiKey, hasApiKey: true } : {}),
    ...(normalizedBaseUrl ? { apiBaseUrl: normalizedBaseUrl } : {}),
    ...(record.defaultImage?.trim() ? { defaultImage: record.defaultImage.trim() } : {}),
    ...(record.defaultRegion?.trim() ? { defaultRegion: record.defaultRegion.trim() } : {}),
    connected: record.connected,
    ...(typeof record.lastCheckedAt === "number" && Number.isFinite(record.lastCheckedAt)
      ? { lastCheckedAt: record.lastCheckedAt }
      : {}),
    ...(typeof record.lastError === "string" ? { lastError: record.lastError } : {}),
    costGuard,
  };
}

export class ComputeAccountStore {
  readonly filePath: string;

  constructor(dataRoot: string) {
    this.filePath = join(dataRoot, "compute", "accounts.json");
  }

  async load(): Promise<PersistedComputeState> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: 1, activeAccountId: null, accounts: [] };
      }
      throw new ComputeError(
        "StorageCorrupt",
        "Failed to read compute account store.",
        error instanceof Error ? error.message : String(error),
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      throw new ComputeError(
        "StorageCorrupt",
        "Compute account store contains invalid JSON.",
        error instanceof Error ? error.message : String(error),
      );
    }

    if (!parsed || typeof parsed !== "object") {
      throw new ComputeError("StorageCorrupt", "Compute account store format is invalid.");
    }
    const record = parsed as Record<string, unknown>;
    if (record.version !== 1 || !Array.isArray(record.accounts)) {
      throw new ComputeError(
        "StorageCorrupt",
        "Compute account store version or accounts invalid.",
      );
    }
    const accounts: StoredComputeAccount[] = [];
    for (const entry of record.accounts) {
      const account = parseAccount(entry);
      if (!account) {
        throw new ComputeError(
          "StorageCorrupt",
          "Compute account store contains invalid account entry.",
        );
      }
      accounts.push(account);
    }
    const activeAccountId =
      record.activeAccountId === null || typeof record.activeAccountId === "string"
        ? record.activeAccountId
        : null;
    return {
      version: 1,
      activeAccountId,
      accounts,
    };
  }

  async save(state: PersistedComputeState): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      await rename(tempPath, this.filePath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }
  }
}
