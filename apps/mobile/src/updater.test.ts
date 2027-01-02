import { expect, test, vi } from "vite-plus/test";
import {
  compareSemver,
  createMobileUpdater,
  FOREGROUND_CHECK_INTERVAL_MS,
  parseSemver,
  parseSha256Text,
  pickMobileRelease,
  STARTUP_CHECK_DELAY_MS,
  type GitHubRelease,
  type UpdaterAdapter,
} from "./updater.ts";

function createAdapter(overrides: Partial<UpdaterAdapter> = {}): UpdaterAdapter {
  return {
    platform: "android",
    fetchReleases: vi.fn(async () => []),
    fetchText: vi.fn(async () => ""),
    getInstalledVersion: vi.fn(async () => ({ version: "0.1.0", versionCode: 1 })),
    startDownloadApk: vi.fn(() => ({
      promise: Promise.resolve({ fileUri: "file:///cache/eta-mobile-0.2.0.apk" }),
      cancel: vi.fn(),
    })),
    sha256File: vi.fn(async () => "a".repeat(64)),
    deleteFile: vi.fn(async () => {}),
    canRequestPackageInstalls: vi.fn(async () => true),
    openUnknownAppSourcesSettings: vi.fn(async () => {}),
    installApk: vi.fn(async () => {}),
    openExternalUrl: vi.fn(async () => {}),
    ...overrides,
  };
}

test("parseSemver & compareSemver accept mobile-scoped and standard tags and reject prereleases", () => {
  const a = parseSemver("mobile-v0.2.0");
  const b = parseSemver("v0.10.1");
  expect(a).toEqual({ major: 0, minor: 2, patch: 0, raw: "0.2.0", mobileScoped: true });
  expect(b).toEqual({ major: 0, minor: 10, patch: 1, raw: "0.10.1", mobileScoped: false });
  expect(compareSemver(a!, b!)).toBe(-1);
  expect(parseSemver("v0.2.0-beta.1")).toBeNull();
});

test("pickMobileRelease chooses newest non-draft Android APK release and ignores desktop-only releases", () => {
  const releases: GitHubRelease[] = [
    {
      tag_name: "v0.9.0",
      html_url: "https://github.com/Lingwcy/eta/releases/tag/v0.9.0",
      assets: [
        { name: "Eta-0.9.0-mac-arm64.dmg", browser_download_url: "https://example.com/mac.dmg" },
      ],
    },
    {
      tag_name: "mobile-v0.3.0",
      draft: true,
      html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.3.0",
      assets: [
        {
          name: "Eta-mobile-0.3.0-android.apk",
          browser_download_url: "https://example.com/030.apk",
        },
      ],
    },
    {
      tag_name: "mobile-v0.2.0",
      html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
      assets: [
        {
          name: "Eta-mobile-0.2.0-android.apk",
          browser_download_url: "https://example.com/020.apk",
          size: 2048,
        },
        {
          name: "Eta-mobile-0.2.0-android.apk.sha256",
          browser_download_url: "https://example.com/020.apk.sha256",
        },
      ],
    },
  ];
  const picked = pickMobileRelease(releases, "0.1.0", "android");
  expect(picked).toMatchObject({
    version: "0.2.0",
    tag: "mobile-v0.2.0",
    downloadUrl: "https://example.com/020.apk",
    sha256Url: "https://example.com/020.apk.sha256",
  });
  expect(
    parseSha256Text(
      `${"f".repeat(64)}  Eta-mobile-0.2.0-android.apk`,
      "Eta-mobile-0.2.0-android.apk",
    ),
  ).toBe("f".repeat(64));
});

