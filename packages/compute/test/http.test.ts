import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vite-plus/test";
import { buildDirectSshTunnelArgs, nodeHttpTransport, normalizeApiBaseUrl } from "../src/http.ts";

describe("compute HTTP and direct SSH tunnel hardening", () => {
  it("terminates SSH options with -- and rejects leading-dash hosts, malicious usernames, and invalid ports", () => {
    const valid = buildDirectSshTunnelArgs({
      host: "213.173.108.12",
      port: 17445,
      username: "root",
      localPort: 8080,
      remotePort: 8888,
    });
    expect(valid.slice(-2)).toEqual(["--", "root@213.173.108.12"]);

    for (const bad of [
      { host: "-oProxyCommand=id", port: 22, username: "root", localPort: 8080, remotePort: 8888 },
      {
        host: "example.com",
        port: 22,
        username: "-oProxyCommand=id",
        localPort: 8080,
        remotePort: 8888,
      },
      { host: "example.com", port: 22, username: "@@@", localPort: 8080, remotePort: 8888 },
      { host: "example.com", port: 22, username: "user name", localPort: 8080, remotePort: 8888 },
      { host: "example.com", port: 22, username: "root", localPort: 0, remotePort: 8888 },
      { host: "example.com", port: 22, username: "root", localPort: 8080, remotePort: 70000 },
    ]) {
      expect(() => buildDirectSshTunnelArgs(bad)).toThrow(/Invalid SSH/i);
    }
  });

  it("rejects embedded credentials, query strings, and fragments in API base URLs", () => {
    expect(normalizeApiBaseUrl("https://api.example.com/v1/", "https://fallback.example")).toBe(
      "https://api.example.com/v1",
    );
    expect(() =>
      normalizeApiBaseUrl("https://user:pass@api.example.com/v1", "https://fallback.example"),
    ).toThrow(/credentials/i);
    expect(() =>
      normalizeApiBaseUrl("https://api.example.com/v1?x=1", "https://fallback.example"),
    ).toThrow(/query|fragment/i);
    expect(() =>
      normalizeApiBaseUrl("https://api.example.com/v1#frag", "https://fallback.example"),
    ).toThrow(/query|fragment/i);
  });

  it("rejects non-HTTP protocols and caps oversized HTTP response bodies", async () => {
    await expect(
      nodeHttpTransport({ method: "GET", url: "file:///etc/hosts" }),
    ).rejects.toMatchObject({ code: "InvalidInput" });

    const server = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("x".repeat(4096));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      await expect(
        nodeHttpTransport({
          method: "GET",
          url: `http://127.0.0.1:${port}/oversized`,
          maxResponseBytes: 1024,
        }),
      ).rejects.toMatchObject({ code: "CommandFailed" });

      const ok = await nodeHttpTransport({
        method: "GET",
        url: `http://127.0.0.1:${port}/oversized`,
        maxResponseBytes: 8192,
      });
      expect(ok.status).toBe(200);
      expect(ok.text.length).toBe(4096);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("rejects pre-aborted requests without connecting, rejects non-serializable bodies, and fails fast on premature close", async () => {
    let connections = 0;
    const server = createServer((req, res) => {
      connections += 1;
      if (req.url === "/drop") {
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "100" });
        res.write("partial");
        res.socket?.destroy();
        return;
      }
      res.writeHead(200);
      res.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      const controller = new AbortController();
      controller.abort();
      await expect(
        nodeHttpTransport({
          method: "GET",
          url: `http://127.0.0.1:${port}/never`,
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ code: "Timeout" });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(connections).toBe(0);

      const circular: Record<string, unknown> = {};
      circular.self = circular;
      await expect(
        nodeHttpTransport({
          method: "POST",
          url: `http://127.0.0.1:${port}/json`,
          body: circular,
        }),
      ).rejects.toMatchObject({ code: "InvalidInput" });

      const started = Date.now();
      await expect(
        nodeHttpTransport({
          method: "GET",
          url: `http://127.0.0.1:${port}/drop`,
          timeoutMs: 10_000,
        }),
      ).rejects.toMatchObject({ code: "CommandFailed" });
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
