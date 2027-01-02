import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  buildDirectSshTunnelArgs,
  nodeHttpTransport,
  normalizeApiBaseUrl,
  requestJson,
} from "../src/http.ts";
import { ComputeAccountStore } from "../src/store.ts";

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

  it("deduplicates case-insensitive request headers, handles null error JSON, and cleans up failed account store temp files", async () => {
    let seenRawHeaders: string[] = [];
    const server = createServer((req, res) => {
      seenRawHeaders = [...req.rawHeaders];
      if (req.url === "/null-error") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end("null");
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end('{"ok":true}');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const dir = await mkdtemp(join(tmpdir(), "eta-compute-store-cleanup-"));
    try {
      const { port } = server.address() as AddressInfo;
      await nodeHttpTransport({
        method: "POST",
        url: `http://127.0.0.1:${port}/headers`,
        headers: {
          accept: "application/vnd.custom+json",
          "content-type": "text/plain",
          "content-length": "9999",
        },
        body: { ok: true },
      });
      const headerNames = seenRawHeaders
        .filter((_value, index) => index % 2 === 0)
        .map((name) => name.toLowerCase());
      expect(headerNames.filter((name) => name === "accept")).toHaveLength(1);
      expect(headerNames.filter((name) => name === "content-type")).toHaveLength(1);
      expect(headerNames.filter((name) => name === "content-length")).toHaveLength(1);

      await expect(
        requestJson(
          nodeHttpTransport,
          { method: "GET", url: `http://127.0.0.1:${port}/null-error` },
          "Test API",
        ),
      ).rejects.toThrow("Test API returned HTTP 500: null");

      // Make accounts.json a directory so rename() fails; verify no orphaned .tmp file remains.
      const store = new ComputeAccountStore(dir);
      await mkdir(store.filePath, { recursive: true });
      await expect(
        store.save({ version: 1, activeAccountId: null, accounts: [] }),
      ).rejects.toThrow();
      const entries = await readdir(join(dir, "compute"));
      expect(entries.filter((name) => name.endsWith(".tmp"))).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("normalizes non-finite/overflow timeoutMs and avoids splitting UTF-16 surrogates in error snippets", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/slow-ok") {
        setTimeout(() => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end('{"ok":true}');
        }, 40);
        return;
      }
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(`${"e".repeat(399)}😀overflow`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const { port } = server.address() as AddressInfo;
      // Non-finite or > 2^31-1 timeoutMs must not collapse to a 1ms timeout.
      const resNaN = await nodeHttpTransport({
        method: "GET",
        url: `http://127.0.0.1:${port}/slow-ok`,
        timeoutMs: Number.NaN,
      });
      expect(resNaN.status).toBe(200);

      const resOverflow = await nodeHttpTransport({
        method: "GET",
        url: `http://127.0.0.1:${port}/slow-ok`,
        timeoutMs: 1e12,
      });
      expect(resOverflow.status).toBe(200);

      let errMsg = "";
      try {
        await requestJson(
          nodeHttpTransport,
          { method: "GET", url: `http://127.0.0.1:${port}/emoji-err` },
          "Test API",
        );
      } catch (error) {
        errMsg = error instanceof Error ? error.message : String(error);
      }
      expect(errMsg).toContain("HTTP 500");
      expect(errMsg.isWellFormed()).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("rejects embedded credentials in request URLs and wraps invalid HTTP header errors as ComputeError", async () => {
    await expect(
      nodeHttpTransport({
        method: "GET",
        url: "https://user:secret@api.example.com/v1/status",
      }),
    ).rejects.toMatchObject({
      name: "ComputeError",
      code: "InvalidInput",
    });

    // Control characters / newlines in header values (e.g. pasted API key) must reject as ComputeError.
    await expect(
      nodeHttpTransport({
        method: "GET",
        url: "http://127.0.0.1:1/test",
        headers: {
          Authorization: "Bearer bad\r\nInjected: yes",
        },
      }),
    ).rejects.toMatchObject({
      name: "ComputeError",
      code: "InvalidInput",
    });
  });
});
