import { randomBytes, randomUUID, webcrypto } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { CredentialService } from "@eta/core/service/credentials/index";
import { CatalogService } from "@eta/core/service/catalog/index";
import { RunSupervisorService } from "@eta/core/service/runs/index";
import { ModelCatalogService } from "../service/models/index.ts";
import { setup } from "../tests/runtime-fixture.ts";
import { mobileInterfaces, startMobileGateway } from "./gateway.ts";
import { mobileRoutes } from "./routes.ts";
import {
  desktopChannel,
  pairDesktop,
  type DesktopChannel,
} from "../../../../mobile/src/desktop/channel.ts";
import type { ChannelCrypto } from "../../../../mobile/src/desktop/channel.ts";
import { BotClient } from "../../../../mobile/src/bot/client.ts";
import { MobileStore } from "../../../../mobile/src/bot/store.ts";
import { memoryStorage } from "../../../../mobile/src/bot/fixtures.test-support.ts";

// Real mobile channel; stand in for Expo's native AES-GCM using the independent WebCrypto API.
const { subtle } = webcrypto;
const importKey = (key: string) =>
  subtle.importKey("raw", Buffer.from(key, "hex"), "AES-GCM", false, ["encrypt", "decrypt"]);
const crypto = {
  uuid: randomUUID,
  async encrypt(key, aad, plain) {
    const iv = randomBytes(12);
    const bytes = await subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: Buffer.from(aad) },
      await importKey(key),
      Buffer.from(plain),
    );
    return Buffer.concat([iv, Buffer.from(bytes)]).toString("base64");
  },
  async decrypt(key, aad, sealed) {
    const bytes = Buffer.from(sealed, "base64");
    const plain = await subtle.decrypt(
      { name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: Buffer.from(aad) },
      await importKey(key),
      bytes.subarray(12),
    );
    return Buffer.from(plain).toString();
  },
} satisfies ChannelCrypto;
const channel = desktopChannel(
  crypto,
  (url) => new WebSocket(url.replace("192.168.1.2", "127.0.0.1")),
);
const local: DesktopChannel = async (...args) => {
  const result = await channel(...args);
  if (args[1] === "/v1/library" && result && typeof result === "object")
    return { ...result, desktopAddresses: ["192.168.1.2"] };
  return result;
};
const loopback = () => [{ name: "fixture", address: "127.0.0.1", tailscale: false }];
const signal = new AbortController().signal;

test("only LAN and verified Tailscale addresses are selectable", () => {
  const adapter = (address: string) => ({
    address,
    family: "IPv4" as const,
    internal: false,
    netmask: "",
    mac: "",
    cidr: null,
  });
  expect(
    mobileInterfaces({
      en0: [adapter("192.168.1.2"), adapter("127.0.0.1"), adapter("1.1.1.1")],
      utun3: [adapter("100.64.5.1")],
      tailscale0: [adapter("100.85.4.2")],
    }).map((item) => item.address),
  ).toEqual(["100.85.4.2", "192.168.1.2"]);
});

test("corrupt pairing data cannot enable the gateway or be overwritten", async () => {
  const { directory } = await setup();
  const file = join(directory, "mobile-devices.json");
  const corrupt = JSON.stringify({ address: "127.0.0.1", devices: [{ key: "bad" }] });
  await writeFile(file, corrupt);
  const gateway = await startMobileGateway({
    dataRoot: directory,
    hostId: randomUUID(),
    route: async () => {},
    port: 0,
    interfaces: loopback,
  });
  try {
    await expect(gateway.command({ action: "enable", address: "127.0.0.1" })).rejects.toThrow(
      "unavailable",
    );
    expect(await readFile(file, "utf8")).toBe(corrupt);
  } finally {
    await gateway.close();
  }
});

