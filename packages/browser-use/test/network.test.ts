import { expect, test } from "vite-plus/test";
import { mergeEmulation, screenCommand } from "../src/emulation.ts";
import { NetworkLog, redactHeaders, routeFor, urlMatches } from "../src/network.ts";

const sent = (requestId: string, url: string, extra = {}) =>
  [
    "Network.requestWillBeSent",
    { requestId, type: "Fetch", timestamp: 1, request: { method: "GET", url }, ...extra },
  ] as const;

test("a redirect keeps both hops, and frames do not mix up equal request ids", () => {
  const log = new NetworkLog();
  log.event(...sent("1", "http://a.test/old"));
  log.event(...sent("1", "http://a.test/new", { redirectResponse: { status: 302 }, timestamp: 2 }));
  log.event(...sent("1", "http://b.test/frame"), "child");
  log.event("Network.responseReceived", { requestId: "1", response: { status: 200 } });
  log.event("Network.loadingFinished", { requestId: "1", timestamp: 2.5, encodedDataLength: 9 });
  expect(log.list({}).requests).toMatchObject([
    { url: "http://a.test/old", status: 302, durationMs: 1000 },
    { url: "http://a.test/new", status: 200, durationMs: 500, bytes: 9 },
    { url: "http://b.test/frame" },
  ]);
  expect(log.list({}).requests[2]).not.toHaveProperty("status");
});

test("old requests are dropped and the newest are listed", () => {
  const log = new NetworkLog();
  for (let index = 0; index < 400; index++)
    log.event(...sent(`${index}`, `http://a.test/${index}`));
  const { total, requests } = log.list({ limit: 2 });
  expect(total).toBe(300);
  expect(requests.map(({ id }) => id)).toEqual(["r399", "r400"]);
  expect(log.find("r1")).toBeUndefined();

  // Zero and negative limits return empty rather than leaking the full history via slice(-0).
  expect(log.list({ limit: 0 })).toEqual({ total: 300, requests: [] });
  expect(log.list({ limit: -5 })).toEqual({ total: 300, requests: [] });
  expect(log.list({ limit: Number.NaN }).requests).toHaveLength(50);
});

test("urlMatches handles pathological wildcard patterns in linear time and NetworkLog avoids NaN duration and split surrogates", () => {
  const started = Date.now();
  expect(urlMatches(`${"*a".repeat(30)}*b`, "a".repeat(80))).toBe(false);
  expect(Date.now() - started).toBeLessThan(200);

  const log = new NetworkLog();
  const emojiUrl = `http://a.test/${"x".repeat(485)}😀tail`;
  log.event("Network.requestWillBeSent", {
    requestId: "emoji",
    type: "Fetch",
    request: { method: "POST", url: emojiUrl, postData: `${"p".repeat(19_999)}😀end` },
  });
  log.event("Network.loadingFinished", { requestId: "emoji", encodedDataLength: 10 });

  const listed = log.list({ limit: 10 }).requests[0]!;
  expect(listed.url.isWellFormed()).toBe(true);
  expect(listed).not.toHaveProperty("durationMs");
  expect(log.find(listed.id)?.postData?.isWellFormed()).toBe(true);
});

test("credentials in headers are hidden", () =>
  expect(
    redactHeaders({ Authorization: "x", "Set-Cookie": "x", "X-Api-Key": "x", Accept: "json" }),
  ).toEqual({
    Authorization: "(hidden)",
    "Set-Cookie": "(hidden)",
    "X-Api-Key": "(hidden)",
    Accept: "json",
  }));

test.each([
  ["/api", "http://a.test/api/users", true],
  ["*/api", "http://a.test/api/users", false],
  ["*/api/*", "http://a.test/api/users?x=1", true],
  ["a.test/(x", "http://a.test/(x", true],
  ["*?q=1", "http://a.test/?q=1", true],
])("%s against %s: %s", (pattern, url, expected) =>
  expect(urlMatches(pattern, url)).toBe(expected),
);

test("the newest matching route answers, including its preflight", () => {
  const routes = [{ url: "/api" }, { url: "/api", method: "post", status: 500 }];
  expect(routeFor(routes, "GET", "http://a.test/api")).toBe(routes[0]);
  expect(routeFor(routes, "POST", "http://a.test/api")).toBe(routes[1]);
  expect(routeFor(routes, "OPTIONS", "http://a.test/api")).toBe(routes[1]);
  expect(routeFor(routes, "GET", "http://a.test/")).toBeUndefined();
});

test("a device replaces an earlier size, other settings stay", () => {
  const custom = mergeEmulation({ colorScheme: "dark" }, { width: 500, height: 400 });
  expect(screenCommand(custom)[1]).toMatchObject({ width: 500, height: 400, mobile: false });
  const phone = mergeEmulation(custom, { device: "iphone" });
  expect(phone).toEqual({ colorScheme: "dark", device: "iphone" });
  expect(screenCommand(phone)[1]).toMatchObject({ width: 390, mobile: true });
  expect(screenCommand({ colorScheme: "dark" })[0]).toBe("Emulation.clearDeviceMetricsOverride");
});