test("downloads APK, verifies SHA-256, handles missing install permission on resume, and installs", async () => {
  let canInstall = false;
  let onProgressCb: ((bytes: number, total: number) => void) | undefined;
  let resolveDownload!: (res: { fileUri: string }) => void;

  const adapter = createAdapter({
    fetchReleases: async () => [
      {
        tag_name: "mobile-v0.2.0",
        html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
        assets: [
          {
            name: "Eta-mobile-0.2.0-android.apk",
            browser_download_url: "https://example.com/020.apk",
            size: 1000,
          },
          {
            name: "Eta-mobile-0.2.0-android.apk.sha256",
            browser_download_url: "https://example.com/020.apk.sha256",
          },
        ],
      },
    ],
    fetchText: async () => `${"b".repeat(64)}  Eta-mobile-0.2.0-android.apk\n`,
    sha256File: async () => "b".repeat(64),
    canRequestPackageInstalls: async () => canInstall,
    startDownloadApk: (_candidate, onProgress) => {
      onProgressCb = onProgress;
      return {
        promise: new Promise((resolve) => {
          resolveDownload = resolve;
        }),
        cancel: vi.fn(),
      };
    },
  });

  const updater = createMobileUpdater({ adapter, initialVersion: "0.1.0" });
  await updater.check(true);
  expect(updater.getSnapshot().state.status).toBe("available");

  const downloadPromise = updater.downloadAndInstall();
  await Promise.resolve();
  onProgressCb?.(450, 1000);
  expect(updater.getSnapshot().state).toMatchObject({ status: "downloading", percent: 45 });

  resolveDownload({ fileUri: "file:///cache/eta-mobile-0.2.0.apk" });
  await downloadPromise;
  expect(updater.getSnapshot().state.status).toBe("permission-required");
  expect(adapter.installApk).not.toHaveBeenCalled();

  await updater.requestInstallPermission();
  expect(adapter.openUnknownAppSourcesSettings).toHaveBeenCalledOnce();

  canInstall = true;
  await updater.onForeground();
  expect(updater.getSnapshot().state.status).toBe("downloaded");
  expect(adapter.installApk).toHaveBeenCalledWith("file:///cache/eta-mobile-0.2.0.apk");
});

test("rejects SHA-256 mismatch, deletes downloaded APK, and supports cancelling active download", async () => {
  const cancelSpy = vi.fn();
  let rejectDownload!: (error: Error) => void;
  const adapter = createAdapter({
    fetchReleases: async () => [
      {
        tag_name: "mobile-v0.2.0",
        html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
        assets: [
          {
            name: "Eta-mobile-0.2.0-android.apk",
            browser_download_url: "https://example.com/020.apk",
            digest: `sha256:${"c".repeat(64)}`,
          },
        ],
      },
    ],
    sha256File: async () => "0".repeat(64),
    startDownloadApk: () => ({
      promise: Promise.resolve({ fileUri: "file:///cache/corrupt.apk" }),
      cancel: cancelSpy,
    }),
  });

  const updater = createMobileUpdater({ adapter, initialVersion: "0.1.0" });
  await updater.check(true);
  await updater.downloadAndInstall();

  expect(adapter.deleteFile).toHaveBeenCalledWith("file:///cache/corrupt.apk");
  expect(adapter.installApk).not.toHaveBeenCalled();
  expect(updater.getSnapshot().state).toMatchObject({
    status: "error",
    message: "APK checksum mismatch",
  });

  // Cancel resets back to "available" rather than "error".
  const cancelAdapter = createAdapter({
    fetchReleases: async () => [
      {
        tag_name: "mobile-v0.2.0",
        html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
        assets: [
          {
            name: "Eta-mobile-0.2.0-android.apk",
            browser_download_url: "https://example.com/020.apk",
          },
        ],
      },
    ],
    startDownloadApk: () => ({
      promise: new Promise((_resolve, reject) => {
        rejectDownload = reject;
      }),
      cancel: () => {
        cancelSpy();
        rejectDownload(new Error("Download cancelled"));
      },
    }),
  });
  const cancellable = createMobileUpdater({ adapter: cancelAdapter, initialVersion: "0.1.0" });
  await cancellable.check(true);
  const pending = cancellable.downloadAndInstall();
  cancellable.cancelDownload();
  await pending;
  expect(cancelSpy).toHaveBeenCalledOnce();
  expect(cancellable.getSnapshot().state.status).toBe("available");
});

