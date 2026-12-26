import type { Credential, CredentialStore } from "@earendil-works/pi-ai";
import type {
  WebSearchAuthSource,
  WebSearchMode,
  WebSearchModelProviderId,
  WebSearchProviderId,
  WebSearchRecency,
  WebSearchResultItem,
} from "../../../shared/web-search.ts";
import type { FetchImpl } from "../http.ts";

export type WebSearchErrorKind =
  | "rate_limit"
  | "quota"
  | "auth"
  | "upstream"
  | "timeout"
  | "aborted"
  | "unconfigured";

export class WebSearchProviderError extends Error {
  readonly providerId: WebSearchProviderId;
  readonly kind: WebSearchErrorKind;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(options: {
    readonly providerId: WebSearchProviderId;
    readonly kind: WebSearchErrorKind;
    readonly message: string;
    readonly status?: number;
    readonly retryAfterMs?: number;
    readonly cause?: unknown;
  }) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "WebSearchProviderError";
    this.providerId = options.providerId;
    this.kind = options.kind;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
  }
}

export interface NormalizedWebSearchQuery {
  readonly query: string;
  readonly maxResults: number;
  readonly mode: WebSearchMode;
  readonly recency?: WebSearchRecency;
  readonly includeDomains: readonly string[];
  readonly excludeDomains: readonly string[];
}

export interface WebSearchAdapterContext {
  readonly fetchImpl: FetchImpl;
  readonly userAgent: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs: number;
  readonly now: () => number;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly credentials?: CredentialStore;
  readonly searxngUrl?: string;
  readonly searchModels?: Readonly<Partial<Record<WebSearchModelProviderId, string>>>;
}

export interface WebSearchAvailability {
  readonly available: boolean;
  readonly authSource: WebSearchAuthSource;
}

export interface WebSearchAdapter {
  readonly id: WebSearchProviderId;
  readonly name: string;
  readonly category: "search" | "native";
  readonly requiresKey: boolean;
  readonly defaultModel?: string;
  availability(ctx: WebSearchAdapterContext): Promise<WebSearchAvailability>;
  search(
    input: NormalizedWebSearchQuery,
    ctx: WebSearchAdapterContext,
  ): Promise<readonly WebSearchResultItem[]>;
}

export async function readStoredCredential(
  store: CredentialStore | undefined,
  providerId: string,
  signal?: AbortSignal,
): Promise<Credential | undefined> {
  if (!store) return undefined;
  try {
    return await store.read(providerId, signal ? { signal } : undefined);
  } catch {
    return undefined;
  }
}

export function extractApiKey(credential: Credential | undefined): string | undefined {
  if (!credential) return undefined;
  if (
    credential.type === "api_key" &&
    typeof credential.key === "string" &&
    credential.key.trim()
  ) {
    return credential.key;
  }
  return undefined;
}

export function extractBearerToken(credential: Credential | undefined): string | undefined {
  if (!credential) return undefined;
  if (
    credential.type === "api_key" &&
    typeof credential.key === "string" &&
    credential.key.trim()
  ) {
    return credential.key;
  }
  if (
    credential.type === "oauth" &&
    typeof credential.access === "string" &&
    credential.access.trim()
  ) {
    return credential.access;
  }
  return undefined;
}
