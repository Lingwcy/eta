// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { i18n } from "@/i18n";
import { ChatMessage } from "./chat-message";
import { ImageLightbox } from "./image-lightbox";
import {
  buildImageDownloadName,
  dataUrlToBlob,
  downloadLightboxImage,
  extensionForImageMime,
  formatZoomPercent,
  stepLightboxIndex,
  stepLightboxZoom,
} from "./image-lightbox-state";
import { ComposerAttachments } from "../input/composer-attachments";
import { ImageAttachments } from "../input/image-attachments";
import { ToolDetails } from "../task-list/tool-details";

let root: Root | undefined;
let container: HTMLElement;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  await i18n.changeLanguage("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  await i18n.changeLanguage("zh-CN");
  delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("lightbox state helpers wrap gallery indices, step zoom cleanly, decode data URLs, and sanitize filenames", () => {
  expect(stepLightboxIndex(0, 3, -1)).toBe(2);
  expect(stepLightboxIndex(2, 3, 1)).toBe(0);
  expect(stepLightboxIndex(0, 0, 1)).toBe(0);

  expect(stepLightboxZoom(1, 1)).toBe(1.5);
  expect(stepLightboxZoom(1.5, 1)).toBe(2);
  expect(stepLightboxZoom(4, 1)).toBe(4);
  expect(stepLightboxZoom(2, -1)).toBe(1.5);
  expect(stepLightboxZoom(1, -1)).toBe(1);
  expect(formatZoomPercent(1.5)).toBe("150%");

  expect(extensionForImageMime("image/jpeg; charset=utf-8")).toBe("jpg");
  expect(extensionForImageMime("image/webp")).toBe("webp");
  expect(extensionForImageMime("image/svg+xml")).toBe("svg");
  expect(extensionForImageMime(undefined)).toBe("png");

  expect(buildImageDownloadName("dir/my screen:shot?.png", "image/png", 0)).toBe(
    "my-screen-shot-.png",
  );
  expect(buildImageDownloadName("Attached image 2", "image/webp", 1)).toBe("Attached-image-2.webp");
  expect(buildImageDownloadName("   ", "image/jpeg", 2)).toBe("image-3.jpg");
  expect(buildImageDownloadName("..", "image/png", 0)).toBe("image-1.png");
  expect(buildImageDownloadName(".png", "image/png", 0)).toBe("image-1.png");
  expect(buildImageDownloadName("CON", "image/png", 0)).toBe("image-CON.png");
  expect(buildImageDownloadName("nul.png", "image/png", 0)).toBe("image-nul.png");

  const blob = dataUrlToBlob("data:image/png;base64,AA==");
  expect(blob).not.toBeNull();
  expect(blob?.type).toBe("image/png");
  expect(blob?.size).toBe(1);
  const parameterized = dataUrlToBlob("data:image/svg+xml;charset=utf-8;base64,PHN2Zz4=");
  expect(parameterized).not.toBeNull();
  expect(parameterized?.type).toBe("image/svg+xml");
  expect(dataUrlToBlob("https://example.com/a.png")).toBeNull();

  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  expect(downloadLightboxImage({ src: "javascript:alert(1)", alt: "bad" }, 0)).toBe(false);
  expect(downloadLightboxImage({ src: "file:///etc/passwd", alt: "bad" }, 0)).toBe(false);
  expect(clickSpy).not.toHaveBeenCalled();
});

test("ChatMessage opens ImageLightbox with gallery navigation, zoom shortcuts, copy, download, and video exclusion", async () => {
  const clipboardWrite = vi.fn(async () => {});
  class FakeClipboardItem {
    constructor(readonly items: Record<string, Blob>) {}
  }
  vi.stubGlobal("ClipboardItem", FakeClipboardItem);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { write: clipboardWrite },
  });

  const createObjectURL = vi.fn(() => "blob:test-image");
  const revokeObjectURL = vi.fn();
  vi.spyOn(URL, "createObjectURL").mockImplementation(createObjectURL);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeObjectURL);
  const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

  await act(async () =>
    root!.render(
      createElement(ChatMessage, {
        message: {
          role: "user",
          content: [
            { type: "text", text: "Compare these screenshots" },
            { type: "image", data: "AA==", mimeType: "image/png" },
            { type: "image", data: "AAAA", mimeType: "video/mp4" },
            { type: "image", data: "AQ==", mimeType: "image/png" },
          ],
          timestamp: 1,
        },
        tools: [],
        streaming: false,
      }),
    ),
  );

  // Clicking the second non-video image opens gallery index 2 / 2 (skipping video/mp4).
  const secondTrigger = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Preview Attached image 3"]',
  )!;
  expect(secondTrigger).not.toBeNull();
  await act(async () => secondTrigger.click());

  const dialog = () => document.querySelector<HTMLElement>("[data-image-lightbox]");
  expect(dialog()).not.toBeNull();
  expect(dialog()!.querySelector("[data-image-lightbox-count]")?.textContent).toBe("2 / 2");
  expect(dialog()!.querySelector("img")?.src).toBe("data:image/png;base64,AQ==");
  expect(dialog()!.querySelector("[data-image-lightbox-zoom]")?.textContent).toBe("100%");

  // Keyboard zoom (+ / 0) and double-click zoom work cleanly.
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
  });
  expect(dialog()!.querySelector("[data-image-lightbox-zoom]")?.textContent).toBe("150%");
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "0", bubbles: true }));
  });
  expect(dialog()!.querySelector("[data-image-lightbox-zoom]")?.textContent).toBe("100%");

  // ArrowLeft navigates to 1 / 2 and resets zoom.
  await act(async () => {
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]')!.click();
  });
  expect(dialog()!.querySelector("[data-image-lightbox-zoom]")?.textContent).toBe("150%");
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  });
  expect(dialog()!.querySelector("[data-image-lightbox-count]")?.textContent).toBe("1 / 2");
  expect(dialog()!.querySelector("img")?.src).toBe("data:image/png;base64,AA==");
  expect(dialog()!.querySelector("[data-image-lightbox-zoom]")?.textContent).toBe("100%");

  // Copy image writes a PNG ClipboardItem and flips button state to copied.
  await act(async () => {
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Copy image"]')!.click();
    await Promise.resolve();
  });
  expect(clipboardWrite).toHaveBeenCalledOnce();
  expect(dialog()!.querySelector('button[aria-label="Copied image"]')).not.toBeNull();

  // Save image triggers download and revokes its temporary blob URL.
  await act(async () => {
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Save image"]')!.click();
  });
  expect(createObjectURL).toHaveBeenCalledOnce();
  expect(anchorClick).toHaveBeenCalledOnce();
  expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:test-image");

  // Close dismisses the dialog.
  await act(async () => {
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Close image preview"]')!.click();
  });
  expect(dialog()).toBeNull();
});