test.each([false, true])(
  "late cancelled download failure cannot reset its replacement (replacement finished=%s)",
  async (finished) => {
    const first = Promise.withResolvers<{ fileUri: string }>();
    const second = Promise.withResolvers<{ fileUri: string }>();
    let starts = 0;
    const adapter = createAdapter({
      fetchReleases: async () => [
        {
          tag_name: "mobile-v0.2.0",
          html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
          assets: [
            {
              name: "Eta-mobile-0.2.0-android.apk",
              browser_download_url: "https://example.com/020.apk",
            },
          ],
        },
      ],
      startDownloadApk: () => ({
        promise: starts++ === 0 ? first.promise : second.promise,
        cancel: () => {},
      }),
    });
    const updater = createMobileUpdater({ adapter, initialVersion: "0.1.0" });
    await updater.check();
    const old = updater.downloadAndInstall();
    updater.cancelDownload();
    const replacement = updater.downloadAndInstall();
    try {
      if (finished) {
        second.resolve({ fileUri: "file:///cache/new.apk" });
        await replacement;
      }
      first.reject(new Error("Late cancelled task failure"));
      await old;
      expect(updater.getSnapshot().state).toMatchObject(
        finished
          ? { status: "downloaded", fileUri: "file:///cache/new.apk" }
          : { status: "downloading" },
      );
      if (!finished) {
        second.resolve({ fileUri: "file:///cache/new.apk" });
        await replacement;
      }
      expect(updater.getSnapshot().state).toMatchObject({
        status: "downloaded",
        fileUri: "file:///cache/new.apk",
      });
      expect(adapter.installApk).toHaveBeenCalledOnce();
    } finally {
      first.resolve({ fileUri: "file:///cache/old.apk" });
      second.resolve({ fileUri: "file:///cache/new.apk" });
      await Promise.allSettled([old, replacement]);
      updater.dispose();
    }
  },
);

test("synchronous download setup errors are observable and do not block a later retry", async () => {
  let starts = 0;
  const adapter = createAdapter({
    fetchReleases: async () => [
      {
        tag_name: "mobile-v0.2.0",
        html_url: "https://example.com/release",
        assets: [
          {
            name: "Eta-mobile-0.2.0-android.apk",
            browser_download_url: "https://example.com/update.apk",
          },
        ],
      },
    ],
    startDownloadApk: () => {
      if (starts++ === 0) throw new Error("cache unavailable");
      return { promise: Promise.resolve({ fileUri: "file:///cache/retry.apk" }), cancel: () => {} };
    },
  });
  const updater = createMobileUpdater({ adapter, initialVersion: "0.1.0" });
  try {
    await updater.check();
    await expect(updater.downloadAndInstall()).resolves.toBeUndefined();
    expect(updater.getSnapshot().state).toEqual({
      status: "error",
      message: "cache unavailable",
      releaseUrl: "https://example.com/release",
    });
    expect(adapter.installApk).not.toHaveBeenCalled();
    await updater.check();
    await updater.downloadAndInstall();
    expect(updater.getSnapshot().state).toMatchObject({
      status: "downloaded",
      fileUri: "file:///cache/retry.apk",
    });
    expect(adapter.installApk).toHaveBeenCalledOnce();
  } finally {
    updater.dispose();
  }
});

