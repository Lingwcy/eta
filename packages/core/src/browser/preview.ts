import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { BrowserError } from "@eta/browser-use/protocol";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
};

const hidden = (path: string) => path.split(sep).some((part) => part.startsWith("."));

/** The part of `path` below `root`, or undefined for hidden files and anything outside. */
function visibleWithin(root: string, path: string) {
  const inside = relative(root, path);
  return isAbsolute(inside) || hidden(inside) ? undefined : inside;
}

/**
 * The real path of a file a page may receive: a visible workspace file or something the browser
 * saved. A run with full access may use any file, as its commands can.
 */
export async function uploadableFile(
  input: string,
  options: { cwd: string; directory: string; unrestricted: boolean },
) {
  const refused = (cause?: unknown) =>
    new BrowserError("invalid_input", `不能上传 ${input}：文件不存在、在工作区之外，或是隐藏文件`, {
      cause,
    });
  try {
    const root = await realpath(options.cwd);
    const file = await realpath(
      resolve(root, input.startsWith("file:") ? fileURLToPath(input) : input),
    );
    if (!(await stat(file)).isFile()) throw refused();
    if (options.unrestricted || visibleWithin(root, file) !== undefined) return file;
    const saved = await realpath(options.directory);
    if (visibleWithin(saved, file) !== undefined) return file;
  } catch (error) {
    throw refused(error);
  }
  throw refused();
}

/**
 * Serves workspace files to the built-in browser. Commands cannot do this themselves: their
 * processes end with the call that started them. The random host name keeps other local programs
 * and web pages from reading the workspace through the port.
 */
export function createWorkspacePreview(cwd: string) {
  const host = `${randomBytes(16).toString("hex")}.localhost`;
  let started: Promise<{ server: Server; port: number }> | undefined;
  let closed = false;

  /** The real path of a servable file; hidden files such as `.env` and anything outside are not. */
  const locate = async (path: string) => {
    const root = await realpath(cwd);
    let file = await realpath(path);
    if ((await stat(file)).isDirectory()) file = await realpath(join(file, "index.html"));
    if (visibleWithin(root, file) === undefined) throw new Error("outside the preview");
    return file;
  };

  const respond = async (request: IncomingMessage, response: ServerResponse) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("x-content-type-options", "nosniff");
    if (request.headers.host?.split(":")[0] !== host) return response.writeHead(403).end();
    if (request.method !== "GET" && request.method !== "HEAD") return response.writeHead(405).end();
    let handle;
    try {
      const url = new URL(request.url ?? "/", `http://${host}`);
      const root = await realpath(cwd);
      const path = join(root, decodeURIComponent(url.pathname));
      const file = await locate(path);
      // Relative links of a directory page resolve against the trailing slash.
      if (!url.pathname.endsWith("/") && (await stat(path)).isDirectory())
        return response.writeHead(302, { location: `${url.pathname}/${url.search}` }).end();
      // Non-blocking, so that a named pipe cannot hold the request.
      handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
      const info = await handle.stat();
      if (!info.isFile()) return response.writeHead(404).end();
      response.writeHead(200, {
        "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      });
      if (request.method === "HEAD") return response.end();
      await pipeline(handle.createReadStream({ autoClose: false }), response);
    } catch {
      if (response.headersSent) response.destroy();
      else response.writeHead(404).end();
    } finally {
      await handle?.close().catch(() => {});
    }
  };

  const start = () =>
    (started ??= new Promise((done, reject) => {
      const server = createServer((request, response) => void respond(request, response));
      server.once("error", (error) => {
        started = undefined;
        reject(error);
      });
      server.listen(0, "127.0.0.1", () =>
        done({ server, port: (server.address() as AddressInfo).port }),
      );
      server.unref();
    }));

  return {
    /** The address of a workspace file or directory, given as a path or `file:` URL. */
    async url(input: string) {
      let file: string;
      const root = await realpath(cwd);
      try {
        file = await locate(
          resolve(root, input.startsWith("file:") ? fileURLToPath(input) : input),
        );
      } catch {
        throw new BrowserError(
          "invalid_input",
          `无法预览 ${input}：文件不存在、在工作区之外，或是隐藏文件`,
        );
      }
      if (closed) throw new BrowserError("cancelled", "会话运行资源已关闭");
      const { port } = await start();
      const path = relative(root, file).split(sep).map(encodeURIComponent).join("/");
      return `http://${host}:${port}/${path}`;
    },
    async close() {
      closed = true;
      const running = await started?.catch(() => undefined);
      if (!running) return;
      running.server.closeAllConnections();
      await new Promise((done) => running.server.close(done));
    },
  };
}
