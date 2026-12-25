import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { scanLocalSshEnvironments } from "../src/scanner.ts";

const tempDirs: string[] = [];

async function makeTempHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eta-ssh-scan-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

function makeFakeOpenSshKeyHeader(cipherName: string): string {
  const magic = Buffer.from("openssh-key-v1\0", "utf8");
  const cipherBuf = Buffer.from(cipherName, "utf8");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(cipherBuf.length, 0);
  const body = Buffer.concat([magic, lenBuf, cipherBuf, Buffer.alloc(16)]).toString("base64");
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

describe("scanLocalSshEnvironments", () => {
  it("discovers and merges SSH hosts across OpenSSH, IDEs, terminals, and known_hosts", async () => {
    const home = await makeTempHome();
    const appSupport = join(home, "Library", "Application Support");

    // 1. OpenSSH ~/.ssh/config + keys + known_hosts
    const sshDir = join(home, ".ssh");
    await mkdir(sshDir, { recursive: true });
    await writeFile(
      join(sshDir, "config"),
      `Host prod-api\n  HostName 10.10.0.5\n  User deploy\n  Port 2222\n  IdentityFile ~/.ssh/id_ed25519\n`,
    );
    await writeFile(join(sshDir, "id_ed25519"), makeFakeOpenSshKeyHeader("none"));
    await writeFile(join(sshDir, "id_locked"), makeFakeOpenSshKeyHeader("aes256-ctr"));
    await writeFile(join(sshDir, "id_ed25519.pub"), "ssh-ed25519 AAAAC3Nza... test@host\n");
    await writeFile(
      join(sshDir, "known_hosts"),
      [
        "|1|hashed== ssh-ed25519 AAAA",
        "@revoked bad.example ssh-ed25519 AAAA",
        "[10.10.0.5]:2222 ssh-ed25519 AAAA",
        "legacy.example.com ssh-ed25519 AAAA",
      ].join("\n"),
    );

    // 2. Cursor settings.json (JSONC) + storage.json with recent ssh-remote URIs (plain + hex JSON)
    const cursorUser = join(appSupport, "Cursor", "User");
    await mkdir(join(cursorUser, "globalStorage"), { recursive: true });
    await writeFile(
      join(cursorUser, "settings.json"),
      `{\n  // comment\n  "remote.SSH.remotePlatform": {\n    "prod-api": "linux",\n  },\n}\n`,
    );
    const hexHost = Buffer.from(JSON.stringify({ hostName: "gpu-dev" }), "utf8").toString("hex");
    await writeFile(
      join(cursorUser, "globalStorage", "storage.json"),
      JSON.stringify({
        openedPathsList: {
          entries: [
            { folderUri: "vscode-remote://ssh-remote%2Bprod-api/srv/api" },
            { folderUri: `vscode-remote://ssh-remote+${hexHost}/workspace/ml` },
          ],
        },
      }),
    );

    // 3. JetBrains sshConfigs.xml
    const jbOptions = join(appSupport, "JetBrains", "PyCharm2025.1", "options");
    await mkdir(jbOptions, { recursive: true });
    await writeFile(
      join(jbOptions, "sshConfigs.xml"),
      `<application><component name="SshConfigs"><configs>
        <sshConfig host="ml.internal" port="2200" username="researcher" customName="Lab GPU" keyPath="~/.ssh/id_ed25519" />
      </configs></component></application>`,
    );

    // 4. Tabby config.yaml
    const tabbyDir = join(appSupport, "tabby");
    await mkdir(tabbyDir, { recursive: true });
    await writeFile(
      join(tabbyDir, "config.yaml"),
      `profiles:\n  - name: Staging Shell\n    type: ssh\n    options:\n      host: staging.example.com\n      port: 22\n      user: ops\n`,
    );

    // 5. WindTerm user.sessions
    const windProfile = join(home, ".wind", "profiles", "default");
    await mkdir(windProfile, { recursive: true });
    await writeFile(
      join(windProfile, "user.sessions"),
      JSON.stringify([
        {
          "session.protocol": "SSH",
          "session.label": "Edge Router",
          "session.target": "edge.example.com",
          "session.port": 222,
          "session.user": "admin",
        },
      ]),
    );

    // 6. iTerm2 DynamicProfiles
    const itermDir = join(appSupport, "iTerm2", "DynamicProfiles");
    await mkdir(itermDir, { recursive: true });
    await writeFile(
      join(itermDir, "hosts.json"),
      JSON.stringify({
        Profiles: [
          { Name: "Bastion Jump", Command: "ssh -p 2222 ops@bastion.example.com" },
          { Name: "Local Shell", Command: "/bin/zsh" },
        ],
      }),
    );

    // 7. FinalShell conn json (only non-secret host metadata fields are read)
    const finalShellDir = join(home, "Library", "FinalShell", "conn");
    await mkdir(finalShellDir, { recursive: true });
    await writeFile(
      join(finalShellDir, "server1.json"),
      JSON.stringify({
        name: "CN Cloud",
        host: "finalshell.example.com",
        port: 22,
        user_name: "ops",
        extra_field: "ignored-extra-metadata",
      }),
    );

    // 8. Xshell .xsh + MobaXterm.ini
    const xshellDir = join(home, "Documents", "NetSarang Computer", "7", "Xshell", "Sessions");
    await mkdir(xshellDir, { recursive: true });
    await writeFile(
      join(xshellDir, "BuildBox.xsh"),
      "[CONNECTION]\nProtocol=SSH\nHost=build.example.com\nPort=22\n[CONNECTION:AUTHENTICATION]\nUserName=ci\n",
    );
    const mobaDir = join(home, "Documents", "MobaXterm");
    await mkdir(mobaDir, { recursive: true });
    await writeFile(
      join(mobaDir, "MobaXterm.ini"),
      "[Bookmarks]\nSubRep=\nMobaHost=#109#0%moba.example.com%2222%dev%0%\n",
    );

    const snapshot = await scanLocalSshEnvironments({
      homeDir: home,
      platform: "darwin",
      checkAgent: false,
      checkSshBinary: false,
    });

    // Keys detected without exposing content; encryption accurately identified
    expect(snapshot.keys).toEqual([
      { path: join(sshDir, "id_ed25519"), name: "id_ed25519", encrypted: false, type: "openssh" },
      { path: join(sshDir, "id_locked"), name: "id_locked", encrypted: true, type: "openssh" },
    ]);

    // Merged prod-api combines ssh-config + cursor + known-hosts + remotePaths
    const prodApi = snapshot.targets.find((t) => t.alias === "prod-api");
    expect(prodApi).toBeDefined();
    expect(prodApi?.sources).toContain("ssh-config");
    expect(prodApi?.sources).toContain("cursor");
    expect(prodApi?.sources).toContain("known-hosts");
    expect(prodApi?.remotePaths).toEqual(["/srv/api"]);
    expect(prodApi?.authKind).toBe("identity-file");

    // Cursor hex-encoded JSON host discovered with its remote project path
    const gpuDev = snapshot.targets.find((t) => t.alias === "gpu-dev");
    expect(gpuDev?.remotePaths).toEqual(["/workspace/ml"]);

    // Third-party apps discovered cleanly
    expect(snapshot.targets.find((t) => t.label === "Lab GPU")?.sources).toContain("jetbrains");
    expect(snapshot.targets.find((t) => t.label === "Staging Shell")?.sources).toContain("tabby");
    expect(snapshot.targets.find((t) => t.label === "Edge Router")?.sources).toContain("windterm");
    expect(snapshot.targets.find((t) => t.label === "Bastion Jump")?.sources).toContain("iterm2");
    expect(snapshot.targets.find((t) => t.label === "CN Cloud")?.sources).toContain("finalshell");
    expect(snapshot.targets.find((t) => t.label === "BuildBox")?.sources).toContain("xshell");
    expect(snapshot.targets.find((t) => t.label === "MobaHost")?.sources).toContain("mobaxterm");

    // known_hosts fallback included for unconfigured host, sorted after configured targets
    const legacy = snapshot.targets.find((t) => t.host === "legacy.example.com");
    expect(legacy?.sources).toEqual(["known-hosts"]);
    expect(snapshot.targets.at(-1)?.host).toBe("legacy.example.com");

    // Ensure non-whitelisted fields from third-party files are never exposed in snapshot
    expect(JSON.stringify(snapshot)).not.toContain("ignored-extra-metadata");
  });

  it("handles missing or malformed config files without throwing", async () => {
    const home = await makeTempHome();
    const tabbyDir = join(home, ".config", "tabby");
    await mkdir(tabbyDir, { recursive: true });
    await writeFile(join(tabbyDir, "config.yaml"), ":::not valid yaml[[[");

    const snapshot = await scanLocalSshEnvironments({
      homeDir: home,
      platform: "linux",
      env: {},
      checkAgent: false,
      checkSshBinary: false,
    });

    expect(snapshot.targets).toEqual([]);
    expect(snapshot.keys).toEqual([]);
  });

  it("scans extraConfigPaths and tags discovered hosts with configFile", async () => {
    const home = await makeTempHome();
    const extraPath = join(home, "custom-ssh.conf");
    await writeFile(
      extraPath,
      `Host corp-bastion\n  HostName bastion.corp.internal\n  User alice\n  Port 2222\n`,
    );

    const snapshot = await scanLocalSshEnvironments({
      homeDir: home,
      platform: "linux",
      env: {},
      checkAgent: false,
      checkSshBinary: false,
      extraConfigPaths: ["~/custom-ssh.conf"],
    });

    const bastion = snapshot.targets.find((target) => target.alias === "corp-bastion");
    expect(bastion).toMatchObject({
      alias: "corp-bastion",
      host: "bastion.corp.internal",
      user: "alice",
      port: 2222,
      configFile: extraPath,
    });
  });
});
