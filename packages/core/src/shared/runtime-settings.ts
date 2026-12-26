import { Schema } from "effect";
import { builtinToolNames } from "../tools.ts";
import { SubagentSettingsSchema } from "./subagent-schema.ts";
import { SandboxModeSchema } from "./sandbox.ts";
import { WebSearchSettingsSchema } from "./web-search.ts";

export const TitleModelSchema = Schema.NullOr(
  Schema.Struct({ provider: Schema.NonEmptyString, modelId: Schema.NonEmptyString }),
);

const ThinkingLevelSchema = Schema.Literals([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/** Who decides sandbox escalations; an unset model reviews with the requesting agent's own model. */
export const ApprovalReviewerSchema = Schema.Struct({
  mode: Schema.Literals(["user", "auto"]),
  model: Schema.optionalKey(TitleModelSchema),
  thinkingLevel: Schema.optionalKey(ThinkingLevelSchema),
});
export type ApprovalReviewer = typeof ApprovalReviewerSchema.Type;

/** Applies when `approvalReviewer` is unset; explicit choices are never rewritten when this changes. */
export const defaultApprovalReviewerMode: ApprovalReviewer["mode"] = "auto";

export const AgentModeSchema = Schema.Literals(["standard", "codemode"]);
export type AgentMode = typeof AgentModeSchema.Type;
export const defaultAgentMode: AgentMode = "codemode";

export const RuntimeSettingsSchema = Schema.Struct({
  agentMode: Schema.optionalKey(AgentModeSchema),
  defaultSandboxMode: Schema.optionalKey(SandboxModeSchema),
  subagents: Schema.optionalKey(SubagentSettingsSchema),
  defaultProvider: Schema.optionalKey(Schema.NonEmptyString),
  defaultModel: Schema.optionalKey(Schema.NonEmptyString),
  titleModel: Schema.optionalKey(TitleModelSchema),
  /** `null` or absent uses the product default reviewer. */
  approvalReviewer: Schema.optionalKey(Schema.NullOr(ApprovalReviewerSchema)),
  defaultThinkingLevel: ThinkingLevelSchema,
  disabledTools: Schema.optionalKey(Schema.Array(Schema.Literals(builtinToolNames))),
  webSearch: Schema.optionalKey(WebSearchSettingsSchema),
  skillsEnabled: Schema.optionalKey(Schema.Boolean),
  skillDirectories: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  disabledSkills: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  blockImages: Schema.optionalKey(Schema.Boolean),
  computerUse: Schema.optionalKey(Schema.Boolean),
});

export type RuntimeSettings = typeof RuntimeSettingsSchema.Type;

/** Project host settings onto the runtime contract, excluding application-specific preferences. */
export const runtimeSettings = Schema.decodeUnknownSync(RuntimeSettingsSchema);
