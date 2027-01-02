import {
  COLAB_GPU_VARIANTS,
  COLAB_TPU_VARIANTS,
  type ComputeAccelerator,
  type ComputeHardwareInfo,
  type ComputeSession,
  type ComputeSessionStatus,
  type ComputeUsage,
} from "../types.ts";

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]/g;

export function stripColabNoise(output: string): string {
  const withoutAnsi = output.replace(ANSI_PATTERN, "");
  return withoutAnsi
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("[colab]")) return true;
      return !/new version|Run 'colab update'|silence this check|enable_update_check/i.test(
        trimmed,
      );
    })
    .join("\n")
    .trim();
}

export function parseColabVersion(stdout: string): string | undefined {
  const clean = stripColabNoise(stdout);
  const match = clean.match(/(?:version\s*[:=]?\s*|v)(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/i);
  return match?.[1];
}

function parseFiniteNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const normalized = raw.replaceAll(",", "").trim();
  if (!normalized) return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function parseNumericValue(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string") return parseFiniteNumber(raw);
  return null;
}

export function parseColabUsage(
  stdout: string,
  checkedAt = Date.now(),
  baselineBalance: number | null = null,
): ComputeUsage {
  const clean = stripColabNoise(stdout);
  let balance: number | null = null;
  let burnRatePerHour: number | null = null;

  if (clean.startsWith("{")) {
    try {
      const parsed = JSON.parse(clean) as Record<string, unknown>;
      const rawBalance =
        parsed.balance ?? parsed.computeUnitsBalance ?? parsed.remaining ?? parsed.compute_units;
      const rawRate =
        parsed.burnRate ??
        parsed.burn_rate ??
        parsed.consumptionRateHourly ??
        parsed.usage_rate ??
        parsed.rate;
      balance = parseNumericValue(rawBalance);
      burnRatePerHour = parseNumericValue(rawRate);
    } catch {
      // Fall through to text parsing.
    }
  }

  if (balance === null) {
    const balanceMatch = clean.match(
      /(?:balance|remaining(?:\s+compute\s+units)?|compute\s+units(?:\s+remaining)?|cu\s+balance)\s*[:=]\s*([-+]?\d+(?:,\d{3})*(?:\.\d+)?)/i,
    );
    balance = parseFiniteNumber(balanceMatch?.[1]);
  }

  if (burnRatePerHour === null) {
    const rateMatch = clean.match(
      /(?:burn\s*rate|usage\s*rate|consumption\s*rate|rate)\s*[:=]\s*([-+]?\d+(?:,\d{3})*(?:\.\d+)?)/i,
    );
    burnRatePerHour = parseFiniteNumber(rateMatch?.[1]);
    if (burnRatePerHour === null) {
      const inlineRate = clean.match(
        /([-+]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:cu|compute\s*units?)\s*\/\s*(?:h|hr|hour)/i,
      );
      burnRatePerHour = parseFiniteNumber(inlineRate?.[1]);
    }
  }

  const estimatedHoursRemaining =
    balance !== null && burnRatePerHour !== null && burnRatePerHour > 0
      ? Number((balance / burnRatePerHour).toFixed(2))
      : null;

  const effectiveBaseline = baselineBalance ?? balance;
  const spentSinceBaseline =
    effectiveBaseline !== null && balance !== null
      ? Number(Math.max(0, effectiveBaseline - balance).toFixed(3))
      : null;

  return {
    balance,
    burnRatePerHour,
    estimatedHoursRemaining,
    baselineBalance: effectiveBaseline,
    spentSinceBaseline,
    currencyLabel: "CU",
    rawText: clean || undefined,
    checkedAt,
  };
}

function parseAccelerator(text: string): ComputeAccelerator {
  const upper = text.toUpperCase();
  const highMem = /HIGH[-_\s]*(?:MEM|RAM)/i.test(text);

  for (const gpu of COLAB_GPU_VARIANTS) {
    if (new RegExp(`\\b${gpu}\\b`).test(upper)) {
      return { kind: "gpu", variant: gpu, ...(highMem ? { highMem } : {}) };
    }
  }
  for (const tpu of COLAB_TPU_VARIANTS) {
    if (new RegExp(`\\b${tpu}\\b`).test(upper)) {
      return { kind: "tpu", variant: tpu, ...(highMem ? { highMem } : {}) };
    }
  }
  if (/\bGPU\b/.test(upper)) {
    return { kind: "gpu", ...(highMem ? { highMem } : {}) };
  }
  if (/\bTPU\b/.test(upper)) {
    return { kind: "tpu", ...(highMem ? { highMem } : {}) };
  }
  return { kind: "cpu", ...(highMem ? { highMem } : {}) };
}

function parseStatus(text: string): ComputeSessionStatus {
  const lower = text.toLowerCase();
  if (/\b(running|active|ready|connected|idle|busy|alive)\b/.test(lower)) return "running";
  if (/\b(starting|provisioning|pending|creating|allocating)\b/.test(lower)) return "starting";
  if (/\b(stopping|terminating|releasing)\b/.test(lower)) return "stopping";
  if (/\b(stopped|terminated|disconnected|exited|inactive)\b/.test(lower)) return "stopped";
  return "unknown";
}

function isEmptySessionsMessage(clean: string): boolean {
  return (
    !clean ||
    /^\[\s*\]$/.test(clean) ||
    (!clean.startsWith("[") &&
      !clean.startsWith("{") &&
      (/no\s+(?:active\s+|running\s+)?sessions?/i.test(clean) ||
        /no\s+runtimes?\s+found/i.test(clean)))
  );
}

function isBorderLine(line: string): boolean {
  return /^[\s┌┐└┘├┤┬┴┼─━═│┃+\-|]+$/.test(line);
}

function splitTableRow(line: string): string[] | null {
  const hasBoxPipe = /[│┃]/.test(line);
  const hasAsciiPipe = line.includes("|");
  if (!hasBoxPipe && !hasAsciiPipe) return null;
  const separator = hasBoxPipe ? /[│┃]/ : /\|/;
  const cells = line
    .split(separator)
    .map((cell) => cell.trim())
    .filter((cell, index, arr) => !(cell === "" && (index === 0 || index === arr.length - 1)));
  return cells.length >= 2 ? cells : null;
}

function fromJsonSession(entry: Record<string, unknown>, accountId: string): ComputeSession | null {
  const name =
    typeof entry.name === "string"
      ? entry.name
      : typeof entry.session === "string"
        ? entry.session
        : typeof entry.id === "string"
          ? entry.id
          : undefined;
  if (!name?.trim()) return null;
  const acceleratorText = [
    entry.accelerator,
    entry.gpu,
    entry.tpu,
    entry.hardware,
    entry.shape,
    entry.machineShape,
    entry.highMem ? "high-mem" : "",
  ]
    .filter((v): v is string => typeof v === "string" && v.length > 0)
    .join(" ");
  const statusText = typeof entry.status === "string" ? entry.status : "running";
  return {
    id: `${accountId}:${name}`,
    name,
    provider: "colab",
    accountId,
    status: parseStatus(statusText),
    accelerator: parseAccelerator(acceleratorText),
    machineShape: typeof entry.machineShape === "string" ? entry.machineShape : undefined,
    url: typeof entry.url === "string" ? entry.url : undefined,
  };
}

/**
 * Normalize a user/model-supplied session identifier into the canonical CLI session name.
 * Handles:
 * - `[svp-challenge] gpu-l4-... | Hardware: L4 | Shape: Standard` -> `svp-challenge`
 * - `colab-default:svp-challenge` -> `svp-challenge`
 * - `colab-default:[svp-challenge] ...` -> `svp-challenge`
 */
export function normalizeColabSessionName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  // Strip optional leading `<accountId>:` prefix if present.
  const withoutAccount =
    trimmed.includes(":") && !trimmed.startsWith("[")
      ? trimmed.slice(trimmed.indexOf(":") + 1).trim()
      : trimmed;

  // Extract `[session-name]` from google-colab-cli display lines.
  const bracketed = withoutAccount.match(/^\[([A-Za-z0-9._-]+)\]/);
  if (bracketed?.[1]) return bracketed[1];

  return withoutAccount;
}