test("encrypted pairing, desktop continuity, root chats, reconnect and revocation", async () => {
  const f = await setup();
  const { runtime, threads, settings } = f;
  await runtime.runPromise(
    settings.update({ activeThreadId: f.created.id, defaultSandboxMode: "read-only" }),
  );
  const route = mobileRoutes({
    run: (effect) => runtime.runPromise(effect),
    threads,
    settings,
    catalog: await runtime.runPromise(CatalogService),
    credentials: await runtime.runPromise(CredentialService),
    runs: await runtime.runPromise(RunSupervisorService),
    models: await runtime.runPromise(ModelCatalogService),
  });
  const options = {
    dataRoot: join(f.directory, "data"),
    hostId: randomUUID(),
    route,
    port: 0,
    interfaces: loopback,
  };
  let gateway = await startMobileGateway(options);
  const saved = memoryStorage();
  const store = new MobileStore(
    saved.storage,
    (connection) => new BotClient(connection, fetch, 15000, local),
    randomUUID,
  );
  const state = store.getSnapshot;
  try {
    expect((await gateway.command({ action: "status" })).listening).toEqual([]);
    await expect(gateway.command({ action: "enable", address: "0.0.0.0" })).rejects.toThrow();
    const { port } = await gateway.command({ action: "enable", address: "127.0.0.1" });
    const old = await gateway.command({ action: "pair" });
    const { invitation } = await gateway.command({ action: "pair" });
    await expect(
      pairDesktop(old.invitation!.code.replace("127.0.0.1", "192.168.1.2"), "Other", local, signal),
    ).rejects.toMatchObject({ code: "Unauthorized" });
    const code = invitation!.code.replace("127.0.0.1", "192.168.1.2");
    const connection = await pairDesktop(code, "Phone", local, signal);
    await expect(pairDesktop(code, "Other", local, signal)).rejects.toMatchObject({
      code: "Unauthorized",
    });
    await expect(
      local({ ...connection, token: "0".repeat(64) }, "/v1/library", undefined, signal),
    ).rejects.toMatchObject({ code: "Unauthorized" });
    await expect(local(connection, "/v1/credentials/import", {}, signal)).rejects.toMatchObject({
      code: "InvalidInput",
    });
    // Upgrade the single-address format already stored by the first mobile build.
    const { addresses: _old, ...legacy } = connection.desktop!;
    await saved.storage.saveConnection({ ...connection, desktop: legacy });
    await store.initialize();
    expect(saved.connection()?.desktop).toMatchObject({
      id: legacy.id,
      addresses: ["192.168.1.2"],
    });
    expect(state().configuration?.sandboxMode).toBe("danger-full-access");
    const client = new BotClient(connection, fetch, 15000, local);
    const { sandboxMode: _mode, ...model } = state().configuration!;
    const requestId = randomUUID();
    const projectChat = await client.create(f.workspace.id, requestId, model);
    expect(projectChat.snapshot.sandbox?.mode).toBe("danger-full-access");
    expect(projectChat.thread.workspaceId).toBe(f.workspace.id);
    await store.open(f.created.id);
    expect(state().thread?.id).toBe(f.created.id);
    await runtime.runPromise(threads.rename(f.created.id, "Desktop rename"));
    await expect.poll(() => state().thread?.thread.title).toBe("Desktop rename");
    await runtime.runPromise(threads.move(f.created.id, null));
    await expect.poll(() => state().thread?.thread.projectId).toBeNull();
    store.newThread(f.workspace.id);
    expect(state().workspaceId).toBe(f.workspace.id);
    await store.open(f.created.id);
    store.newThread();
    expect(state().workspaceId).toBe("desktop:root");
    expect(state().configuration?.sandboxMode).toBe("danger-full-access");
    f.provider.setResponses([fauxAssistantMessage("Reply from desktop")]);
    store.setDraft("From phone");
    await store.send();
    const id = state().threadId!;
    expect(id).not.toBe(f.created.id);
    await expect
      .poll(() => JSON.stringify(state().thread?.snapshot.transcript), { timeout: 10000 })
      .toContain("Reply from desktop");
    const opened = await runtime.runPromise(threads.open(id));
    expect(opened.snapshot.sandbox?.mode).toBe("danger-full-access");
    expect(JSON.stringify(opened.snapshot.transcript)).toContain("From phone");
    expect((await runtime.runPromise(settings.read)).activeThreadId).toBe(f.created.id);
    expect(
      (await runtime.runPromise((await runtime.runPromise(CatalogService)).read)).workspaces.find(
        (w) => w.id === opened.thread.workspaceId,
      )?.kind,
    ).toBe("temporary");
    store.newThread();
    expect(state().workspaceId).toBe("desktop:root");
    await store.open(id);
    f.provider.setResponses([fauxAssistantMessage("Mobile saw desktop")]);
    await runtime.runPromise(threads.submit(id, "From desktop"));
    await expect
      .poll(() => JSON.stringify(state().thread?.snapshot.transcript), { timeout: 10000 })
      .toContain("Mobile saw desktop");
    store.setForeground(false);
    await gateway.close();
    gateway = await startMobileGateway({ ...options, port });
    store.setForeground(true);
    await expect.poll(() => state().status).toBe("connected");
    await expect
      .poll(async () => (await gateway.command({ action: "status" })).devices[0]?.online)
      .toBe(true);
    await gateway.command({ action: "revoke", id: connection.desktop!.id });
    await expect.poll(() => state().status).toBe("error");
    await expect(local(connection, "/v1/library", undefined, signal)).rejects.toMatchObject({
      code: "Unauthorized",
    });
    const another = await gateway.command({ action: "pair" });
    const reconnected = await pairDesktop(
      another.invitation!.code.replace("127.0.0.1", "192.168.1.2"),
      "Phone",
      local,
      signal,
    );
    const replacement = new BotClient(reconnected, fetch, 15000, local);
    expect(replacement.cacheKey).toBe(client.cacheKey);
    expect((await replacement.create(f.workspace.id, requestId, model)).id).toBe(projectChat.id);
    await gateway.command({ action: "revoke", id: reconnected.desktop!.id });
    await gateway.command({ action: "disable" });
    await gateway.close();
    gateway = await startMobileGateway(options);
    expect(await gateway.command({ action: "status" })).toMatchObject({
      devices: [],
      listening: [],
    });
  } finally {
    store.dispose();
    await gateway.close();
  }
}, 30000);

