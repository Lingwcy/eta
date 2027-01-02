import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, expect, test } from "vite-plus/test";
import { AppPathsService } from "@eta/core/platform/app-paths";
import { CatalogService } from "@eta/core/service/catalog/index";
import { CatalogStorageError, CatalogStoreService } from "@eta/core/service/catalog/json-store";
import { WorkspaceAccessService } from "@eta/core/service/git/workspace-access";
import { WorkspaceService } from "@eta/core/service/workspaces/index";
import { WorkspaceOwnershipService } from "@eta/core/service/workspaces/ownership";

const directories: string[] = [];
const runtimes: ManagedRuntime.ManagedRuntime<WorkspaceService | CatalogService, unknown>[] = [];

afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function setup(storeOverride?: Layer.Layer<CatalogStoreService>) {
  const directory = await mkdtemp(join(tmpdir(), "eta-workspace-service-"));
  directories.push(directory);
  const temporaryRoot = join(directory, "temporary");
  const pathsLayer = AppPathsService.layer(join(directory, "data"), temporaryRoot);
  const storeLayer = storeOverride ?? CatalogStoreService.layer.pipe(Layer.provide(pathsLayer));
  const catalogLayer = CatalogService.layer.pipe(Layer.provide(storeLayer));
  const accessLayer = Layer.succeed(WorkspaceAccessService, {
    reason: () => Effect.succeed(undefined),
    removing: () => false,
    reserveRemoval: () => () => {},
  });
  const runtime = ManagedRuntime.make(
    WorkspaceService.layer.pipe(
      Layer.provideMerge(catalogLayer),
      Layer.provide(accessLayer),
      Layer.provide(pathsLayer),
      Layer.provide(WorkspaceOwnershipService.layer),
    ),
  );
  runtimes.push(runtime);
  const workspaces = await runtime.runPromise(WorkspaceService);
  const catalog = await runtime.runPromise(CatalogService);
  return { directory, temporaryRoot, runtime, workspaces, catalog };
}

async function listEntries(root: string) {
  return readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
}

test("concurrent temporary() calls with the same requestId converge on one workspace and clean up orphan directories", async () => {
  const { runtime, workspaces, catalog, temporaryRoot } = await setup();
  const results = await Promise.all(
    Array.from({ length: 5 }, () => runtime.runPromise(workspaces.temporary("req-concurrent"))),
  );

  const first = results[0]!;
  for (const workspace of results) {
    expect(workspace).toEqual(first);
  }
  expect((await runtime.runPromise(catalog.read)).workspaces).toEqual([first]);
  expect(await listEntries(temporaryRoot)).toHaveLength(1);
});

test("temporary() cleans up its allocated directory when catalog persistence fails", async () => {
  const failingStore = Layer.succeed(CatalogStoreService, {
    load: Effect.succeed({
      version: 2,
      projects: [],
      workspaces: [],
      threads: [],
    }),
    save: () =>
      Effect.fail(
        new CatalogStorageError({
          operation: "write",
          path: "/virtual/catalog.json",
          cause: new Error("disk full"),
          message: "Failed to write catalog /virtual/catalog.json.",
        }),
      ),
  });
  const { runtime, workspaces, catalog, temporaryRoot } = await setup(failingStore);

  await expect(runtime.runPromise(workspaces.temporary("req-fail"))).rejects.toThrow();
  expect((await runtime.runPromise(catalog.read)).workspaces).toEqual([]);
  expect(await listEntries(temporaryRoot)).toEqual([]);
});

test("temporary() treats empty requestId as omitted instead of deduplicating", async () => {
  const { runtime, workspaces, temporaryRoot } = await setup();
  const first = await runtime.runPromise(workspaces.temporary(""));
  const second = await runtime.runPromise(workspaces.temporary(""));

  expect(first.id).not.toBe(second.id);
  expect(first.cwd).not.toBe(second.cwd);
  expect(first.kind === "temporary" ? first.requestId : "unexpected").toBeUndefined();
  expect(second.kind === "temporary" ? second.requestId : "unexpected").toBeUndefined();
  expect(await listEntries(temporaryRoot)).toHaveLength(2);
});
