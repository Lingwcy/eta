import { BrowserError } from "./protocol.ts";
import type { BrowserAccess } from "./protocol.ts";

function ipv4Octets(hostname: string) {
  // WHATWG URLs normalize every IPv4 spelling (octal, hex, short forms) to four decimal parts.
  const parts = hostname.split(".").map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : NaN));
  return parts.length === 4 && parts.every((part) => part <= 255) ? parts : undefined;
}

/**
 * Loopback and private development hosts need no approval. Link-local addresses are excluded:
 * 169.254.169.254 serves cloud credentials.
 */
export function isLocalHostname(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "::")
    return true;
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  const octets = mapped
    ? mapped.slice(1).flatMap((part) => {
        const value = Number.parseInt(part, 16);
        return [value >> 8, value & 0xff];
      })
    : ipv4Octets(host);
  if (!octets) return false;
  const [a, b] = octets as [number, number];
  return (
    host === "0.0.0.0" ||
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/**
 * Normalize an address the agent asked for. Only http(s) reaches the browser; a bare host uses
 * http for local development and https otherwise.
 */
export function browserUrl(input: string): URL {
  const text = input.trim();
  const hostPort = /^(?:[\w.-]+|\[[\da-f:.]+\]):\d+(?:[/?#]|$)/i.test(text);
  const scheme = hostPort ? undefined : /^([a-z][a-z\d+.-]*):/i.exec(text)?.[1]?.toLowerCase();
  if (scheme && scheme !== "http" && scheme !== "https")
    throw new BrowserError("url_blocked", `浏览器只能打开 http 和 https 网址，已拒绝 ${scheme}:`);
  try {
    if (!text || /\s/.test(text)) throw new Error("not a URL");
    if (scheme) return new URL(text);
    const url = new URL(`https://${text}`);
    return isLocalHostname(url.hostname) ? new URL(`http://${text}`) : url;
  } catch {
    throw new BrowserError(
      "invalid_input",
      "请提供完整的 http(s) 网址，例如 http://localhost:3000",
    );
  }
}

/** The site a URL belongs to, without credentials; undefined for blank, error and non-web pages. */
export function browserOrigin(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : undefined;
  } catch {
    return undefined;
  }
}

/** Remove credentials embedded in a URL before it is shown or recorded. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return url;
    parsed.username = "";
    parsed.password = "";
    return parsed.href;
  } catch {
    return url;
  }
}

/** The origin a user must approve before this URL is opened or read, if any. */
export function originNeedingApproval(url: string): string | undefined {
  const origin = browserOrigin(url);
  return origin && !isLocalHostname(new URL(origin).hostname) ? origin : undefined;
}

export function urlAllowed(url: string, access: BrowserAccess): boolean {
  const origin = originNeedingApproval(url);
  return !origin || access.unrestricted || access.approvedOrigins.has(origin);
}

export function assertUrlAllowed(url: string, access: BrowserAccess) {
  if (urlAllowed(url, access)) return;
  const origin = originNeedingApproval(url)!;
  throw new BrowserError("approval_required", `访问 ${origin} 需要用户批准`, { url: origin });
}
