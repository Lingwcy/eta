import { describe, expect, it } from "vite-plus/test";
import {
  buildSshBaseArgs,
  computeControlPath,
  parseSshTargetInput,
  SshValidationError,
  validateSshBinding,
} from "../src/ssh-args.ts";

describe("ssh-args", () => {
  it("parses manual SSH inputs across common formats", () => {
    expect(parseSshTargetInput("prod-box")).toEqual({
      target: "prod-box",
      label: "prod-box",
      host: "prod-box",
      source: "manual",
    });

    expect(parseSshTargetInput("ubuntu@10.0.0.5:2222")).toEqual({
      target: "ubuntu@10.0.0.5",
      label: "ubuntu@10.0.0.5:2222",
      host: "10.0.0.5",
      user: "ubuntu",
      port: 2222,
      source: "manual",
    });

    expect(parseSshTargetInput("ssh://deploy@example.com:2200/srv/app")).toEqual({
      target: "deploy@example.com",
      label: "deploy@example.com:2200",
      host: "example.com",
      user: "deploy",
      port: 2200,
      remoteCwd: "/srv/app",
      source: "manual",
    });

    expect(parseSshTargetInput("root@[2001:db8::1]:2222")).toEqual({
      target: "root@2001:db8::1",
      label: "root@2001:db8::1:2222",
      host: "2001:db8::1",
      user: "root",
      port: 2222,
      source: "manual",
    });

    expect(
      parseSshTargetInput("ssh -p 2222 -i ~/.ssh/id_ed25519 -J bastion dev@internal.example"),
    ).toEqual({
      target: "dev@internal.example",
      label: "dev@internal.example:2222",
      host: "internal.example",
      user: "dev",
      port: 2222,
      identityFile: "~/.ssh/id_ed25519",
      proxyJump: "bastion",
      source: "manual",
    });
  });

  it("rejects option-smuggling flags and invalid tokens", () => {
    expect(parseSshTargetInput("-oProxyCommand=id")).toBeNull();
    expect(parseSshTargetInput("ssh -o ProxyCommand=evil user@host")).toBeNull();
    expect(parseSshTargetInput("user@host rm -rf /")).toBeNull();
    expect(parseSshTargetInput("user@host:99999")).toBeNull();
    expect(parseSshTargetInput("")).toBeNull();

    expect(() => validateSshBinding({ target: "-oProxyCommand=evil" })).toThrow(SshValidationError);
    expect(() => validateSshBinding({ target: "ok", user: "-root" })).toThrow(SshValidationError);
    expect(() => validateSshBinding({ target: "ok", proxyJump: "bastion,-evil" })).toThrow(
      SshValidationError,
    );
    expect(() => validateSshBinding({ target: "ok", port: 0 })).toThrow(SshValidationError);
    expect(() => validateSshBinding({ target: "ok", remoteCwd: "/tmp\nbad" })).toThrow(
      SshValidationError,
    );
  });

  it("builds safe OpenSSH arguments with -- terminator and platform-aware ControlPath", () => {
    const args = buildSshBaseArgs(
      {
        target: "prod",
        host: "10.0.0.1",
        user: "ubuntu",
        port: 2222,
        identityFile: "/keys/id_ed25519",
        proxyJump: "bastion",
        configFile: "/custom/ssh_config",
      },
      { platform: "darwin", tempDir: "/tmp" },
    );

    expect(args).toContain("-T");
    expect(args).toContain("-F");
    expect(args).toContain("/custom/ssh_config");
    expect(args).toContain("-p");
    expect(args).toContain("2222");
    expect(args).toContain("-i");
    expect(args).toContain("/keys/id_ed25519");
    expect(args).toContain("-J");
    expect(args).toContain("bastion");
    expect(args).toContain("-l");
    expect(args).toContain("ubuntu");
    expect(args).toContain("BatchMode=yes");
    expect(args).toContain("ControlMaster=auto");
    expect(args.slice(-2)).toEqual(["--", "prod"]);

    const winArgs = buildSshBaseArgs({ target: "ubuntu@10.0.0.1" }, { platform: "win32" });
    expect(winArgs).not.toContain("ControlMaster=auto");
    expect(winArgs).not.toContain("-l");
    expect(winArgs.slice(-2)).toEqual(["--", "ubuntu@10.0.0.1"]);
  });

  it("keeps unix ControlPath under macOS sun_path limits even for long temp dirs", () => {
    const longDir = `/var/folders/${"a".repeat(120)}`;
    const path = computeControlPath(
      { target: "my-long-host-alias" },
      { platform: "darwin", tempDir: longDir },
    );
    expect(path).toBeDefined();
    expect(Buffer.byteLength(path!, "utf8")).toBeLessThanOrEqual(96);
    expect(path!.startsWith("/tmp/eta-ssh-")).toBe(true);
    expect(computeControlPath({ target: "my-host" }, { platform: "win32" })).toBeUndefined();
  });
});
