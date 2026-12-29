import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { listSshRemoteDirectories } from "../src/transport.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eta-ssh-transport-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("SSH transport listSshRemoteDirectories", () => {
  it("rejects immediately without spawning ssh when signal is already aborted", async () => {
    const dir = await makeTempDir();
    const marker = join(dir, "spawned");
    const fakeSsh = join(dir, "fake-ssh");
    await writeFile(
      fakeSsh,
      `#!/usr/bin/env node\nconst fs = require("node:fs");\nfs.writeFileSync(${JSON.stringify(marker)}, "ran");\nsetTimeout(() => {}, 5000);\n`,
      "utf8",
    );
    await chmod(fakeSsh, 0o755);

    const controller = new AbortController();
    controller.abort();

    await expect(
      listSshRemoteDirectories({ target: "example-host" }, "~", {
        sshBinary: fakeSsh,
        signal: controller.signal,
        multiplex: false,
      }),
    ).rejects.toThrow(/cancelled/i);

    await expect(import("node:fs/promises").then((fs) => fs.stat(marker))).rejects.toThrow();
  });

  it("parses directory listings even when remote shell startup prints banner text to stdout", async () => {
    const dir = await makeTempDir();
    const fakeSsh = join(dir, "fake-ssh");
    await writeFile(
      fakeSsh,
      `#!/usr/bin/env node
process.stdout.write("Welcome to remote host!\\n");
process.stdout.write("\\0__ETA_DIR__=/srv/app\\0d:src\\0f:README.md\\0");
`,
      "utf8",
    );
    await chmod(fakeSsh, 0o755);

    const listing = await listSshRemoteDirectories({ target: "example-host" }, "/srv/app", {
      sshBinary: fakeSsh,
      multiplex: false,
    });

    expect(listing).toEqual({
      path: "/srv/app",
      parent: "/srv",
      entries: [
        { name: "src", path: "/srv/app/src", kind: "dir", hidden: false },
        { name: "README.md", path: "/srv/app/README.md", kind: "file", hidden: false },
      ],
    });
  });
});
