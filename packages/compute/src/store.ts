import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import {
  ComputeError,
  DEFAULT_COST_GUARD_POLICY,
  type ComputeAccount,
  type ComputeAuthStrategy,
  type ComputeCostGuardPolicy,
} from "./types.ts";
import { normalizeCostGuardPolicy } from "./guard.ts";

export interface PersistedComputeState {
  version: 1;
  activeAccountId: string | null;
  accounts: ComputeAccount[];
}

export function defaultColabConfigPath(): string {
  return join(homedir(), ".config", "colab-cli", "sessions.json");
}

function isAuthStrategy(value: unknown): value is ComputeAuthStrategy {
  return value === "oauth2" || value === "adc";
}

function parseAccount(value: unknown): ComputeAccount | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    record.id.length === 0 ||
    record.provider !== "colab" ||
    typeof record.label !== "string" ||
    record.label.length === 0 ||
    !isAuthStrategy(record.authStrategy) ||
    typeof record.configPath !== "string" ||
    record.configPath.length === 0 ||
    (record.oauthConfigPath !== undefined && typeof record.oauthConfigPath !== "string") ||
    typeof record.connected !== "boolean"
  ) {
    return null;
  }
  const costGuard = normalizeCostGuardPolicy(
    record.costGuard && typeof record.costGuard === "object"
      ? (record.costGuard as Partial<ComputeCostGuardPolicy>)
      : undefined,
    DEFAULT_COST_GUARD_POLICY,
  );
  return {
    id: record.id,
    provider: "colab",
    label: record.label,
    authStrategy: record.authStrategy,
    configPath: record.configPath,
    ...(record.oauthConfigPath ? { oauthConfigPath: record.oauthConfigPath } : {}),
    connected: record.connected,
    ...(typeof record.lastCheckedAt === "number" ? { lastCheckedAt: record.lastCheckedAt } : {}),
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
    const accounts: ComputeAccount[] = [];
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
    await mkdir(dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(tempPath, this.filePath);
  }
}
