/**
 * Usage history for Command Code: the format of its per-session
 * `~/.commandcode/projects/**.jsonl` transcripts and where each instance's
 * `COMMAND_CODE_HOME` keeps them.
 *
 * @module provider-acp-registry/server/usage
 */

import type { UsageTokenTotals } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Path from "effect/Path";

import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import {
  tokenCount,
  type ProviderUsageReader,
  type SelectedFields,
  type TranscriptUsageFormat,
  type UsageRecord,
} from "@t3tools/provider-core/server/usage";

import type { AcpRegistrySettings } from "../settings.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";

interface CommandCodeUsageTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: number | null;
}

function readCommandCodeUsageTotals(value: unknown): CommandCodeUsageTotals | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const costUsd = record["costUsd"];
  return {
    inputTokens: tokenCount(record["inputTokens"]),
    outputTokens: tokenCount(record["outputTokens"]),
    cacheReadTokens: tokenCount(record["cacheReadTokens"]),
    cacheWriteTokens: tokenCount(record["cacheWriteTokens"]),
    costUsd:
      typeof costUsd === "number" && Number.isFinite(costUsd) && costUsd > 0 ? costUsd : null,
  };
}

function commandCodeTotalsToUsage(totals: CommandCodeUsageTotals): UsageTokenTotals {
  // Command Code reports `inputTokens` inclusive of the cached portion,
  // matching Codex.
  const cachedInputTokens = totals.cacheReadTokens;
  return {
    uncachedInputTokens: Math.max(
      0,
      totals.inputTokens - cachedInputTokens - totals.cacheWriteTokens,
    ),
    cachedInputTokens,
    cacheCreationTokens: totals.cacheWriteTokens,
    outputTokens: totals.outputTokens,
    reasoningTokens: 0,
  };
}

interface CommandCodeUsageState {
  sessionId: string;
}

/**
 * Builds one record from a parsed transcript line. Usage lives on assistant
 * message lines that carry a top-level `usage` object and `model`; session
 * headers set the session id every following message belongs to, and
 * `meta.messageId` is unique per message, so it drives the dedupe key.
 * Returns every record for the line (0 or more). Callers stream line-by-line
 * and flatten.
 */
export function parseCommandCodeRecord(
  parsed: unknown,
  state: CommandCodeUsageState,
): readonly UsageRecord[] {
  if (typeof parsed !== "object" || parsed === null) return [];
  const record = parsed as Record<string, unknown>;

  if (record["type"] === "session") {
    if (typeof record["id"] === "string" && record["id"]) state.sessionId = record["id"];
    return [];
  }
  if (record["type"] !== "message") return [];
  const usage = readCommandCodeUsageTotals(record["usage"]);
  if (usage === null || usage.outputTokens === 0) return [];
  const timestampMs =
    typeof record["timestamp"] === "string" && !Number.isNaN(Date.parse(record["timestamp"]))
      ? Date.parse(record["timestamp"])
      : null;
  if (timestampMs === null) return [];

  const lineId = typeof record["id"] === "string" ? record["id"] : "";
  const messageId = readMessageId(record["message"]);
  return [
    {
      provider: "commandCode",
      timestampMs,
      model: typeof record["model"] === "string" ? record["model"] : "",
      // Session headers come before their messages, but a decoded-from-cache
      // tail has no header behind it; the unique line id degrades gracefully.
      sessionId: state.sessionId || lineId,
      totals: commandCodeTotalsToUsage(usage),
      reportedCostUsd: usage.costUsd,
      speed: "standard",
      dedupeKey: messageId === null ? null : `commandCode:${messageId}`,
    },
  ];
}

function readMessageId(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const meta = (value as Record<string, unknown>)["meta"];
  if (typeof meta !== "object" || meta === null) return null;
  const messageId = (meta as Record<string, unknown>)["messageId"];
  return typeof messageId === "string" && messageId ? messageId : null;
}

export function parseCommandCodeLine(
  line: string,
  state: CommandCodeUsageState,
): readonly UsageRecord[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  return parseCommandCodeRecord(parsed, state);
}

const CommandCodeUsageStateSchema = Schema.Struct({
  sessionId: Schema.optional(Schema.String),
}) as Schema.Codec<CommandCodeUsageState, unknown>;

// Transcript lines are mostly message content; only the line type, token and
// dedupe identity fields matter.
const COMMAND_CODE_SELECT_FIELDS: SelectedFields = {
  type: true,
  id: true,
  timestamp: true,
  usage: true,
  model: true,
  message: { meta: { messageId: true } },
};

export const commandCodeUsageFormat: TranscriptUsageFormat<CommandCodeUsageState> = {
  selectFields: COMMAND_CODE_SELECT_FIELDS,
  usageMarkers: ['"type":"message"', '"type":"session"'],
  parseLine: (line, state) => parseCommandCodeLine(line, state),
  parseProjected: (projected, state) => parseCommandCodeRecord(projected, state),
  state: {
    initial: () => ({ sessionId: "" }),
    schema: CommandCodeUsageStateSchema,
  },
};

// ponytail: heuristic that a local command-code instance owns these
// transcripts; a configurable transcript root would replace it when needed.
export function isCommandCodeLocalInstance(config: AcpRegistrySettings | undefined): boolean {
  if (config === undefined || config.source !== "local") return false;
  const executable = config.commandPath.trim().split("/").at(-1) ?? "";
  return executable === "command-code" || executable === "command-code.js";
}

export const commandCodeUsageReader: ProviderUsageReader<AcpRegistrySettings, Path.Path> = {
  kind: "transcripts",
  provider: "commandCode",
  format: commandCodeUsageFormat as TranscriptUsageFormat<unknown>,
  directories: Effect.fn("commandCodeUsageReader.directories")(function* (instance) {
    if (!isCommandCodeLocalInstance(instance.config)) return [];
    const path = yield* Path.Path;
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const home = expandHomePath(
      instance.environment.COMMAND_CODE_HOME?.trim() || path.join(homeDirectory, ".commandcode"),
      homeDirectory,
    );
    return [{ dir: path.resolve(home, "projects") }];
  }),
};
