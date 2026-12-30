import { Effect, Layer } from "effect";
import {
  createBuiltinModels,
  ModelCatalogService as CoreModelCatalogService,
} from "@eta/core/service/models/index";
import { CredentialService } from "@eta/core/service/credentials/index";
import { CustomProviderService } from "@eta/core/service/models/custom-store";
import { CoreEnvironmentService } from "@eta/core/service/environment";
import { loadMagpieProvider } from "@eta/core/service/models/magpie";

export class ModelCatalogService extends CoreModelCatalogService {
  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const { store } = yield* CredentialService;
      const customProviders = yield* CustomProviderService;
      const environment = yield* CoreEnvironmentService;
      const models = createBuiltinModels({ credentials: store });
      // Magpie owns this opt-in file. A broken integration must not prevent normal startup.
      const magpie = yield* Effect.tryPromise(() => loadMagpieProvider()).pipe(
        Effect.catch(() =>
          Effect.logWarning(
            "Magpie configuration is invalid or unreadable; integration skipped",
          ).pipe(Effect.as(undefined)),
        ),
      );
      if (magpie) {
        models.setProvider(magpie);
        // Restored threads and schedules resolve models before the client opens a picker.
        yield* Effect.tryPromise((signal) =>
          models.refresh({
            providers: ["magpie"],
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          }),
        ).pipe(
          Effect.flatMap((result) =>
            result.errors.size || result.aborted
              ? Effect.logWarning("Magpie model discovery failed; other providers remain available")
              : Effect.void,
          ),
          Effect.catch(() =>
            Effect.logWarning("Magpie model discovery failed; other providers remain available"),
          ),
        );
      }
      // Scan locally installed native harnesses (Antigravity, Codex, Pi, other ACP agents) without blocking startup.
      if (environment.harnesses) {
        const harnesses = environment.harnesses;
        yield* Effect.tryPromise((signal) =>
          harnesses.discover(AbortSignal.any([signal, AbortSignal.timeout(8000)])),
        ).pipe(
          Effect.catch(() =>
            Effect.logWarning(
              "Local external harness discovery failed; built-in providers remain available",
            ).pipe(Effect.as([])),
          ),
        );
        for (const provider of harnesses.createProviders()) {
          models.setProvider(provider);
        }
      }
      // Register user-configured custom / relay providers and populate their models before restored threads resolve them.
      yield* customProviders.attachCatalog(models);
      return CoreModelCatalogService.layerWith(models);
    }),
  );
}