test("ComposerAttachments and ToolDetails open ImageLightbox without interfering with remove actions", async () => {
  const onRemove = vi.fn();
  await act(async () =>
    root!.render(
      createElement(ComposerAttachments, {
        disabled: false,
        onRemove,
        items: [
          {
            id: "img-1",
            kind: "image",
            status: "ready",
            label: "mockup.png",
            image: { type: "image", data: "AA==", mimeType: "image/png" },
          },
          {
            id: "img-2",
            kind: "image",
            status: "ready",
            label: "detail.png",
            image: { type: "image", data: "AQ==", mimeType: "image/png" },
          },
        ],
      }),
    ),
  );

  // Clicking the thumbnail opens the lightbox at that image without triggering remove.
  await act(async () => {
    container.querySelector<HTMLButtonElement>('button[aria-label="Preview detail.png"]')!.click();
  });
  expect(onRemove).not.toHaveBeenCalled();
  const composerDialog = document.querySelector<HTMLElement>("[data-image-lightbox]")!;
  expect(composerDialog).not.toBeNull();
  expect(composerDialog.textContent).toContain("detail.png");
  expect(composerDialog.querySelector("[data-image-lightbox-count]")?.textContent).toBe("2 / 2");
  await act(async () => {
    composerDialog
      .querySelector<HTMLButtonElement>('button[aria-label="Close image preview"]')!
      .click();
  });
  expect(document.querySelector("[data-image-lightbox]")).toBeNull();

  // Remove button still works independently.
  await act(async () => {
    container.querySelector<HTMLButtonElement>('button[aria-label="Remove mockup.png"]')!.click();
  });
  expect(onRemove).toHaveBeenCalledExactlyOnceWith("img-1");

  // ToolDetails non-screenshot result image also opens the lightbox with its file heading.
  await act(async () =>
    root!.render(
      createElement(ToolDetails, {
        tool: {
          toolCallId: "t1",
          toolName: "read",
          args: { path: "assets/logo.png" },
          status: "settled",
          result: {
            content: [{ type: "image", data: "Ag==", mimeType: "image/png" }],
          },
        },
      }),
    ),
  );
  await act(async () => {
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Preview read image result"]')!
      .click();
  });
  const toolDialog = document.querySelector<HTMLElement>("[data-image-lightbox]")!;
  expect(toolDialog).not.toBeNull();
  expect(toolDialog.textContent).toContain("assets/logo.png");
  expect(toolDialog.querySelector("img")?.src).toBe("data:image/png;base64,Ag==");
  await act(async () => {
    toolDialog
      .querySelector<HTMLButtonElement>('button[aria-label="Close image preview"]')!
      .click();
  });
  expect(document.querySelector("[data-image-lightbox]")).toBeNull();

  // ImageAttachments thumbnails also open ImageLightbox cleanly.
  await act(async () =>
    root!.render(
      createElement(ImageAttachments, {
        disabled: false,
        onRemove,
        items: [
          {
            id: "legacy-1",
            name: "capture.png",
            image: { type: "image", data: "Aw==", mimeType: "image/png" },
          },
        ],
      }),
    ),
  );
  await act(async () => {
    container.querySelector<HTMLButtonElement>('button[aria-label="Preview capture.png"]')!.click();
  });
  const legacyDialog = document.querySelector<HTMLElement>("[data-image-lightbox]")!;
  expect(legacyDialog).not.toBeNull();
  expect(legacyDialog.textContent).toContain("capture.png");
  expect(legacyDialog.querySelector("img")?.src).toBe("data:image/png;base64,Aw==");
});