function parseBracketedColabLine(line: string, accountId: string): ComputeSession | null {
  // Real google-colab-cli 0.8+ format:
  // [svp-challenge] gpu-l4-s-ut-usw4c0-299yysqmcx8al | Hardware: L4 | Shape: Standard | Variant: GPU
  const match = line.match(/^\[([A-Za-z0-9._-]+)\]\s*(.*)$/);
  if (!match?.[1]) return null;
  const name = match[1];
  const rest = match[2] ?? "";
  const segments = rest
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean);

  let endpoint: string | undefined;
  let machineShape: string | undefined;
  let statusText = "";

  for (const segment of segments) {
    const kv = segment.match(/^([A-Za-z\s_-]+?)\s*:\s*(.+)$/);
    if (kv?.[1] && kv[2]) {
      const key = kv[1].trim().toLowerCase();
      const value = kv[2].trim();
      if (key === "shape" || key === "machine") machineShape = value;
      else if (key === "status" || key === "state") statusText = value;
      else if (key === "endpoint" || key === "id") endpoint = value;
    } else if (!endpoint && /^[A-Za-z0-9._-]+$/.test(segment)) {
      endpoint = segment;
    }
  }

  const status = parseStatus(statusText || rest);
  return {
    id: `${accountId}:${name}`,
    name,
    ...(endpoint ? { endpoint } : {}),
    provider: "colab",
    accountId,
    status: status === "unknown" ? "running" : status,
    accelerator: parseAccelerator(rest),
    ...(machineShape ? { machineShape } : {}),
    rawText: line,
  };
}