test("one pairing survives two routes, restart, either listener stopping and revocation", async () => {
  const { directory } = await setup();
  const lan = "127.0.0.1";
  const tail = "::1";
  const hostId = randomUUID();
  const file = join(directory, "mobile-devices.json");
  // Old installs persist just one address. Bind two loopback families without exposing the test gateway.
  await writeFile(file, JSON.stringify({ address: lan, devices: [] }));
  let submitted = 0;
  const options = {
    dataRoot: directory,
    hostId,
    port: 0,
    interfaces: () => [...loopback(), { name: "tail", address: tail, tailscale: true }],
    route: async () => ({ sequence: ++submitted }),
  };
  const remote = desktopChannel(
    crypto,
    (url) => new WebSocket(url.replace("192.168.1.2", lan).replace("100.85.4.2", "[::1]")),
  );
  let gateway = await startMobileGateway(options);
  try {
    const { port, listening } = await gateway.command({ action: "status" });
    expect(listening).toEqual([lan]);
    const enabled = await gateway.command({ action: "enable", address: tail });
    expect(enabled.listening).toEqual([lan, tail]);
    await expect(gateway.command({ action: "enable", address: "0.0.0.0" })).rejects.toThrow();
    const first = (await gateway.command({ action: "pair" })).invitation!;
    const ticket = (await gateway.command({ action: "pair" })).invitation!;
    const status = await gateway.command({ action: "cancel-pair", id: first.id });
    expect(status.invitationId).toBe(ticket.id);
    expect(status.invitation).toBeUndefined();
    const code = ticket.code.replace(lan, "192.168.1.2").replace(tail, "100.85.4.2");
    const attempts = await Promise.allSettled([
      pairDesktop(code, "Phone", remote, signal),
      pairDesktop(code, "Other", remote, signal),
    ]);
    const accepted = attempts.filter((item) => item.status === "fulfilled");
    expect(accepted).toHaveLength(1);
    const paired = accepted[0]!.value;
    expect((await gateway.command({ action: "status" })).devices).toHaveLength(1);
    expect(paired.desktop?.addresses).toEqual(["192.168.1.2", "100.85.4.2"]);
    const send = () => remote(paired, "/test", {}, signal);
    expect(await send()).toEqual({ sequence: 1 });
    await gateway.close();
    gateway = await startMobileGateway({ ...options, port });
    expect((await gateway.command({ action: "status" })).listening).toEqual([lan, tail]);
    await gateway.command({ action: "disable", address: lan });
    expect(await send()).toEqual({ sequence: 2 });
    await gateway.command({ action: "enable", address: lan });
    await gateway.command({ action: "disable", address: tail });
    expect(await send()).toEqual({ sequence: 3 });
    await gateway.command({ action: "revoke", id: paired.desktop!.id });
    await expect(send()).rejects.toMatchObject({ code: "Unauthorized" });
    expect(submitted).toBe(3);
    const pending = (await gateway.command({ action: "pair" })).invitation!;
    await gateway.command({ action: "cancel-pair", id: pending.id });
    await expect(
      pairDesktop(pending.code.replace(lan, "192.168.1.2"), "Other", remote, signal),
    ).rejects.toMatchObject({ code: "Unauthorized" });
  } finally {
    await gateway.close();
  }
}, 20000);

