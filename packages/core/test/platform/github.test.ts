import { describe, expect, it } from "vite-plus/test";
import { buildGitHubApiUrl, parseGhApiResponse } from "../../src/platform/github.ts";

describe("GitHub CLI response and URL helpers", () => {
  it("skips HTTP proxy CONNECT and interim 100 Continue header blocks", () => {
    const proxied = [
      "HTTP/1.1 200 Connection established",
      "Proxy-Agent: corp-proxy/1.0",
      "",
      "HTTP/2 200",
      "Content-Type: application/json; charset=utf-8",
      'Link: <https://api.github.com/repos/o/r/issues?page=2>; rel="next"',
      "",
      JSON.stringify([{ number: 42, title: "Fix proxy parsing" }]),
    ].join("\r\n");

    const parsed = parseGhApiResponse(proxied);
    expect(parsed.status).toBe(200);
    expect(parsed.headers["content-type"]).toBe("application/json; charset=utf-8");
    expect(parsed.headers.link).toContain('rel="next"');
    expect(parsed.body).toEqual([{ number: 42, title: "Fix proxy parsing" }]);

    const withContinue = [
      "HTTP/1.1 100 Continue",
      "",
      "HTTP/1.1 200 OK",
      "X-RateLimit-Remaining: 4999",
      "",
      '{"login":"octocat"}',
    ].join("\r\n");

    const parsedContinue = parseGhApiResponse(withContinue);
    expect(parsedContinue.status).toBe(200);
    expect(parsedContinue.headers["x-ratelimit-remaining"]).toBe("4999");
    expect(parsedContinue.body).toEqual({ login: "octocat" });
  });

  it("preserves HTTP status on non-JSON error responses instead of throwing SyntaxError", () => {
    const html502 = [
      "HTTP/2 502",
      "Content-Type: text/html",
      "Retry-After: 30",
      "",
      "<html><body><h1>502 Bad Gateway</h1></body></html>",
    ].join("\r\n");

    const parsed = parseGhApiResponse(html502);
    expect(parsed.status).toBe(502);
    expect(parsed.headers["retry-after"]).toBe("30");
    expect(parsed.body).toBeNull();

    const empty204 = "HTTP/2 204\r\n\r\n";
    expect(parseGhApiResponse(empty204)).toEqual({ status: 204, headers: {}, body: null });

    expect(() => parseGhApiResponse("HTTP/2 200\r\n\r\nnot-json")).toThrow();
    expect(() => parseGhApiResponse("not an http response")).toThrow();
  });

  it("pins anonymous GitHub API paths strictly to https://api.github.com", () => {
    expect(buildGitHubApiUrl("repos/Lingwcy/eta/issues?page=1").href).toBe(
      "https://api.github.com/repos/Lingwcy/eta/issues?page=1",
    );
    expect(() => buildGitHubApiUrl("https://evil.example/steal")).toThrow();
    expect(() => buildGitHubApiUrl("//evil.example/steal")).toThrow();
  });
});