test("auto-check runs on startup delay, throttles foreground re-checks, and iOS opens release page", async () => {
  vi.useFakeTimers();
  let clock = 1_000;
  const iosAdapter = createAdapter({
    platform: "ios",
    fetchReleases: vi.fn(async () => [
      {
        tag_name: "mobile-v0.2.0",
        html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
      },
    ]),
  });

  const updater = createMobileUpdater({
    adapter: iosAdapter,
    initialVersion: "0.1.0",
    now: () => clock,
  });
  updater.start();
  expect(iosAdapter.fetchReleases).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(STARTUP_CHECK_DELAY_MS);
  expect(iosAdapter.fetchReleases).toHaveBeenCalledTimes(1);
  expect(updater.getSnapshot().state.status).toBe("available");

  await updater.downloadAndInstall();
  expect(iosAdapter.openExternalUrl).toHaveBeenCalledWith(
    "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
  );

  // Too soon on foreground -> no extra network check.
  clock += 60_000;
  await updater.onForeground();
  expect(iosAdapter.fetchReleases).toHaveBeenCalledTimes(1);

  // After interval elapsed -> foreground re-check fires.
  clock += FOREGROUND_CHECK_INTERVAL_MS;
  await updater.onForeground();
  expect(iosAdapter.fetchReleases).toHaveBeenCalledTimes(2);

  updater.dispose();
  vi.useRealTimers();
});

test("pickMobileRelease rejects non-HTTPS APK downloads and sanitizes non-HTTPS release/checksum URLs", () => {
  const releases: GitHubRelease[] = [
    {
      tag_name: "mobile-v0.4.0",
      html_url: "intent://evil/#Intent;end",
      assets: [
        {
          name: "Eta-mobile-0.4.0-android.apk",
          browser_download_url: "http://insecure.example.com/040.apk",
        },
      ],
    },
    {
      tag_name: "mobile-v0.3.0",
      html_url: "javascript:alert(1)",
      assets: [
        {
          name: "Eta-mobile-0.3.0-android.apk",
          browser_download_url: "https://user:pass@example.com/030.apk",
        },
      ],
    },
    {
      tag_name: "mobile-v0.2.0",
      html_url: "javascript:alert(1)",
      assets: [
        {
          name: "Eta-mobile-0.2.0-android.apk",
          browser_download_url: "https://example.com/020.apk",
        },
        {
          name: "Eta-mobile-0.2.0-android.apk.sha256",
          browser_download_url: "http://insecure.example.com/020.apk.sha256",
        },
      ],
    },
  ];

  const picked = pickMobileRelease(releases, "0.1.0", "android");
  expect(picked).toMatchObject({
    version: "0.2.0",
    releaseUrl: "https://github.com/Lingwcy/eta/releases",
    downloadUrl: "https://example.com/020.apk",
    sha256Url: undefined,
  });
});

test("concurrent onForeground resumes after granting install permission only invoke installApk once", async () => {
  let canInstall = false;
  const gate = Promise.withResolvers<boolean>();
  let permissionCalls = 0;
  const adapter = createAdapter({
    fetchReleases: async () => [
      {
        tag_name: "mobile-v0.2.0",
        html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
        assets: [
          {
            name: "Eta-mobile-0.2.0-android.apk",
            browser_download_url: "https://example.com/020.apk",
          },
        ],
      },
    ],
    canRequestPackageInstalls: async () => {
      permissionCalls++;
      if (permissionCalls === 1) return canInstall;
      return gate.promise;
    },
  });

  const updater = createMobileUpdater({ adapter, initialVersion: "0.1.0" });
  try {
    await updater.check(true);
    await updater.downloadAndInstall();
    expect(updater.getSnapshot().state.status).toBe("permission-required");

    canInstall = true;
    const first = updater.onForeground();
    const second = updater.onForeground();
    gate.resolve(true);
    await Promise.all([first, second]);

    expect(adapter.installApk).toHaveBeenCalledTimes(1);
    expect(updater.getSnapshot().state.status).toBe("downloaded");
  } finally {
    updater.dispose();
  }
});

