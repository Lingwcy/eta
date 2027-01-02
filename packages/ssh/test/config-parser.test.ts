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

  it("scopes Include directives inside a Host stanza without leaking to unrelated hosts", async () => {
    const home = await makeTempDir();
    const sshDir = join(home, ".ssh");
    await mkdir(sshDir, { recursive: true });

    await writeFile(
      join(sshDir, "config"),
      [
        "Host prod-box",
        "  HostName 10.2.0.1",
        "  Include prod-extra.conf",
        "",
        "Host dev-box",
        "  HostName 10.2.0.2",
        "  Include shared.conf",
        "",
        "Host qa-box",
        "  HostName 10.2.0.3",
        "  Include shared.conf",
      ].join("\n"),
    );
    await writeFile(
      join(sshDir, "prod-extra.conf"),
      ["User root", "ProxyJump bastion.prod", "Host *", "  Port 2222"].join("\n"),
    );
    await writeFile(join(sshDir, "shared.conf"), "User ci\n");

    const hosts = await parseSshConfigFile(join(sshDir, "config"), { homeDir: home });
    const byAlias = new Map(hosts.map((h) => [h.alias, h]));

    expect(byAlias.get("prod-box")).toMatchObject({
      hostName: "10.2.0.1",
      user: "root",
      proxyJump: "bastion.prod",
      port: 2222,
    });
    expect(byAlias.get("dev-box")).toMatchObject({
      hostName: "10.2.0.2",
      user: "ci",
    });
    expect(byAlias.get("dev-box")?.proxyJump).toBeUndefined();
    expect(byAlias.get("dev-box")?.port).toBeUndefined();
    // Repeated Include under another Host stanza still applies (not suppressed by global visited set).
    expect(byAlias.get("qa-box")).toMatchObject({
      hostName: "10.2.0.3",
      user: "ci",
    });
  });

  it("preserves OpenSSH first-match-wins precedence across Include inside a Host stanza and spaced '=' syntax", async () => {
    const home = await makeTempDir();
    const sshDir = join(home, ".ssh");
    await mkdir(sshDir, { recursive: true });

    await writeFile(
      join(sshDir, "config"),
      [
        "Host prod",
        "  HostName = 10.9.0.1",
        "  Include prod-override.conf",
        "  User = fallback-user",
        "  Port = 2299",
      ].join("\n"),
    );
    await writeFile(join(sshDir, "prod-override.conf"), "User = prod-admin\n");

    const hosts = await parseSshConfigFile(join(sshDir, "config"), { homeDir: home });
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toMatchObject({
      alias: "prod",
      hostName: "10.9.0.1",
      user: "prod-admin",
      port: 2299,
    });
  });

  it("evaluates multi-wildcard host patterns in linear time without backtracking stalls", () => {
    const pattern = `${"*a".repeat(25)}b`;
    const alias = "a".repeat(60);
    const content = `Host ${pattern}\n  User slow\n\nHost ${alias}\n  HostName 10.0.0.1\n`;
    const started = Date.now();
    const hosts = parseSshConfigContent(content, { homeDir: "/home/tester" });
    expect(Date.now() - started).toBeLessThan(200);
    expect(hosts.find((h) => h.alias === alias)?.user).toBeUndefined();
  });

  it("honors first-match-wins for ProxyJump none against later Host * stanzas and excludes self-negated Host patterns", async () => {
    const content = [
      "Host direct-box",
      "  HostName 10.0.0.5",
      "  ProxyJump none",
      "",
      "Host jump-box",
      "  HostName 10.0.0.6",
      "",
      "Host skipped-box !skipped-*",
      "  HostName 10.0.0.7",
      "",
      "Host *",
      "  ProxyJump bastion.corp",
    ].join("\n");

    const fromContent = parseSshConfigContent(content, { homeDir: "/home/tester" });
    expect(fromContent.map((h) => h.alias)).toEqual(["direct-box", "jump-box"]);
    expect(fromContent[0]).toMatchObject({ alias: "direct-box", hostName: "10.0.0.5" });
    expect(fromContent[0]?.proxyJump).toBeUndefined();
    expect(fromContent[1]).toMatchObject({
      alias: "jump-box",
      hostName: "10.0.0.6",
      proxyJump: "bastion.corp",
    });

    const home = await makeTempDir();
    const sshDir = join(home, ".ssh");
    await mkdir(sshDir, { recursive: true });
    await writeFile(join(sshDir, "config"), content);
    const fromFile = await parseSshConfigFile(join(sshDir, "config"), { homeDir: home });
    expect(fromFile.map((h) => h.alias)).toEqual(["direct-box", "jump-box"]);
    expect(fromFile[0]?.proxyJump).toBeUndefined();
    expect(fromFile[1]?.proxyJump).toBe("bastion.corp");
  });
});
