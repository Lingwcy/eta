import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { WebSocket, WebSocketServer } from "ws";
import { CoreError } from "@eta/core/service/errors";
import { readJson, writeJson } from "@eta/core/service/json-file";
import type { MobileCommand, MobileStatus } from "../../shared/mobile.ts";
import type { MobileRequest } from "./routes.ts";

const Key = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const Name = Schema.NonEmptyString.check(Schema.isMaxLength(100));
const Devices = Schema.Struct({
  address: Schema.optionalKey(Schema.NonEmptyString),
  addresses: Schema.optionalKey(Schema.Array(Schema.NonEmptyString).check(Schema.isMaxLength(16))),
  devices: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isUUID()),
      key: Key,
      name: Name,
      pairedAt: Schema.Int,
    }),
  ),
});
const Request = Schema.Struct({
  nonce: Schema.String.check(Schema.isPattern(/^[\da-f-]{36}$/i)),
  path: Schema.NonEmptyString,
  body: Schema.optionalKey(Schema.Unknown),
});
const secret = () => randomBytes(32).toString("hex");
const ttl = 10 * 60_000;

export function mobileInterfaces(interfaces = networkInterfaces()) {
  return Object.entries(interfaces)
    .flatMap(([name, addresses]) => {
      const tailnet =
        /^tailscale/i.test(name) || addresses?.some((a) => /^fd7a:115c:a1e0:/i.test(a.address));
      return (addresses ?? []).flatMap(({ address, family, internal }) => {
        if (internal || family !== "IPv4") return [];
        const [, second] = address.split(".").map(Number);
        const tailscale =
          !!tailnet && address.startsWith("100.") && second! >= 64 && second! <= 127;
        const lan = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address);
        return tailscale || lan ? [{ name, address, tailscale }] : [];
      });
    })
    .sort((a, b) => Number(b.tailscale) - Number(a.tailscale));
}

// Each socket accepts exactly one command bound to its random challenge. Responses are
// bound to the phone's independent nonce and frame number, including heartbeats.
function decrypt(key: string, challenge: string, text: string) {
  const bytes = Buffer.from(text, "base64");
  if (bytes.length < 28) throw new Error("Invalid ciphertext");
  const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), bytes.subarray(0, 12));
  cipher.setAAD(Buffer.from(`eta:1:request:${challenge}`));
  cipher.setAuthTag(bytes.subarray(-16));
  const plain = Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
  return Schema.decodeUnknownSync(Request)(JSON.parse(plain.toString()));
}

