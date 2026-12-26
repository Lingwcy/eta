import { Schema } from "effect";
import { SshBindingSchema } from "@eta/core/shared/ssh";
import type { MessageReference } from "./i18n/messages.ts";

const Id = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));

export const TerminalColsSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 2, maximum: 500 }),
);

export const TerminalRowsSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 300 }),
);

export const TerminalTargetSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("workspace"),
    threadId: Schema.optional(Id),
    workspaceId: Schema.optional(Id),
  }),
  Schema.Struct({
    kind: Schema.Literal("ssh"),
    threadId: Schema.optional(Id),
    binding: Schema.optional(SshBindingSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("local-home"),
  }),
]);

export type TerminalTarget = typeof TerminalTargetSchema.Type;

export const TerminalCommandSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("create"),
    terminalId: Id,
    tabId: Id,
    cols: TerminalColsSchema,
    rows: TerminalRowsSchema,
    target: TerminalTargetSchema,
  }),
  Schema.Struct({
    type: Schema.Literal("kill"),
    terminalId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("kill-tab"),
    tabId: Id,
  }),
]);

export type TerminalCommand = typeof TerminalCommandSchema.Type;

export interface TerminalSessionInfo {
  readonly terminalId: string;
  readonly tabId: string;
  readonly targetKind: "local" | "ssh";
  readonly shell: string;
  readonly cwd?: string;
  readonly sshTarget?: string;
  readonly remoteCwd?: string;
  readonly pid?: number;
  readonly status: "running" | "exited";
  /** True when the requested workspace directory was missing on disk and fell back to $HOME. */
  readonly fallbackHome?: boolean;
}

export type TerminalEvent =
  | {
      readonly type: "data";
      readonly terminalId: string;
      readonly data: string;
    }
  | {
      readonly type: "exit";
      readonly terminalId: string;
      readonly exitCode: number | null;
      readonly signal?: number | string;
    }
  | {
      readonly type: "error";
      readonly terminalId: string;
      readonly message: string;
      readonly localization?: MessageReference;
    };