export function parseColabSessions(stdout: string, accountId: string): ComputeSession[] {
  const clean = stripColabNoise(stdout);
  if (isEmptySessionsMessage(clean)) return [];

  if (clean.startsWith("[") || clean.startsWith("{")) {
    try {
      const parsed = JSON.parse(clean) as unknown;
      const hasSessionsArray =
        parsed !== null &&
        typeof parsed === "object" &&
        Array.isArray((parsed as { sessions?: unknown }).sessions);
      const list = Array.isArray(parsed)
        ? parsed
        : hasSessionsArray
          ? (parsed as { sessions: unknown[] }).sessions
          : [];
      const sessions = list
        .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
        .map((item) => fromJsonSession(item, accountId))
        .filter((item): item is ComputeSession => item !== null);
      if (sessions.length > 0 || Array.isArray(parsed) || hasSessionsArray) return sessions;
    } catch {
      // Fall through to text parsing (note: `[name] ...` lines start with `[`).
    }
  }

  const lines = clean
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const sessions: ComputeSession[] = [];

  // 1. Real google-colab-cli `[name] endpoint | Hardware: ... | Shape: ...` format.
  const bracketed = lines
    .map((line) => parseBracketedColabLine(line, accountId))
    .filter((entry): entry is ComputeSession => entry !== null);
  if (bracketed.length > 0) return bracketed;

  // 2. Rich / ASCII table parsing.

  const tableRows = lines
    .filter((line) => !isBorderLine(line))
    .map(splitTableRow)
    .filter((row): row is string[] => row !== null);

  if (tableRows.length >= 2) {
    const header = tableRows[0]!.map((cell) => cell.toLowerCase());
    const hasHeader = header.some((cell) =>
      /^(session|name|id|status|state|hardware|accelerator|gpu|tpu|shape|machine)$/.test(cell),
    );
    const dataRows = hasHeader ? tableRows.slice(1) : tableRows;
    for (const cells of dataRows) {
      const nameIndex = hasHeader
        ? Math.max(
            0,
            header.findIndex((h) => /^(session|name|id)$/.test(h)),
          )
        : 0;
      const name = cells[nameIndex]?.trim();
      if (!name) continue;
      const rowText = cells.join(" ");
      const statusIndex = hasHeader ? header.findIndex((h) => /^(status|state)$/.test(h)) : -1;
      const status =
        statusIndex >= 0 && cells[statusIndex]
          ? parseStatus(cells[statusIndex]!)
          : parseStatus(rowText);
      const shapeIndex = hasHeader
        ? (() => {
            const exact = header.findIndex((h) => /^(shape|machine)$/.test(h));
            return exact >= 0 ? exact : header.findIndex((h) => /^(hardware|accelerator)$/.test(h));
          })()
        : -1;
      sessions.push({
        id: `${accountId}:${name}`,
        name,
        provider: "colab",
        accountId,
        status: status === "unknown" ? "running" : status,
        accelerator: parseAccelerator(rowText),
        machineShape: shapeIndex >= 0 ? cells[shapeIndex] || undefined : undefined,
        rawText: rowText,
      });
    }
    if (sessions.length > 0) return sessions;
  }

  for (const line of lines) {
    if (isBorderLine(line)) continue;
    const stripped = line.replace(/^[-*•]\s*/, "").trim();
    if (!stripped) continue;
    const colonOrSpace = stripped.match(/^([A-Za-z0-9._-]+)(?:\s*[:\-–—]\s*|\s+)(.*)$/);
    const name = colonOrSpace?.[1] ?? stripped;
    if (!name || /^(session|sessions|active|total|name|hardware|usage)$/i.test(name)) continue;
    const rest = colonOrSpace?.[2] ?? "";
    const status = parseStatus(rest);
    sessions.push({
      id: `${accountId}:${name}`,
      name,
      provider: "colab",
      accountId,
      status: status === "unknown" ? "running" : status,
      accelerator: parseAccelerator(stripped),
      rawText: stripped,
    });
  }

  return sessions;
}

