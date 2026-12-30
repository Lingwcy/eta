import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { win32 } from "node:path";

/** Host helpers the ported observer expects. Decoders keep unknown keys out of the typed result. */

export type ChildState = "working" | "idle" | "completed" | "failed" | "stopped";
export type ToolKind = "read" | "edit" | "search" | "execute" | "other";

export const CHILD_UPDATE_METHOD = "antigravity/session/child_update";
export const RACY_WRITE_MARGIN_MS = 2_000;
export const NOT_A_REGULAR_FILE_MESSAGE = "Not a regular file";
const MAX_MESSAGE_BYTES = 1024 * 1024;

export interface ChildSessionObserver {
  observeUpdate(update: unknown): void;
  start?(): void;
  pause?(): void;
  resume?(): void;
  dispose(): void;
}

export type ChildSessionObserverFactory = (input: {
  launch: { args: readonly string[]; env: Readonly<Record<string, string>> };
  providerSessionId: string;
  emit: (method: string, params: unknown) => void;
  now: () => number;
  deferred?: boolean;
  isParentTurnOpen?: () => boolean;
}) => ChildSessionObserver | null;

export class DecodeError extends Error {}
export class FileTooLargeError extends Error {}

type Decoder<T> = (value: unknown) => T;
type Shape = Record<string, Decoder<unknown>>;
type OptionalKeys<S extends Shape> = {
  [K in keyof S]: undefined extends ReturnType<S[K]> ? K : never;
}[keyof S];
type Decoded<S extends Shape> = { [K in Exclude<keyof S, OptionalKeys<S>>]: ReturnType<S[K]> } & {
  [K in OptionalKeys<S>]?: ReturnType<S[K]>;
};

function fail(): never {
  throw new DecodeError("Unexpected shape");
}

export const text: Decoder<string> = (value) => (typeof value === "string" ? value : fail());
export const flag: Decoder<boolean> = (value) => (typeof value === "boolean" ? value : fail());
export const count: Decoder<number> = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fail();
export const anything: Decoder<unknown> = (value) => value;

export function optional<T>(decode: Decoder<T>): Decoder<T | undefined> {
  return (value) => (value === undefined ? undefined : decode(value));
}

export function list<T>(decode: Decoder<T>): Decoder<T[]> {
  return (value) => (Array.isArray(value) ? value.map((item) => decode(item)) : fail());
}

export function dict<T>(decode: Decoder<T>): Decoder<Record<string, T>> {
  return (value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return fail();
    // Member names are external IDs; define them as own keys without invoking setters.
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item)]));
  };
}

export function shape<S extends Shape>(fields: S): Decoder<Decoded<S>> {
  return (value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return fail();
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, decode] of Object.entries(fields)) {
      const decoded = decode(Object.hasOwn(source, key) ? source[key] : undefined);
      if (decoded !== undefined) out[key] = decoded;
    }
    return out as Decoded<S>;
  };
}

export function attempt<T>(decode: Decoder<T>, value: unknown): T | undefined {
  try {
    return decode(value);
  } catch (error) {
    if (error instanceof DecodeError) return undefined;
    throw error;
  }
}

export function isFileMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/** Windows reports a deleted watched directory as a rename of itself, in a tight loop. */
export function watchedDirectoryDeletionCheck(directoryPath: string) {
  if (process.platform !== "win32") return () => false;
  const watchedPath = win32.toNamespacedPath(directoryPath);
  return (eventType: string, fileName: string | null) =>
    eventType === "rename" && fileName === watchedPath;
}

/** Reads one inbox message; an overflow probe bounds a file that grows after its stat. */
export async function readBoundedUserFile(path: string): Promise<Buffer | null> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (isFileMissing(error)) return null;
    throw error;
  }
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new Error(NOT_A_REGULAR_FILE_MESSAGE);
    if (stats.size > MAX_MESSAGE_BYTES) throw new FileTooLargeError("Message is too large");
    const buffer = Buffer.allocUnsafe(stats.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    if (offset > stats.size) throw new FileTooLargeError("Message changed while it was read");
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
