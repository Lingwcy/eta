import { z } from "zod";
import { BotError } from "../bot/client.ts";
import { DesktopAddress, type Connection } from "../bot/contracts.ts";
import type { ServerEvent } from "../bot/stream.ts";
import { getMessages } from "../i18n/index.ts";

const key = z.string().regex(/^[a-f0-9]{64}$/);
const invitation = z.object({
  version: z.literal("eta-mobile-1"),
  host: z.string().min(1).max(255),
  address: DesktopAddress,
  alternates: z.array(DesktopAddress).max(15).optional(),
  port: z.int().min(1).max(65535),
  id: z.uuid(),
  key,
});
const paired = z.object({ id: z.uuid(), key, hostId: z.uuid() });
const frame = z.union([
  z.object({ error: z.object({ code: z.string(), message: z.string() }) }),
  z.object({ event: z.string(), data: z.string() }),
  z.object({ result: z.unknown() }),
]);

export interface ChannelCrypto {
  uuid(): string;
  encrypt(secret: string, aad: string, plain: string): Promise<string>;
  decrypt(secret: string, aad: string, sealed: string): Promise<string>;
}
export type DesktopChannel = (
  connection: Connection,
  path: string,
  body: object | undefined,
  signal: AbortSignal,
  receive?: (event: ServerEvent) => void,
) => Promise<unknown>;

/** One authenticated request per socket; a stream owns its socket until cancellation. */
export function desktopChannel(
  crypto: ChannelCrypto,
  open = (url: string) => new WebSocket(url),
): DesktopChannel {
  return (connection, path, body, signal, receive) =>
    new Promise((resolve, reject) => {
      const { errors, desktop } = getMessages();
      const { token, url } = connection;
      if (!connection.desktop || signal.aborted) return reject(new Error(desktop.offline));
      const nonce = crypto.uuid();
      const { id, addresses } = connection.desktop;
      let parsedPort = "80";
      if (addresses?.length) {
        try {
          parsedPort = new URL(url).port || "80";
        } catch {
          return reject(new Error(desktop.offline));
        }
      }
      const urls = addresses?.length
        ? [...new Set(addresses.map((ip) => `ws://${ip}:${parsedPort}`))]
        : [url];
      const candidates = new Set<WebSocket>();
      const safeClose = (socket: WebSocket) => {
        try {
          socket.close();
        } catch {
          // Native WebSocket implementations may throw when closing an already-failed socket.
        }
      };
      let winner: WebSocket | undefined;
      let finished = false;
      let unauthorized = false;
      let sequence = 0;
      let timer: ReturnType<typeof setTimeout>;
      const finish = (error?: unknown, value?: unknown) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        for (const socket of candidates) safeClose(socket);
        candidates.clear();
        if (error) reject(error);
        else resolve(value);
      };
      const abort = () => finish(new Error(desktop.offline));
      signal.addEventListener("abort", abort, { once: true });
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(
          () => finish(new Error(errors.timeout)),
          receive && winner ? 45000 : 15000,
        );
      };
      arm();
      const handle = async (text: string) => {
        if (finished) return;
        let data: z.infer<typeof frame>;
        try {
          const plain = await crypto.decrypt(token, `eta:1:response:${nonce}:${sequence++}`, text);
          if (finished) return;
          data = frame.parse(JSON.parse(plain));
        } catch {
          finish(new Error(errors.invalidResponse));
          return;
        }
        if ("error" in data) {
          const { code, message } = data.error;
          const status =
            code === "NotFound"
              ? 404
              : code === "Busy"
                ? 409
                : ["StorageUnavailable", "Internal", "RuntimeClosing"].includes(code)
                  ? 500
                  : 400;
          finish(new BotError(message, code, status));
        } else if ("event" in data && receive) {
          arm();
          receive(data);
        } else if ("result" in data && !receive) finish(undefined, data.result);
        else finish(new Error(errors.invalidResponse));
      };
      // Native crypto is asynchronous. Drain in order even when a reply and close arrive together.
      let tail = Promise.resolve();
      let queued = 0;
      // Race only authenticated greetings. Sending the actual request down both paths
      // would consume a pairing ticket twice or replay a non-idempotent action.
      const failed = (socket: WebSocket, code?: number) => {
        if (finished) return;
        if (code === 4001) unauthorized = true;
        if (!candidates.delete(socket)) return;
        safeClose(socket);
        if (candidates.size) return;
        void tail.then(() => {
          if (code === 4001 || (unauthorized && !winner))
            finish(new BotError(desktop.expired, "Unauthorized", receive ? 401 : undefined));
          else abort();
        });
      };
      const select = async (socket: WebSocket, probe: string | undefined, text: string) => {
        const greeting = probe
          ? JSON.parse(await crypto.decrypt(token, `eta:1:response:${probe}:-1`, text))
          : text;
        const challenge = z.uuid().parse(greeting);
        if (finished || winner || !candidates.has(socket)) return;
        winner = socket;
        arm();
        for (const other of candidates) {
          if (other === socket) continue;
          candidates.delete(other);
          safeClose(other);
        }
        socket.onmessage = ({ data }) => {
          if (typeof data !== "string" || ++queued > 64)
            return finish(new Error(errors.invalidResponse));
          tail = tail
            .then(() => handle(data))
            .catch((error: unknown) =>
              finish(error instanceof Error ? error : new Error(errors.invalidResponse)),
            )
            .finally(() => {
              queued--;
            });
        };
        const payload = await crypto.encrypt(
          token,
          `eta:1:request:${challenge}`,
          JSON.stringify({ nonce, path, body }),
        );
        if (!finished && candidates.has(socket)) socket.send(payload);
      };
      for (const endpoint of urls) {
        const probe = urls.length > 1 ? crypto.uuid() : undefined;
        let socket: WebSocket;
        try {
          socket = open(`${endpoint}/eta/1/${id}${probe ? `/${probe}` : ""}`);
        } catch {
          continue;
        }
        candidates.add(socket);
        // Android registers the native socket only on open, so an earlier close can be a no-op.
        socket.onopen = () => {
          if (!candidates.has(socket)) safeClose(socket);
        };
        socket.onmessage = ({ data }) => {
          socket.onmessage = null;
          if (typeof data !== "string") return failed(socket);
          void select(socket, probe, data).catch(() => failed(socket));
        };
        socket.onerror = () => failed(socket);
        socket.onclose = ({ code }) => failed(socket, code);
      }
      if (!candidates.size) abort();
    });
}

export async function pairDesktop(
  code: string,
  name: string,
  request: DesktopChannel,
  signal: AbortSignal,
): Promise<Connection> {
  let offer;
  try {
    offer = invitation.parse(JSON.parse(code));
  } catch {
    throw new Error(getMessages().desktop.invalid);
  }
  const url = `ws://${offer.address}:${offer.port}`;
  const addresses = [...new Set([offer.address, ...(offer.alternates ?? [])])];
  const reply = await request(
    {
      url,
      token: offer.key,
      desktop: { id: offer.id, hostId: offer.id, name: offer.host, addresses },
    },
    "/pair",
    { name },
    signal,
  );
  const device = paired.parse(reply);
  return {
    url,
    token: device.key,
    desktop: { id: device.id, hostId: device.hostId, name: offer.host, addresses },
  };
}
