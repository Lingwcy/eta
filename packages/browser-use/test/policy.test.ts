import { expect, test } from "vite-plus/test";
import { browserUrl, originNeedingApproval, redactUrl, urlAllowed } from "../src/policy.ts";

test.each([
  ["localhost:3000/a?b#c", "http://localhost:3000/a?b#c"],
  ["LOCALHOST:3000", "http://localhost:3000/"],
  ["[::1]:80/x", "http://[::1]/x"],
  ["192.168.1.5", "http://192.168.1.5/"],
  ["example.com", "https://example.com/"],
  ["localhost.example.com:81", "https://localhost.example.com:81/"],
  ["http://example.com", "http://example.com/"],
])("%s opens as %s", (input, expected) => expect(browserUrl(input).href).toBe(expected));

test.each(["file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "about:blank"])(
  "%s is refused",
  (input) => expect(() => browserUrl(input)).toThrow(/只能打开/),
);

test.each([
  ["http://127.0.0.1:3000/", undefined],
  ["http://0x7f.1/", undefined],
  ["http://[::ffff:127.0.0.1]/", undefined],
  ["http://app.localhost/", undefined],
  ["http://10.0.0.1/", undefined],
  ["http://172.32.0.1/", "http://172.32.0.1"],
  ["http://169.254.169.254/latest", "http://169.254.169.254"],
  ["http://127.0.0.1.nip.io/", "http://127.0.0.1.nip.io"],
  ["http://localhost@evil.test/", "http://evil.test"],
  ["https://10.example.com/", "https://10.example.com"],
])("%s needs approval for %s", (url, origin) => expect(originNeedingApproval(url)).toBe(origin));

test("approval covers exactly one origin", () => {
  const access = { unrestricted: false, approvedOrigins: new Set(["https://a.test"]) };
  expect(urlAllowed("https://a.test/x", access)).toBe(true);
  expect(urlAllowed("http://a.test/x", access)).toBe(false);
  expect(urlAllowed("https://sub.a.test/", access)).toBe(false);
  expect(urlAllowed("https://b.test/", { ...access, unrestricted: true })).toBe(true);
});

test("credentials are removed from addresses", () =>
  expect(redactUrl("https://me:p%40ss@a.test/x?u=me@b")).toBe("https://a.test/x?u=me@b"));