test.each(["fetch-error", "invalid-body"] as const)(
  "fails closed and deletes downloaded APK when published sidecar checksum fails (%s)",
  async (mode) => {
    const adapter = createAdapter({
      fetchReleases: async () => [
        {
          tag_name: "mobile-v0.2.0",
          html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
          assets: [
            {
              name: "Eta-mobile-0.2.0-android.apk",
              browser_download_url: "https://example.com/020.apk",
            },
            {
              name: "Eta-mobile-0.2.0-android.apk.sha256",
              browser_download_url: "https://example.com/020.apk.sha256",
            },
          ],
        },
      ],
      fetchText:
        mode === "fetch-error"
          ? vi.fn(async () => {
              throw new Error("network dropped");
            })
          : vi.fn(async () => "not-a-valid-checksum\n"),
      startDownloadApk: () => ({
        promise: Promise.resolve({ fileUri: "file:///cache/unverified.apk" }),
        cancel: vi.fn(),
      }),
    });

    const updater = createMobileUpdater({ adapter, initialVersion: "0.1.0" });
    try {
      await updater.check(true);
      await updater.downloadAndInstall();
      expect(adapter.deleteFile).toHaveBeenCalledWith("file:///cache/unverified.apk");
      expect(adapter.installApk).not.toHaveBeenCalled();
      expect(updater.getSnapshot().state).toMatchObject({
        status: "error",
        message: "APK checksum verification failed",
      });
    } finally {
      updater.dispose();
    }
  },
);

test("clamps non-finite download progress and aborts sidecar checksum fetch on cancel", async () => {
  let onProgressCb: ((bytes: number, total: number) => void) | undefined;
  let capturedSignal: AbortSignal | undefined;
  const checksumGate = Promise.withResolvers<string>();
  const downloadGate = Promise.withResolvers<{ fileUri: string }>();

  const adapter = createAdapter({
    fetchReleases: async () => [
      {
        tag_name: "mobile-v0.2.0",
        html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
        assets: [
          {
            name: "Eta-mobile-0.2.0-android.apk",
            browser_download_url: "https://example.com/020.apk",
            size: 1000,
          },
          {
            name: "Eta-mobile-0.2.0-android.apk.sha256",
            browser_download_url: "https://example.com/020.apk.sha256",
          },
        ],
      },
    ],
    fetchText: (_url, signal) => {
      capturedSignal = signal;
      return checksumGate.promise;
    },
    startDownloadApk: (_candidate, onProgress) => {
      onProgressCb = onProgress;
      return { promise: downloadGate.promise, cancel: vi.fn() };
    },
  });

  const updater = createMobileUpdater({ adapter, initialVersion: "0.1.0" });
  try {
    await updater.check(true);
    const pending = updater.downloadAndInstall();
    await Promise.resolve();

    onProgressCb?.(Number.NaN, Number.NaN);
    expect(updater.getSnapshot().state).toMatchObject({
      status: "downloading",
      percent: 0,
      bytesWritten: 0,
      totalBytes: 1000,
    });
    onProgressCb?.(-50, 1000);
    expect(updater.getSnapshot().state).toMatchObject({
      status: "downloading",
      percent: 0,
      bytesWritten: 0,
    });
    onProgressCb?.(5000, 1000);
    expect(updater.getSnapshot().state).toMatchObject({
      status: "downloading",
      percent: 100,
    });

    downloadGate.resolve({ fileUri: "file:///cache/pending.apk" });
    await vi.waitFor(() => expect(capturedSignal).toBeDefined());
    expect(capturedSignal?.aborted).toBe(false);

    updater.cancelDownload();
    expect(capturedSignal?.aborted).toBe(true);
    checksumGate.reject(new Error("aborted"));
    await pending;
    expect(adapter.deleteFile).toHaveBeenCalledWith("file:///cache/pending.apk");
    expect(updater.getSnapshot().state.status).toBe("available");
  } finally {
    checksumGate.resolve("");
    downloadGate.resolve({ fileUri: "file:///cache/pending.apk" });
    updater.dispose();
  }
});

