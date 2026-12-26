import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { parseSshConfigContent, parseSshConfigFile } from "../src/config-parser.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eta-ssh-config-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("config-parser", () => {
  it("parses multi-alias hosts, wildcards, first-match-wins, quotes, and Match boundaries", () => {
    const content = `
# Global default
Host prod-a prod-b
  HostName 10.0.1.10
  User deploy
  Port=2222
  IdentityFile "~/.ssh/id_prod" # inline comment

Host prod-a
  HostName 10.0.1.99
  User ignored-second-user
  IdentityFile ~/.ssh/id_extra

Host *.internal !skip.internal
  ProxyJump bastion.example.com

Host db.internal skip.internal
  HostName 10.0.2.20

Match host prod-a exec "true"
  User match-should-not-leak
  Port 9999

Host *
  User fallback-user
  Port 22
  ForwardAgent yes
`;

    const hosts = parseSshConfigContent(content, { homeDir: "/home/tester" });
    const byAlias = new Map(hosts.map((h) => [h.alias, h]));

    expect([...byAlias.keys()]).toEqual(["prod-a", "prod-b", "db.internal", "skip.internal"]);

    expect(byAlias.get("prod-a")).toMatchObject({
      alias: "prod-a",
      hostName: "10.0.1.10",
      user: "deploy",
      port: 2222,
      identityFiles: ["/home/tester/.ssh/id_prod", "/home/tester/.ssh/id_extra"],
      forwardAgent: true,
    });

    expect(byAlias.get("db.internal")).toMatchObject({
      alias: "db.internal",
      hostName: "10.0.2.20",
      user: "fallback-user",
      port: 22,
      proxyJump: "bastion.example.com",
    });

    expect(byAlias.get("skip.internal")?.proxyJump).toBeUndefined();
  });

  it("handles prototype-property host aliases safely as own keys", () => {
    const content = `
Host constructor __proto__ toString
  HostName 192.0.2.10
  User alice
`;
    const hosts = parseSshConfigContent(content, { homeDir: "/home/tester" });
    expect(hosts.map((h) => h.alias)).toEqual(["constructor", "__proto__", "toString"]);
    expect(hosts.every((h) => h.hostName === "192.0.2.10" && h.user === "alice")).toBe(true);
  });

  it("follows Include globs recursively and guards against include cycles", async () => {
    const home = await makeTempDir();
    const sshDir = join(home, ".ssh");
    const confDir = join(sshDir, "conf.d");
    await mkdir(confDir, { recursive: true });

    await writeFile(
      join(sshDir, "config"),
      `Include conf.d/*.conf\n\nHost main-box\n  HostName 10.1.1.1\n`,
    );
    await writeFile(
      join(confDir, "a.conf"),
      `Include ../config\nHost gpu-1\n  HostName 10.1.2.3\n  User ubuntu\n`,
    );
    await writeFile(join(confDir, "b.conf"), `Host * \n  Port 2200\n`);

    const hosts = await parseSshConfigFile(join(sshDir, "config"), { homeDir: home });
    const byAlias = new Map(hosts.map((h) => [h.alias, h]));
    expect(byAlias.get("gpu-1")).toMatchObject({
      alias: "gpu-1",
      hostName: "10.1.2.3",
      user: "ubuntu",
      port: 2200,
    });
    expect(byAlias.get("main-box")).toMatchObject({
      alias: "main-box",
      hostName: "10.1.1.1",
      port: 2200,
    });
  });
});