test("failed event subscriptions close sockets, invalid URI params return InvalidInput, expired probes reject, and empty addresses fall back", async () => {
  const f = await setup();
  const route = mobileRoutes({
    run: (effect) => f.runtime.runPromise(effect),
    threads: f.threads,
    settings: f.settings,
    catalog: await f.runtime.runPromise(CatalogService),
    credentials: await f.runtime.runPromise(CredentialService),
    runs: await f.runtime.runPromise(RunSupervisorService),
    models: await f.runtime.runPromise(ModelCatalogService),
  });
  const gateway = await startMobileGateway({
    dataRoot: join(f.directory, "data"),
    hostId: randomUUID(),
    route,
    port: 0,
    interfaces: loopback,
  });
  try {
    const { port } = await gateway.command({ action: "enable", address: "127.0.0.1" });
    const { invitation } = await gateway.command({ action: "pair" });
    const connection = await pairDesktop(
      invitation!.code.replace("127.0.0.1", "192.168.1.2"),
      "Phone",
      local,
      signal,
    );

    const requestRawEventSocket = (path: string, body?: unknown) =>
      new Promise<{ errorCode: string; closedByServer: boolean }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/eta/1/${connection.desktop!.id}`);
        const nonce = randomUUID();
        let stage: "challenge" | "reply" = "challenge";
        let errorCode: string | undefined;
        let closedByServer = false;
        let settled = false;
        let closeTimer: ReturnType<typeof setTimeout> | undefined;
        const finish = (result: { errorCode: string; closedByServer: boolean }) => {
          if (settled) return;
          settled = true;
          clearTimeout(closeTimer);
          resolve(result);
        };
        ws.onerror = () => reject(new Error("socket error"));
        ws.onmessage = async ({ data }) => {
          try {
            if (stage === "challenge") {
              stage = "reply";
              const sealed = await crypto.encrypt(
                connection.token,
                `eta:1:request:${String(data)}`,
                JSON.stringify({ nonce, path, ...(body === undefined ? {} : { body }) }),
              );
              ws.send(sealed);
              return;
            }
            const plain = await crypto.decrypt(
              connection.token,
              `eta:1:response:${nonce}:0`,
              String(data),
            );
            const parsed = JSON.parse(plain) as { error?: { code?: string } };
            errorCode = parsed.error?.code ?? "";
            if (closedByServer || ws.readyState === WebSocket.CLOSED) {
              finish({ errorCode, closedByServer: true });
              return;
            }
            closeTimer = setTimeout(() => {
              ws.close();
              finish({ errorCode: errorCode!, closedByServer: false });
            }, 500);
          } catch (error) {
            reject(error);
          }
        };
        ws.onclose = () => {
          closedByServer = true;
          if (errorCode !== undefined) {
            finish({ errorCode, closedByServer: true });
          }
        };
      });

    // Failed event subscriptions must close from the server side rather than leaking an open heartbeat socket.
    await expect(requestRawEventSocket("/v1/threads/missing-thread/events")).resolves.toEqual({
      errorCode: "NotFound",
      closedByServer: true,
    });
    await expect(
      requestRawEventSocket("/v1/library/events", { unexpected: true }),
    ).resolves.toEqual({
      errorCode: "InvalidInput",
      closedByServer: true,
    });
    await expect
      .poll(async () => (await gateway.command({ action: "status" })).devices[0]?.online)
      .toBe(false);

    // Malformed percent-encoding in route segments should return InvalidInput rather than Internal.
    await expect(
      local(connection, "/v1/threads/%E0%A4%A", undefined, signal),
    ).rejects.toMatchObject({ code: "InvalidInput" });

    // Empty desktop address arrays should fall back to connection.url instead of failing offline.
    await expect(
      channel(
        { ...connection, desktop: { ...connection.desktop!, addresses: [] } },
        "/v1/library",
        undefined,
        signal,
      ),
    ).resolves.toMatchObject({ projects: expect.any(Array) });

    // Expired pairing invitations must reject probed handshakes with 4001 instead of signing challenges.
    const expired = (await gateway.command({ action: "pair" })).invitation!;
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(expired.expiresAt + 1);
    try {
      const closeCode = await new Promise<number>((resolve, reject) => {
        const probe = randomUUID();
        const ws = new WebSocket(`ws://127.0.0.1:${port}/eta/1/${expired.id}/${probe}`);
        ws.onmessage = () => {
          ws.close();
          reject(new Error("expired invitation unexpectedly emitted a probe challenge"));
        };
        ws.onclose = ({ code }) => resolve(code);
        ws.onerror = () => {};
      });
      expect(closeCode).toBe(4001);

      // Unprobed handshakes against an expired invitation must also reject with 4001 on message.
      const unprobedCloseCode = await new Promise<number>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/eta/1/${expired.id}`);
        ws.onmessage = () => ws.send("short");
        ws.onclose = ({ code }) => resolve(code);
        ws.onerror = () => {};
      });
      expect(unprobedCloseCode).toBe(4001);
    } finally {
      nowSpy.mockRestore();
    }

    // Truncated (<28 byte) ciphertext on an active device socket must reject cleanly with 4001.
    const truncatedCloseCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/eta/1/${connection.desktop!.id}`);
      ws.onmessage = () => ws.send(Buffer.alloc(10).toString("base64"));
      ws.onclose = ({ code }) => resolve(code);
      ws.onerror = () => {};
    });
    expect(truncatedCloseCode).toBe(4001);
  } finally {
    await gateway.close();
  }
}, 20000);
