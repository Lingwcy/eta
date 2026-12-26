export const builtinToolNames = [
  "read",
  "write",
  "edit",
  "bash",
  "web_search",
  "web_fetch",
] as const;
export type BuiltinToolName = (typeof builtinToolNames)[number];
