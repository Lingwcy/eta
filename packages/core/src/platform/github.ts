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
const Login = Schema.Struct({ login: Schema.NonEmptyString });
const exec = promisify(execFile);

/** Resolve a GitHub API path strictly against https://api.github.com. */
export function buildGitHubApiUrl(path: string): URL {
  if (!path || path.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(path)) {
    throw new Error("Invalid GitHub API path");
  }
  const url = new URL(path, `${GITHUB_API_ORIGIN}/`);
  if (url.origin !== GITHUB_API_ORIGIN || url.username || url.password) {
    throw new Error("Invalid GitHub API path");
  }
  return url;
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
        parsedHeaders[line.slice(0, split).toLowerCase()] = line.slice(split + 1).trim();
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
      if (token) {
        const stdout = await exec(
          "gh",
          ["api", "--hostname", "github.com", "--include", "--", path],
          {
            timeout: 15000,
            maxBuffer: 8 * 1024 * 1024,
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
      const response = await fetch(buildGitHubApiUrl(path), {
        signal: AbortSignal.timeout(15000),
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "Eta",
          "X-GitHub-Api-Version": "2022-11-28",
        },
      });
      const text = await response.text();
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
