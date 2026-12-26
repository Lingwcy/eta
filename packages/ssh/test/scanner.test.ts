import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { scanSshConfigHosts } from "../src/scanner.ts";

const tempDirs: string[] = [];

async function makeHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eta-ssh-scan-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("scanSshConfigHosts", () => {
  it("scans ~/.ssh/config and Include files in declaration order without setting configFile on default config", async () => {
    const home = await makeHome();
    const sshDir = join(home, ".ssh");
    const extraDir = join(sshDir, "conf.d");
    await mkdir(extraDir, { recursive: true });

    await writeFile(
      join(sshDir, "config"),
      [
        "Include conf.d/*.conf",
        "",
        "Host github.com",
        "  HostName github.com",
        "  User git",
        "",
        "Host win",
        "  HostName 100.93.133.113",
        "  User 15",
        "  Port 2222",
        "  IdentityFile ~/.ssh/id_ed25519_win",
        "",
        "Host *",
        "  ServerAliveInterval 60",
      ].join("\n"),
      "utf8",
    );

    await writeFile(
      join(extraDir, "work.conf"),
      ["Host prod-gpu", "  HostName 10.0.1.8", "  User ml", "  ProxyJump bastion"].join("\n"),
      "utf8",
    );

    const snapshot = await scanSshConfigHosts({
      homeDir: home,
      detectSsh: async () => "/usr/bin/ssh",
    });

    expect(snapshot.sshAvailable).toBe(true);
    expect(snapshot.isDefaultConfig).toBe(true);
    expect(snapshot.configPath).toBe(join(home, ".ssh", "config"));
    expect(snapshot.error).toBeUndefined();
    expect(snapshot.targets.map((item) => item.alias)).toEqual(["prod-gpu", "github.com", "win"]);

    const win = snapshot.targets.find((item) => item.alias === "win")!;
    expect(win).toMatchObject({
      id: "ssh-config:win",
      label: "win",
      target: "win",
      host: "100.93.133.113",
      user: "15",
      port: 2222,
      identityFiles: [join(home, ".ssh", "id_ed25519_win")],
    });
    expect(win.configFile).toBeUndefined();

    const prod = snapshot.targets.find((item) => item.alias === "prod-gpu")!;
    expect(prod.proxyJump).toBe("bastion");
    expect(prod.configFile).toBeUndefined();
  });

  it("supports custom configPath with ~ expansion and attaches configFile for ssh -F", async () => {
    const home = await makeHome();
    const customFile = join(home, ".ssh", "work_config");
    await mkdir(join(home, ".ssh"), { recursive: true });
    await writeFile(
      customFile,
      ["Host staging", "  HostName 192.168.10.20", "  User deploy", "  Port 2200"].join("\n"),
      "utf8",
    );

    const snapshot = await scanSshConfigHosts({
      homeDir: home,
      configPath: "~/.ssh/work_config",
      detectSsh: async () => "/usr/bin/ssh",
    });

    expect(snapshot.isDefaultConfig).toBe(false);
    expect(snapshot.configPath).toBe(customFile);
    expect(snapshot.error).toBeUndefined();
    expect(snapshot.targets).toHaveLength(1);
    expect(snapshot.targets[0]).toMatchObject({
      alias: "staging",
      host: "192.168.10.20",
      user: "deploy",
      port: 2200,
      configFile: customFile,
    });
  });

  it("returns empty targets without error when default ~/.ssh/config is absent, and reports error for missing custom file", async () => {
    const home = await makeHome();

    const defaultSnapshot = await scanSshConfigHosts({
      homeDir: home,
      detectSsh: async () => undefined,
    });
    expect(defaultSnapshot.sshAvailable).toBe(false);
    expect(defaultSnapshot.isDefaultConfig).toBe(true);
    expect(defaultSnapshot.targets).toEqual([]);
    expect(defaultSnapshot.error).toBeUndefined();

    const missingCustom = await scanSshConfigHosts({
      homeDir: home,
      configPath: join(home, "missing-config"),
      detectSsh: async () => "/usr/bin/ssh",
    });
    expect(missingCustom.isDefaultConfig).toBe(false);
    expect(missingCustom.targets).toEqual([]);
    expect(missingCustom.error).toContain("not found");
  });
});