test("check() awaits in-flight getInstalledVersion started by start(), cancel during permission check deletes APK, and dispose tolerates throwing cancel()", async () => {
  const versionGate = Promise.withResolvers<{ version: string; versionCode?: number }>();
  const permGate = Promise.withResolvers<boolean>();

  const adapter = createAdapter({
    getInstalledVersion: () => versionGate.promise,
    fetchReleases: async () => [
      {
        tag_name: "mobile-v0.2.0",
        html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
        assets: [
          {
            name: "Eta-mobile-0.2.0-android.apk",
            browser_download_url: "https://example.com/020.apk",
            size: 1000,
          },
        ],
      },
    ],
    canRequestPackageInstalls: () => permGate.promise,
    startDownloadApk: () => ({
      promise: Promise.resolve({ fileUri: "file:///cache/race.apk" }),
      cancel: () => {
        throw new Error("native cancel boom");
      },
    }),
  });

  // 1. start() kicks off getInstalledVersion(); immediate check() must wait so installed 0.2.0 is not offered as an update.
  const updater = createMobileUpdater({
    adapter,
    initialVersion: "0.1.0",
    initialAutoCheck: false,
  });
  updater.start();
  const checkPromise = updater.check(true);
  versionGate.resolve({ version: "0.2.0", versionCode: 2 });
  const checkState = await checkPromise;
  expect(checkState.status).toBe("not-available");
  expect(updater.getSnapshot().currentVersion).toBe("0.2.0");
  updater.dispose();

  // 2. Cancelling while canRequestPackageInstalls() is pending deletes the downloaded APK and never calls installApk().
  const cancelAdapter = createAdapter({
    getInstalledVersion: async () => ({ version: "0.1.0", versionCode: 1 }),
    fetchReleases: async () => [
      {
        tag_name: "mobile-v0.2.0",
        html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
        assets: [
          {
            name: "Eta-mobile-0.2.0-android.apk",
            browser_download_url: "https://example.com/020.apk",
          },
        ],
      },
    ],
    canRequestPackageInstalls: () => permGate.promise,
    startDownloadApk: () => ({
      promise: Promise.resolve({ fileUri: "file:///cache/perm-cancel.apk" }),
      cancel: () => {
        throw new Error("native cancel boom");
      },
    }),
  });

  const updater2 = createMobileUpdater({ adapter: cancelAdapter, initialVersion: "0.1.0" });
  await updater2.check(true);
  const dlPromise = updater2.downloadAndInstall();
  await Promise.resolve();
  await Promise.resolve();

  updater2.cancelDownload();
  expect(updater2.getSnapshot().state.status).toBe("available");
  permGate.resolve(true);
  await dlPromise;
  expect(cancelAdapter.deleteFile).toHaveBeenCalledWith("file:///cache/perm-cancel.apk");
  expect(cancelAdapter.installApk).not.toHaveBeenCalled();

  // 3. dispose() must not throw even if activeDownload.handle.cancel() throws, and must clear listeners.
  const neverDownload = Promise.withResolvers<{ fileUri: string }>();
  const listener = vi.fn();
  const updater3 = createMobileUpdater({
    adapter: createAdapter({
      fetchReleases: async () => [
        {
          tag_name: "mobile-v0.2.0",
          html_url: "https://github.com/Lingwcy/eta/releases/tag/mobile-v0.2.0",
          assets: [
            {
              name: "Eta-mobile-0.2.0-android.apk",
              browser_download_url: "https://example.com/020.apk",
            },
          ],
        },
      ],
      startDownloadApk: () => ({
        promise: neverDownload.promise,
        cancel: () => {
          throw new Error("native cancel boom");
        },
      }),
    }),
    initialVersion: "0.1.0",
  });
  updater3.subscribe(listener);
  await updater3.check(true);
  void updater3.downloadAndInstall();
  await Promise.resolve();
  expect(() => updater3.dispose()).not.toThrow();
  neverDownload.resolve({ fileUri: "file:///cache/disposed.apk" });
});
