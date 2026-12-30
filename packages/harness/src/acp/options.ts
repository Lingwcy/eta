import type { HarnessModelSpec, HarnessThinkingLevel } from "../types.ts";
import { objects, record, string, type Fields } from "./peer.ts";
import { DEFAULT_MODEL_ID } from "./spec.ts";

const LEVELS: readonly HarnessThinkingLevel[] = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
const EFFORT_IDS = ["thought_level", "effort", "reasoning_effort", "thinking", "variant"];

export function thinkingLevels(values: readonly unknown[]): HarnessThinkingLevel[] {
  return LEVELS.filter((level) => values.includes(level));
}

export function modelSpec(
  id: string,
  name: string,
  levels: readonly HarnessThinkingLevel[] = [],
  contextWindow = 200_000,
): HarnessModelSpec {
  return {
    id,
    name,
    contextWindow,
    maxTokens: 65_536,
    input: ["text", "image"],
    reasoning: levels.length > 0,
    thinkingLevels: levels,
  };
}

export const defaultModel = (name: string) => modelSpec(DEFAULT_MODEL_ID, `${name} default`);

type OptionKind = "model" | "thought_level" | "mode";

/** A session's settings, whether the agent offers them as config options or as the older states. */
export class SessionOptions {
  private config: Fields[] = [];
  private models: Fields | undefined;
  private modes: Fields | undefined;

  constructor(session: Fields) {
    this.config = objects(session.configOptions);
    this.models = record(session.models);
    this.modes = record(session.modes);
  }

  /** Follows the agent when it reports a change of its own. */
  observe(update: Fields): void {
    if (update.sessionUpdate === "config_option_update") this.replace(update.configOptions);
    if (update.sessionUpdate === "current_mode_update" && this.modes)
      this.modes = { ...this.modes, currentModeId: update.currentModeId };
  }

  replace(configOptions: unknown): void {
    if (Array.isArray(configOptions)) this.config = objects(configOptions);
  }

  option(kind: OptionKind): Fields | undefined {
    const ids = kind === "thought_level" ? EFFORT_IDS : [kind];
    return (
      this.config.find((item) => item.id === kind) ??
      this.config.find((item) => item.category === kind) ??
      this.config.find((item) => ids.includes(String(item.id)))
    );
  }

  /** The values on offer; empty when the agent did not say. */
  choices(kind: OptionKind): { value: string; name: string }[] {
    const option = this.option(kind);
    const listed = option
      ? objects(option.options).flatMap((item) =>
          Array.isArray(item.options) ? objects(item.options) : [item],
        )
      : kind === "model"
        ? objects(this.models?.availableModels)
        : kind === "mode"
          ? objects(this.modes?.availableModes)
          : [];
    return listed.flatMap((item) => {
      const value = string(item.value) ?? string(item.modelId) ?? string(item.id);
      return value ? [{ value, name: string(item.name) ?? value }] : [];
    });
  }

  current(kind: OptionKind): unknown {
    const option = this.option(kind);
    if (option) return option.currentValue;
    if (kind === "model") return this.models?.currentModelId;
    if (kind === "mode") return this.modes?.currentModeId;
    return undefined;
  }

  /** The request that selects a value, or undefined when the agent has no such setting. */
  selection(kind: OptionKind, value: string): { method: string; params: Fields } | undefined {
    const option = this.option(kind);
    if (option)
      return { method: "session/set_config_option", params: { configId: option.id, value } };
    if (kind === "model" && this.models)
      return { method: "session/set_model", params: { modelId: value } };
    if (kind === "mode" && this.modes)
      return { method: "session/set_mode", params: { modeId: value } };
    return undefined;
  }

  /** Pinned options that the agent offers and that currently hold another value. */
  drifted(settings: Readonly<Record<string, string>>): { configId: string; value: string }[] {
    return Object.entries(settings).flatMap(([configId, value]) =>
      this.config.some((item) => item.id === configId && item.currentValue !== value)
        ? [{ configId, value }]
        : [],
    );
  }

  selected(kind: OptionKind, value: string): void {
    if (kind === "model" && this.models) this.models = { ...this.models, currentModelId: value };
    if (kind === "mode" && this.modes) this.modes = { ...this.modes, currentModeId: value };
  }

  catalog(): HarnessModelSpec[] {
    const levels = thinkingLevels(this.choices("thought_level").map((item) => item.value));
    const seen = new Set<string>();
    return this.choices("model").flatMap(({ value, name }) => {
      if (seen.has(value)) return [];
      seen.add(value);
      return [modelSpec(value, name, levels)];
    });
  }
}
