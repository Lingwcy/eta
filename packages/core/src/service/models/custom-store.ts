import type { MutableModels } from "@earendil-works/pi-ai";
import { Context, Effect, Layer, Schema, SynchronizedRef } from "effect";
import { AppPathsService } from "../../platform/app-paths.ts";
import {
  CustomProvidersFileSchema,
  toCustomProviderSummary,
  type CustomProviderConfig,
  type CustomProviderDiscoveredModel,
  type CustomProviderSaveInput,
  type CustomProviderSummary,
  type CustomProviderTestInput,
  type CustomProviderTestResult,
} from "../../shared/custom-providers.ts";
import { adapter, CoreError } from "../errors.ts";
import { readJson, writeJson } from "../json-file.ts";
import {
  allocateCustomProviderId,
  createCustomProvider,
  probeCustomProvider,
  resolveCustomProviderDraft,
  validatePersistedCustomProvider,
} from "./custom.ts";

interface CustomProviderRecord {
  readonly config: CustomProviderConfig;
  readonly revision: number;
}

interface CustomProviderStoreState {
  readonly corrupt: boolean;
  readonly records: ReadonlyArray<CustomProviderRecord>;
}

const STARTUP_REFRESH_TIMEOUT_MS = 5_000;
const MANUAL_REFRESH_TIMEOUT_MS = 10_000;
const MAX_TIMER_MS = 2_147_483_647;

function normalizeTimeoutMs(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_TIMER_MS, Math.max(1, Math.floor(value)));
}

export interface CustomProviderServiceOptions {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly ttlMs?: number;
}

function trySync<A>(
  run: () => A,
  fallbackCode: CoreError["code"],
  fallbackMessage: string,
): Effect.Effect<A, CoreError> {
  return Effect.try({
    try: run,
    catch: (error) =>
      error instanceof CoreError
        ? error
        : new CoreError({ code: fallbackCode, message: fallbackMessage }),
  });
}

export class CustomProviderService extends Context.Service<
  CustomProviderService,
  {
    readonly list: Effect.Effect<ReadonlyArray<CustomProviderSummary>>;
    attachCatalog(
      models: MutableModels,
      options?: { readonly refresh?: boolean; readonly timeoutMs?: number },
    ): Effect.Effect<void>;
    save(input: CustomProviderSaveInput): Effect.Effect<CustomProviderSummary, CoreError>;
    remove(id: string): Effect.Effect<void, CoreError>;
    test(input: CustomProviderTestInput): Effect.Effect<CustomProviderTestResult, CoreError>;
    refresh(id: string): Effect.Effect<CustomProviderSummary, CoreError>;
    subscribe(listener: () => void): () => void;
  }
