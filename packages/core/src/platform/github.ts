import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { Schema } from "effect";
import type { GitHubIdentity } from "../shared/github.ts";

export interface GitHubResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}
/** A host-provided transport session pins credentials for a query; credentials never enter the client DTO. */
export interface GitHubSession {
  readonly key: string;
  readonly identity: GitHubIdentity;
  request(path: string): Promise<GitHubResponse>;
}
export interface GitHubAdapter {
  session(): Promise<GitHubSession>;
}

const GITHUB_API_ORIGIN = "https://api.github.com";
const HTTP_STATUS_LINE = /^HTTP\/[\d.]+\s+(\d{3})\b/;
const MAX_GITHUB_RESPONSE_BYTES = 8 * 1024 * 1024;
const Login = Schema.Struct({ login: Schema.NonEmptyString });
const exec = promisify(execFile);

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Resolve a GitHub API path strictly against https://api.github.com. */
export function buildGitHubApiUrl(path: string): URL {
  if (
    !path ||
    hasControlChar(path) ||
    path.startsWith("//") ||
    path.startsWith("/\\") ||
    path.startsWith("\\") ||
    /^[a-z][a-z0-9+.-]*:/i.test(path)
  ) {
    throw new Error("Invalid GitHub API path");
  }
  const url = new URL(path, `${GITHUB_API_ORIGIN}/`);
  if (url.origin !== GITHUB_API_ORIGIN || url.username || url.password) {
    throw new Error("Invalid GitHub API path");
  }
  return url;
}

export async function readBoundedResponseText(
  response: Response,
  maxBytes = MAX_GITHUB_RESPONSE_BYTES,
): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new Error("GitHub API response exceeded maximum allowed size");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        throw new Error("GitHub API response exceeded maximum allowed size");
      }
      chunks.push(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

/**
 * Parse `gh api --include` stdout, skipping any proxy CONNECT or interim 1xx header blocks
 * and preserving HTTP status codes when error responses return HTML or empty bodies.
 */
export function parseGhApiResponse(stdout: string): GitHubResponse {
  let remaining = stdout;
  let status = NaN;
  let headers: Record<string, string> = {};

  while (HTTP_STATUS_LINE.test(remaining)) {
    const separator = remaining.match(/\r?\n\r?\n/);
    if (!separator || separator.index === undefined) {
      throw new Error("Invalid GitHub CLI response");
    }
    const headerLines = remaining.slice(0, separator.index).split(/\r?\n/);
    const statusLine = headerLines.shift() ?? "";
    const parsedStatus = Number(statusLine.match(HTTP_STATUS_LINE)?.[1]);
    if (!Number.isInteger(parsedStatus)) {
      throw new Error("Invalid GitHub CLI response");
    }
    const parsedHeaders: Record<string, string> = {};
    for (const line of headerLines) {
      const split = line.indexOf(":");
      if (split > 0) {
        const key = line.slice(0, split).trim().toLowerCase();
        if (!key) continue;
        Object.defineProperty(parsedHeaders, key, {
          value: line.slice(split + 1).trim(),
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
    }
    status = parsedStatus;
    headers = parsedHeaders;
    remaining = remaining.slice(separator.index + separator[0].length);
  }

  if (!Number.isInteger(status)) {
    throw new Error("Invalid GitHub CLI response");
  }

  const trimmedBody = remaining.trim();
  if (!trimmedBody) {
    return { status, headers, body: null };
  }
  try {
    return { status, headers, body: JSON.parse(trimmedBody) };
  } catch {
    if (status >= 400) {
      return { status, headers, body: null };
    }
    throw new Error("Invalid GitHub CLI JSON response");
  }
}

/** Uses the host's gh login when available, otherwise anonymous HTTPS for public repositories. */
export const defaultGitHubAdapter: GitHubAdapter = {
  async session() {
    const token = await exec("gh", ["auth", "token", "--hostname", "github.com"], {
      timeout: 10000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    }).then(
      (result) => result.stdout.trim(),
      () => undefined,
    );
    const request = async (path: string): Promise<GitHubResponse> => {
      const apiUrl = buildGitHubApiUrl(path);
      if (token) {
        const normalizedPath = `${apiUrl.pathname.replace(/^\/+/, "")}${apiUrl.search}`;
        const stdout = await exec(
          "gh",
          ["api", "--hostname", "github.com", "--include", "--", normalizedPath],
          {
            timeout: 15000,
            maxBuffer: MAX_GITHUB_RESPONSE_BYTES,
            windowsHide: true,
            env: { ...process.env, GH_TOKEN: token, GH_HOST: "github.com" },
          },
        ).then(
          (result) => result.stdout,
          (error: unknown) => {
            if (
              error instanceof Error &&
              "stdout" in error &&
              typeof error.stdout === "string" &&
              error.stdout.startsWith("HTTP/")
            )
              return error.stdout;
            throw new Error("GitHub CLI request failed");
          },
        );
        return parseGhApiResponse(stdout);
      }
      const response = await fetch(apiUrl, {
        signal: AbortSignal.timeout(15000),
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "Eta",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
      const text = await readBoundedResponseText(response, MAX_GITHUB_RESPONSE_BYTES);
      let body: unknown = null;
      if (text.trim()) {
        try {
          body = JSON.parse(text);
        } catch {
          if (response.status < 400) throw new Error("Invalid GitHub API JSON response");
        }
      }
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body,
      };
    };
    let login: string | undefined;
    if (token) {
      const user = await request("user");
      if (user.status === 200) login = Schema.decodeUnknownSync(Login)(user.body).login;
    }
    return {
      key: token
        ? `${createHash("sha256").update(token).digest("hex")}:${login ?? "unauthenticated"}`
        : "anonymous",
      identity: {
        authenticated: Boolean(login),
        source: token ? "gh" : "anonymous",
        ...(login ? { login } : {}),
      },
      request,
    };
  },
};
