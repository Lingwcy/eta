import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import { readJson, writeJson } from "../../src/service/json-file.ts";

const directories: string[] = [];

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

test("writeJson rejects unserializable top-level values without creating or corrupting the target file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "eta-json-file-"));
  directories.push(dir);
  const file = join(dir, "state.json");
  await writeJson(file, { version: 1 });

  await expect(writeJson(file, undefined)).rejects.toMatchObject({ code: "InvalidInput" });
  await expect(writeJson(file, () => {})).rejects.toMatchObject({ code: "InvalidInput" });
  await expect(readJson(file)).resolves.toEqual({ version: 1 });
  expect(await readdir(dir)).toEqual(["state.json"]);
});

test("writeJson cleans up temporary files and preserves the original error when rename fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "eta-json-file-"));
  directories.push(dir);
  const targetDir = join(dir, "directory-target");
  await mkdir(targetDir);

  // Renaming a regular file onto a directory fails with EISDIR/EPERM; no .tmp file should linger.
  await expect(writeJson(targetDir, { ok: true })).rejects.toThrow();
  expect(await readdir(dir)).toEqual(["directory-target"]);
});