function encrypt(key: string, nonce: string, sequence: number, value: unknown) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "hex"), iv);
  cipher.setAAD(Buffer.from(`eta:1:response:${nonce}:${sequence}`));
  return Buffer.concat([
    iv,
    cipher.update(JSON.stringify(value)),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}

type Options = {
  dataRoot: string;
  hostId: string;
  route: (request: MobileRequest) => Promise<unknown>;
  interfaces?: typeof mobileInterfaces;
  port?: number;
};

export async function startMobileGateway(options: Options) {
  let port = options.port ?? 46821;
  const interfaces = options.interfaces ?? mobileInterfaces;
  const file = join(options.dataRoot, "mobile-devices.json");
  type State = { devices: (typeof Devices.Type)["devices"]; addresses: readonly string[] };
  let state: State = { devices: [], addresses: [] };
  const decode = (raw: unknown): State => {
    const { devices, addresses, address } = Schema.decodeUnknownSync(Devices)(raw);
    return { devices, addresses: [...new Set(addresses ?? (address ? [address] : []))] };
  };
  let unavailable = false;
  try {
    const saved = await readJson(file);
    if (saved !== undefined) state = decode(saved);
  } catch {
    // A damaged authorization store must neither enable access nor prevent local chats.
    unavailable = true;
  }
  const servers = new Map<string, WebSocketServer>();
  const directories = new Set<() => void>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  const changed = () => {
    invitation = undefined;
    for (const notify of directories) {
      try {
        notify();
      } catch {
        // Isolate subscriber errors so other connected mobile clients still receive updates.
      }
    }
    scheduleRetry();
  };
  let invitation: { id: string; key: string; expiresAt: number } | undefined;
  let closed = false;
  let tail = Promise.resolve();
  const sockets = new Map<WebSocket, { id: string; abort: () => void }>();
  const inFlight = new Set<Promise<void>>();
  const serialize = <A>(fn: () => Promise<A>) => {
    const next = tail.then(fn);
    tail = next.then(
      () => {},
      () => {},
    );
    return next;
  };
  const persist = async (next: typeof state) => {
    const validated = decode(next);
    await writeJson(file, validated);
    state = validated;
  };
  const stop = async (address: string) => {
    const old = servers.get(address);
    if (!old) return;
    servers.delete(address);
    for (const socket of old.clients) {
      sockets.get(socket)?.abort();
      socket.terminate();
    }
    await new Promise<void>((resolve) => old.close(() => resolve()));
  };
  function accept(
    address: string,
    owner: WebSocketServer,
    socket: WebSocket,
    id: string,
    probe?: string,
  ) {
    const challenge = randomUUID();
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    const deadline = setTimeout(() => socket.terminate(), 15000);
    deadline.unref();
    const abort = () => {
      clearTimeout(deadline);
      clearInterval(heartbeat);
      sockets.delete(socket);
      lifetime.abort();
    };
    socket.on("error", () => socket.terminate());
    socket.once("close", abort);
    // Multi-route clients authenticate the server before picking a socket. In particular,
    // a reused LAN address outside the home network must not win against the tailnet.
    if (probe) {
      const key =
        invitation && invitation.id === id && invitation.expiresAt > Date.now()
          ? invitation.key
          : state.devices.find((device) => device.id === id)?.key;
      if (!key) return socket.close(4001);
      try {
        socket.send(encrypt(key, probe, -1, challenge));
      } catch {
        socket.terminate();
        return;
      }
    } else {
      try {
        socket.send(challenge);
      } catch {
        socket.terminate();
        return;
      }
    }
    socket.once("message", (raw) => {
      const ticket =
        invitation && invitation.id === id && invitation.expiresAt > Date.now()
          ? invitation
          : undefined;
      const key = ticket?.key ?? state.devices.find((device) => device.id === id)?.key;
      if (!key || !Buffer.isBuffer(raw) || closed || servers.get(address) !== owner)
        return socket.close(4001);
      let input;
      try {
        input = decrypt(key, challenge, raw.toString());
      } catch {
        return socket.close(4001);
      }
      clearTimeout(deadline);
      sockets.set(socket, { id, abort });
      const { path, body, nonce } = input;
      let sequence = 0;
      const send = async (value: unknown) => {
        if (
          signal.aborted ||
          closed ||
          servers.get(address) !== owner ||
          socket.readyState !== WebSocket.OPEN
        )
          return;
        const data = encrypt(key, nonce, sequence++, value);
        await new Promise<void>((resolve, reject) =>
          socket.send(data, (error) => (error ? reject(error) : resolve())),
        );
      };
      const emit = (event: string, data: string) =>
        send({ event, data }).catch((error) => {
          socket.terminate();
          throw error;
        });
      const handle = async () => {
        if (ticket) {
          await serialize(async () => {
            if (
              closed ||
              signal.aborted ||
              owner !== servers.get(address) ||
              invitation !== ticket ||
              ticket.expiresAt <= Date.now() ||
              path !== "/pair"
            ) {
              socket.close(4001);
              return;
            }
            const name = Schema.decodeUnknownSync(Schema.Struct({ name: Name }))(body).name;
            const device = { id: randomUUID(), name, key: secret(), pairedAt: Date.now() };
            await persist({ ...state, devices: [...state.devices, device] });
            invitation = undefined;
            await send({ result: { id: device.id, key: device.key, hostId: options.hostId } });
          });
          return;
        }
        const stream = path.endsWith("/events");
        const result = await options.route({ signal, path, body, emit });
        if (stream) {
          if (
            signal.aborted ||
            closed ||
            servers.get(address) !== owner ||
            socket.readyState !== WebSocket.OPEN
          )
            return;
          let alive = true;
          socket.on("pong", () => {
            alive = true;
          });
          heartbeat = setInterval(() => {
            if (!alive) return socket.terminate();
            alive = false;
            socket.ping();
            if (!socket.bufferedAmount) void emit("heartbeat", "").catch(() => {});
          }, 15000);
          heartbeat.unref();
          if (path === "/v1/library/events") {
            const notify = () => {
              void emit("changed", "").catch(() => {});
            };
            directories.add(notify);
            signal.addEventListener("abort", () => directories.delete(notify), { once: true });
          }
          return;
        }
        await send({
          result:
            path === "/v1/library" && result && typeof result === "object" && state.addresses.length
              ? { ...result, desktopAddresses: state.addresses }
              : result,
        });
      };
      const work = handle()
        .catch(async (error: unknown) => {
          const failure =
            error instanceof CoreError
              ? { code: error.code, message: error.message }
              : { code: "Internal", message: "Desktop request failed" };
          await send({ error: failure });
        })
        .catch(() => socket.terminate())
        .finally(() => {
          inFlight.delete(work);
          if (!heartbeat || !sockets.has(socket)) socket.close();
        });
      inFlight.add(work);
    });
  }
  const listen = async (address: string) => {
    if (!interfaces().some((item) => item.address === address))
      throw new Error("Network unavailable");
    const next = new WebSocketServer({
      host: address,
      port,
      perMessageDeflate: false,
      maxPayload: 48 * 1024 * 1024,
    });
    next.on("connection", (socket, request) => {
      const match = /^\/eta\/1\/([a-f0-9-]{36})(?:\/([a-f0-9-]{36}))?$/.exec(request.url ?? "");
      if (
        !match ||
        closed ||
        !state.addresses.includes(address) ||
        servers.get(address) !== next ||
        next.clients.size > 64
      )
        return socket.terminate();
      accept(address, next, socket, match[1]!, match[2]);
    });
    await new Promise<void>((resolve, reject) => {
      const failed = (error: Error) => {
        next.close();
        reject(error);
      };
      next.once("listening", () => {
        next.off("error", failed);
        resolve();
      });
      next.once("error", failed);
    });
    next.on("error", () => {
      void serialize(async () => {
        if (servers.get(address) === next) {
          await stop(address);
          changed();
        }
      });
    });
    const bound = next.address();
    if (bound && typeof bound !== "string") port = bound.port;
    servers.set(address, next);
  };
  // A VPN can finish starting after Desktop. Only retry explicitly enabled addresses,
  // and retain those addresses on the phone even when an adapter is temporarily down.
  function scheduleRetry() {
    clearTimeout(retry);
    if (closed || state.addresses.every((address) => servers.has(address))) return;
    retry = setTimeout(() => {
      void serialize(async () => {
        if (closed) return;
        const count = servers.size;
        await restore();
        if (servers.size !== count) changed();
      });
    }, 15000);
    retry.unref();
  }
  async function restore() {
    for (const address of state.addresses) {
      if (!servers.has(address)) await listen(address).catch(() => {});
    }
    scheduleRetry();
  }
  await restore();
  const status = (includeCode = false): MobileStatus => {
    if (invitation && invitation.expiresAt <= Date.now()) invitation = undefined;
    const listening = [...servers.keys()];
    const [address, ...alternates] = listening;
    return {
      interfaces: interfaces(),
      listening,
      configured: [...state.addresses],
      port,
      invitationId: invitation?.id,
      devices: state.devices.map(({ id, name, pairedAt }) => ({
        id,
        name,
        pairedAt,
        online: Array.from(sockets.values()).some((s) => s.id === id),
      })),
      invitation:
        includeCode && invitation && address
          ? {
              id: invitation.id,
              code: JSON.stringify({
                version: "eta-mobile-1",
                address,
                alternates,
                port,
                host: hostname() || "Eta Desktop",
                id: invitation.id,
                key: invitation.key,
              }),
              expiresAt: invitation.expiresAt,
            }
          : undefined,
    };
  };
  return {
    command: (command: MobileCommand) =>
      serialize(async () => {
        if (closed || unavailable) throw new Error("Gateway unavailable");
        switch (command.action) {
          case "enable": {
            const { address } = command;
            if (servers.has(address)) break;
            await listen(address);
            try {
              if (!state.addresses.includes(address))
                await persist({ ...state, addresses: [...state.addresses, address] });
            } catch (error) {
              await stop(address);
              throw error;
            }
            changed();
            break;
          }
          case "disable": {
            const removed = command.address ? [command.address] : state.addresses;
            await persist({
              ...state,
              addresses: state.addresses.filter((item) => !removed.includes(item)),
            });
            await Promise.all(removed.map(stop));
            changed();
            break;
          }
          case "pair":
            if (!servers.size) throw new Error("Gateway offline");
            invitation = { id: randomUUID(), key: secret(), expiresAt: Date.now() + ttl };
            return status(true);
          case "cancel-pair":
            if (invitation?.id === command.id) invitation = undefined;
            break;
          case "revoke":
            await persist({
              ...state,
              devices: state.devices.filter((device) => device.id !== command.id),
            });
            for (const [socket, device] of sockets)
              if (device.id === command.id) {
                device.abort();
                socket.close(4001);
              }
            break;
        }
        return status();
      }),
    async close() {
      closed = true;
      clearTimeout(retry);
      await serialize(async () => {
        invitation = undefined;
        await Promise.all([...servers.keys()].map(stop));
      });
      await Promise.allSettled(inFlight);
    },
  };
}