export function parseColabCreatedSessionName(
  stdout: string,
  fallbackName?: string,
): string | undefined {
  const clean = stripColabNoise(stdout);
  const match = clean.match(
    /(?:session|created|started)\s*(?:name\s*)?[:=']?\s*["']?([A-Za-z0-9._-]+)["']?/i,
  );
  if (match?.[1] && !/^(a|new|runtime|vm|with|successfully)$/i.test(match[1])) {
    return match[1];
  }
  return fallbackName;
}

export function parseColabUrl(stdout: string): string | undefined {
  const clean = stripColabNoise(stdout);
  const match = clean.match(/https?:\/\/[^\s"'<>]+/i);
  return match?.[0];
}

export function parseHardwareProbeJson(
  stdout: string,
  inspectedAt = Date.now(),
): ComputeHardwareInfo {
  const clean = stripColabNoise(stdout);
  const marker = clean.match(/__ETA_HW__(.+?)__ETA_HW__/s);
  const jsonText = marker?.[1]?.trim() ?? clean;
  try {
    const data = JSON.parse(jsonText) as Record<string, unknown>;
    const vramTotalMb = typeof data.vramTotalMb === "number" ? data.vramTotalMb : undefined;
    const vramUsedMb = typeof data.vramUsedMb === "number" ? data.vramUsedMb : undefined;
    return {
      gpuName: typeof data.gpuName === "string" && data.gpuName ? data.gpuName : undefined,
      vramTotalGb:
        vramTotalMb !== undefined && Number.isFinite(vramTotalMb)
          ? Number((vramTotalMb / 1024).toFixed(1))
          : typeof data.vramTotalGb === "number" && Number.isFinite(data.vramTotalGb)
            ? Number(data.vramTotalGb.toFixed(1))
            : undefined,
      vramUsedGb:
        vramUsedMb !== undefined && Number.isFinite(vramUsedMb)
          ? Number((vramUsedMb / 1024).toFixed(1))
          : undefined,
      gpuUtilizationPct:
        typeof data.gpuUtilizationPct === "number" && Number.isFinite(data.gpuUtilizationPct)
          ? Math.round(data.gpuUtilizationPct)
          : undefined,
      ramTotalGb:
        typeof data.ramTotalGb === "number" && Number.isFinite(data.ramTotalGb)
          ? Number(data.ramTotalGb.toFixed(1))
          : undefined,
      diskFreeGb:
        typeof data.diskFreeGb === "number" && Number.isFinite(data.diskFreeGb)
          ? Number(data.diskFreeGb.toFixed(1))
          : undefined,
      inspectedAt,
    };
  } catch {
    return { inspectedAt };
  }
}
