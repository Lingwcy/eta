import { expect, test, vi } from "vite-plus/test";
import type { Connection } from "../bot/contracts.ts";
import { desktopChannel, pairDesktop, type ChannelCrypto } from "./channel.ts";

class FakeSocket {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code?: number }) => void) | null = null;
  readonly sent: string[] = [];
  closeCalls = 0;

  constructor(private readonly throwOnClose = false) {}

  send(payload: string) {
    this.sent.push(payload);
  }

  close() {
    this.closeCalls += 1;
    if (this.throwOnClose) {
      throw new Error("socket close failed");
    }
  }
}

function makeCrypto(): ChannelCrypto {
  let id = 0;
  return {
    uuid: () => `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
    encrypt: async (_secret, _aad, plain) => plain,
    decrypt: async (_secret, _aad, sealed) => sealed,
  };
}

const baseConnection: Connection = {
  url: "ws://100.64.0.1:46821",
  token: "a".repeat(64),
  desktop: {
    id: "11111111-1111-4111-8111-111111111111",
    hostId: "22222222-2222-4222-8222-222222222222",
    name: "Dev Mac",
    addresses: ["100.64.0.1", "192.168.1.5"],
  },
};

test("desktopChannel keeps winning connection alive when closing a losing candidate socket throws", async () => {
  const sockets: FakeSocket[] = [];
  const channel = desktopChannel(makeCrypto(), (endpoint) => {
    const sock = new FakeSocket(endpoint.includes("192.168.1.5"));
    sockets.push(sock);
    return sock as unknown as WebSocket;
  });

  const controller = new AbortController();
  const pending = channel(baseConnection, "/v1/library", undefined, controller.signal);
  expect(sockets).toHaveLength(2);

  // Winner receives valid greeting; closing the losing socket throws, which must not abort winner.
  const challenge = "33333333-3333-4333-8333-333333333333";
  sockets[0]!.onmessage?.({ data: JSON.stringify(challenge) });
  await vi.waitFor(() => expect(sockets[0]!.sent).toHaveLength(1));
  expect(sockets[1]!.closeCalls).toBe(1);

  sockets[0]!.onmessage?.({ data: JSON.stringify({ result: { ok: true } }) });
  await expect(pending).resolves.toEqual({ ok: true });
});

test("desktopChannel still settles and closes remaining sockets when one socket.close() throws during finish", async () => {
  const sockets: FakeSocket[] = [];
  const channel = desktopChannel(makeCrypto(), (endpoint) => {
    const sock = new FakeSocket(endpoint.includes("100.64.0.1"));
    sockets.push(sock);
    return sock as unknown as WebSocket;
  });

  const controller = new AbortController();
  const pending = channel(baseConnection, "/v1/library", undefined, controller.signal);
  expect(sockets).toHaveLength(2);

  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(sockets[0]!.closeCalls).toBe(1);
  expect(sockets[1]!.closeCalls).toBe(1);
});

test("pairDesktop deduplicates primary address and alternates", async () => {
  const code = JSON.stringify({
    version: "eta-mobile-1",
    host: "Dev Mac",
    address: "100.64.0.1",
    alternates: ["100.64.0.1", "192.168.1.5", "192.168.1.5"],
    port: 46821,
    id: "11111111-1111-4111-8111-111111111111",
    key: "b".repeat(64),
  });
  const paired = await pairDesktop(
    code,
    "Phone",
    async () => ({
      id: "44444444-4444-4444-8444-444444444444",
      key: "c".repeat(64),
      hostId: "55555555-5555-4555-8555-555555555555",
    }),
    new AbortController().signal,
  );
  expect(paired.desktop?.addresses).toEqual(["100.64.0.1", "192.168.1.5"]);
});
