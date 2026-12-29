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