test("ImageLightbox attaches Ctrl/Meta+wheel zoom immediately when the portal stage mounts", async () => {
  const images = [{ src: "data:image/png;base64,AA==", alt: "diagram.png" }];
  const onIndexChange = vi.fn();

  await act(async () =>
    root!.render(createElement(ImageLightbox, { images, index: null, onIndexChange })),
  );
  await act(async () =>
    root!.render(createElement(ImageLightbox, { images, index: 0, onIndexChange })),
  );

  const stage = document.querySelector<HTMLElement>("[data-image-lightbox-stage]");
  expect(stage).not.toBeNull();
  expect(document.querySelector("[data-image-lightbox-zoom]")?.textContent).toBe("100%");

  const plainWheel = new WheelEvent("wheel", { deltaY: -100, cancelable: true, bubbles: true });
  await act(async () => {
    stage!.dispatchEvent(plainWheel);
  });
  expect(plainWheel.defaultPrevented).toBe(false);
  expect(document.querySelector("[data-image-lightbox-zoom]")?.textContent).toBe("100%");

  const zoomInWheel = new WheelEvent("wheel", {
    deltaY: -100,
    ctrlKey: true,
    cancelable: true,
    bubbles: true,
  });
  await act(async () => {
    stage!.dispatchEvent(zoomInWheel);
  });
  expect(zoomInWheel.defaultPrevented).toBe(true);
  expect(document.querySelector("[data-image-lightbox-zoom]")?.textContent).toBe("150%");

  const zoomOutWheel = new WheelEvent("wheel", {
    deltaY: 100,
    metaKey: true,
    cancelable: true,
    bubbles: true,
  });
  await act(async () => {
    stage!.dispatchEvent(zoomOutWheel);
  });
  expect(zoomOutWheel.defaultPrevented).toBe(true);
  expect(document.querySelector("[data-image-lightbox-zoom]")?.textContent).toBe("100%");
});