>()("eta/core/service/models/CustomProviderService") {
  static readonly layerWith = (options: CustomProviderServiceOptions = {}) =>
    Layer.effect(
      CustomProviderService,
      Effect.gen(function* () {
        const { customProvidersPath } = yield* AppPathsService;
        const now = options.now ?? Date.now;
        let nextRevision = 1;

        const initial = yield* Effect.gen(function* () {
          const raw = yield* adapter("无法读取自定义服务配置", () => readJson(customProvidersPath));
          if (raw === undefined) {
            return { corrupt: false, records: [] as CustomProviderRecord[] };
          }
          const decoded = yield* Schema.decodeUnknownEffect(CustomProvidersFileSchema)(raw).pipe(
            Effect.mapError(
              () =>
                new CoreError({
                  code: "StorageCorrupt",
                  message: "自定义服务配置文件格式或版本无效",
                }),
            ),
          );
          const seen = new Set<string>();
          const records: CustomProviderRecord[] = [];
          for (const entry of decoded.providers) {
            const validated = yield* trySync(
              () => validatePersistedCustomProvider(entry),
              "StorageCorrupt",
              "自定义服务配置文件格式无效",
            );
            if (seen.has(validated.id)) {
              return yield* new CoreError({
                code: "StorageCorrupt",
                message: "自定义服务配置文件包含重复的服务 ID",
              });
            }
            seen.add(validated.id);
            records.push({ config: validated, revision: nextRevision++ });
          }
          return { corrupt: false, records };
        }).pipe(
          Effect.catch(() =>
            Effect.logWarning(
              "Custom provider configuration is invalid or unreadable; built-in providers remain available",
            ).pipe(Effect.as<CustomProviderStoreState>({ corrupt: true, records: [] })),
          ),
        );

        const state = yield* SynchronizedRef.make<CustomProviderStoreState>(initial);
        const listeners = new Set<() => void>();
        yield* Effect.addFinalizer(() => Effect.sync(() => listeners.clear()));
        let catalog: MutableModels | undefined;
        let reservedRuntimeIds = new Set<string>();

        const notify = () => {
          for (const listener of Array.from(listeners)) {
            try {
              listener();
            } catch {
              /* Subscribers cannot roll back committed state. */
            }
          }
        };

        const persist = (records: ReadonlyArray<CustomProviderRecord>) =>
          adapter("无法保存自定义服务配置", () =>
            writeJson(customProvidersPath, {
              version: 1 as const,
              providers: records.map((record) => record.config),
            }),
          );

        const commitDiscovery = (
          id: string,
          ownerRevision: number,
          outcome:
            | {
                readonly ok: true;
                readonly models: CustomProviderDiscoveredModel[];
                readonly at: number;
              }
            | { readonly ok: false; readonly error: string; readonly at: number },
        ) =>
          SynchronizedRef.modifyEffect(
            state,
            Effect.fnUntraced(function* (current) {
              if (current.corrupt) return [false, current] as const;
              const index = current.records.findIndex(
                (record) => record.config.id === id && record.revision === ownerRevision,
              );
              if (index < 0) return [false, current] as const;
              const target = current.records[index]!;
              const { lastDiscoveryError: _cleared, ...baseConfig } = target.config;
              const nextConfig: CustomProviderConfig = outcome.ok
                ? {
                    ...baseConfig,
                    cachedModels: outcome.models,
                    lastDiscoveryAt: outcome.at,
                  }
                : {
                    ...target.config,
                    lastDiscoveryAt: outcome.at,
                    lastDiscoveryError: outcome.error,
                  };
              const nextRecords = current.records.map((record, i) =>
                i === index ? { ...record, config: nextConfig } : record,
              );
              yield* persist(nextRecords).pipe(Effect.catch(() => Effect.void));
              return [true, { ...current, records: nextRecords }] as const;
            }),
          ).pipe(
            Effect.uninterruptible,
            Effect.tap((changed) =>
              Effect.sync(() => {
                if (changed) notify();
              }),
            ),
            Effect.asVoid,
          );

        const registerInCatalog = (models: MutableModels, record: CustomProviderRecord) => {
          const provider = createCustomProvider(record.config, {
            fetch: options.fetch,
            now,
            ttlMs: options.ttlMs,
            onDiscovery: (outcome) =>
              Effect.runPromise(commitDiscovery(record.config.id, record.revision, outcome)),
          });
          models.setProvider(provider);
        };

        const findRecord = (records: ReadonlyArray<CustomProviderRecord>, id: string) =>
          records.find((record) => record.config.id === id);

        return CustomProviderService.of({
          list: SynchronizedRef.get(state).pipe(
            Effect.map((current) =>
              current.records.map((record) => toCustomProviderSummary(record.config)),
            ),
          ),

          subscribe: (listener) => {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },

          attachCatalog: Effect.fn("CustomProviderService.attachCatalog")(function* (
            models: MutableModels,
            attachOptions?: { readonly refresh?: boolean; readonly timeoutMs?: number },
          ) {
            const discoverable = yield* SynchronizedRef.modify(state, (current) => {
              const customIds = new Set(current.records.map((record) => record.config.id));
              reservedRuntimeIds = new Set(
                models
                  .getProviders()
                  .map((provider) => provider.id.toLowerCase())
                  .filter((id) => !customIds.has(id)),
              );
              catalog = models;
              const toRefresh: string[] = [];
              for (const record of current.records) {
                if (reservedRuntimeIds.has(record.config.id.toLowerCase())) continue;
                registerInCatalog(models, record);
                if (record.config.modelDiscovery) toRefresh.push(record.config.id);
              }
              return [toRefresh, current] as const;
            }).pipe(Effect.uninterruptible);

            if (attachOptions?.refresh === false || discoverable.length === 0) return;

            const timeoutMs = normalizeTimeoutMs(
              attachOptions?.timeoutMs,
              STARTUP_REFRESH_TIMEOUT_MS,
            );
            yield* Effect.tryPromise((signal) =>
              models.refresh({
                providers: discoverable,
                force: true,
                signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
              }),
            ).pipe(
              Effect.flatMap((result) =>
                result.errors.size > 0 || result.aborted
                  ? Effect.logWarning(
                      "Some custom provider model discoveries failed during startup; cached and built-in models remain available",
                    )
                  : Effect.void,
              ),
              Effect.catch(() =>
                Effect.logWarning(
                  "Custom provider startup model discovery failed; cached and built-in models remain available",
                ),
              ),
            );
          }),

          save: Effect.fn("CustomProviderService.save")(function* (input: CustomProviderSaveInput) {
            const committed = yield* SynchronizedRef.modifyEffect(
              state,
              Effect.fnUntraced(function* (current) {
                if (current.corrupt) {
                  return yield* new CoreError({
                    code: "StorageCorrupt",
                    message: "现有自定义服务配置文件已损坏，已阻止覆盖以保护原有数据",
                  });
                }
                const existingRecord =
                  input.id !== undefined ? findRecord(current.records, input.id) : undefined;
                if (input.id !== undefined && !existingRecord) {
                  return yield* new CoreError({
                    code: "NotFound",
                    message: "要更新的自定义服务不存在",
                  });
                }
                const existingIds = new Set(current.records.map((record) => record.config.id));
                const id = existingRecord
                  ? existingRecord.config.id
                  : yield* trySync(
                      () =>
                        allocateCustomProviderId(
                          input.name,
                          input.baseUrl,
                          existingIds,
                          reservedRuntimeIds,
                        ),
                      "InvalidInput",
                      "无法生成自定义服务 ID",
                    );
                const draft = yield* trySync(
                  () =>
                    resolveCustomProviderDraft(input, existingRecord?.config, {
                      id,
                      requireName: true,
                    }),
                  "InvalidInput",
                  "自定义服务配置无效",
                );
                const validated = yield* trySync(
                  () => validatePersistedCustomProvider(draft, reservedRuntimeIds, "InvalidInput"),
                  "InvalidInput",
                  "自定义服务配置无效",
                );
                const record: CustomProviderRecord = {
                  config: validated,
                  revision: nextRevision++,
                };
                const nextRecords = existingRecord
                  ? current.records.map((entry) => (entry.config.id === id ? record : entry))
                  : [...current.records, record];
                yield* persist(nextRecords);
                if (catalog) registerInCatalog(catalog, record);
                return [record, { ...current, records: nextRecords }] as const;
              }),
            ).pipe(Effect.uninterruptible);

            if (catalog && committed.config.modelDiscovery) {
              yield* Effect.tryPromise((signal) =>
                catalog!.refresh({
                  providers: [committed.config.id],
                  force: true,
                  signal: AbortSignal.any([
                    signal,
                    AbortSignal.timeout(STARTUP_REFRESH_TIMEOUT_MS),
                  ]),
                }),
              ).pipe(Effect.catch(() => Effect.void));
            }
            notify();
            const latest = findRecord(
              (yield* SynchronizedRef.get(state)).records,
              committed.config.id,
            );
            return toCustomProviderSummary((latest ?? committed).config);
          }),

          remove: Effect.fn("CustomProviderService.remove")(function* (id: string) {
            yield* SynchronizedRef.modifyEffect(
              state,
              Effect.fnUntraced(function* (current) {
                if (current.corrupt) {
                  return yield* new CoreError({
                    code: "StorageCorrupt",
                    message: "现有自定义服务配置文件已损坏，已阻止覆盖以保护原有数据",
                  });
                }
                const existing = findRecord(current.records, id);
                if (!existing) {
                  return yield* new CoreError({
                    code: "NotFound",
                    message: "自定义服务不存在",
                  });
                }
                const nextRecords = current.records.filter((record) => record.config.id !== id);
                yield* persist(nextRecords);
                catalog?.deleteProvider(id);
                return [undefined, { ...current, records: nextRecords }] as const;
              }),
            ).pipe(Effect.uninterruptible);

            notify();
          }),

          test: Effect.fn("CustomProviderService.test")(function* (input: CustomProviderTestInput) {
            const current = yield* SynchronizedRef.get(state);
            const existing =
              input.existingProviderId !== undefined
                ? findRecord(current.records, input.existingProviderId)?.config
                : undefined;
            if (input.existingProviderId !== undefined && !existing) {
              return yield* new CoreError({
                code: "NotFound",
                message: "要测试的已有自定义服务不存在",
              });
            }
            const draft = yield* trySync(
              () =>
                resolveCustomProviderDraft(input, existing, {
                  id: existing?.id ?? "custom-probe",
                  requireName: false,
                }),
              "InvalidInput",
              "自定义服务配置无效",
            );
            return yield* adapter("无法测试自定义服务连接", (signal) =>
              probeCustomProvider(draft, {
                mode: input.mode,
                testModelId: input.testModelId,
                fetch: options.fetch,
                signal,
                now,
              }),
            );
          }),

          refresh: Effect.fn("CustomProviderService.refresh")(function* (id: string) {
            const current = yield* SynchronizedRef.get(state);
            const record = findRecord(current.records, id);
            if (!record) {
              return yield* new CoreError({ code: "NotFound", message: "自定义服务不存在" });
            }
            if (!record.config.modelDiscovery) {
              return toCustomProviderSummary(record.config);
            }
            if (catalog) {
              yield* Effect.tryPromise((signal) =>
                catalog!.refresh({
                  providers: [id],
                  force: true,
                  signal: AbortSignal.any([signal, AbortSignal.timeout(MANUAL_REFRESH_TIMEOUT_MS)]),
                }),
              ).pipe(Effect.catch(() => Effect.void));
            } else {
              const result = yield* adapter("无法刷新模型列表", (signal) =>
                probeCustomProvider(record.config, {
                  mode: "discover",
                  fetch: options.fetch,
                  signal,
                  now,
                }),
              );
              yield* commitDiscovery(
                id,
                record.revision,
                result.discoveryOk
                  ? { ok: true, models: [...result.discoveredModels], at: now() }
                  : { ok: false, error: result.discoveryError ?? "无法获取模型列表", at: now() },
              );
            }
            const updated = findRecord((yield* SynchronizedRef.get(state)).records, id);
            if (!updated) {
              return yield* new CoreError({ code: "NotFound", message: "自定义服务已被移除" });
            }
            return toCustomProviderSummary(updated.config);
          }),
        });
      }),
    );

  static readonly layer = CustomProviderService.layerWith();
}
