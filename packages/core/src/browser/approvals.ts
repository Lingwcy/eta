import { browserUrl, originNeedingApproval } from "@eta/browser-use/policy";
import type { Approval } from "../service/runtime/approval-doc.ts";

type ApprovalsState = { readonly requests: readonly Approval[] };

/** Actions that send something to the page and therefore need approval in read-only mode. */
const MUTATIONS = new Set([
  "click",
  "drag",
  "fill",
  "fill_form",
  "upload",
  "drop",
  "mock",
  "type",
  "press",
  "select",
  "check",
  "dialog",
  "evaluate",
]);

/** The site a browser call names in `url`, when that site needs approval. */
export function requestedOrigin(args: Record<string, unknown>): string | undefined {
  if (typeof args.url !== "string") return undefined;
  // Elsewhere an address is only text to look for.
  if (args.action === "wait" || args.action === "mock") return undefined;
  if (args.action === "network" && args.id === undefined) return undefined;
  try {
    return originNeedingApproval(browserUrl(args.url).href);
  } catch {
    // The tool itself reports an unusable address; there is nothing to ask the user.
    return undefined;
  }
}

/**
 * Sites approved for the current run under the current sandbox policy. Decisions by automatic
 * review stop counting when the user takes reviewing back.
 */
export function approvedOrigins(
  state: ApprovalsState | undefined,
  run: { rootRunId?: number; revision: number; automatic: boolean },
): Set<string> {
  const counts = (request: Approval) =>
    request.tool === "browser" &&
    run.rootRunId !== undefined &&
    request.rootRunId === run.rootRunId &&
    request.revision === run.revision &&
    (request.status === "approved" || request.status === "consumed") &&
    (request.decidedBy === "user" || run.automatic);
  return new Set(
    (state?.requests ?? []).flatMap((request) =>
      counts(request) ? (requestedOrigin(request.args) ?? []) : [],
    ),
  );
}

/** Why a browser call needs a decision, or undefined when it may run. */
export function browserApprovalReason(
  args: Record<string, unknown>,
  mode: "read-only" | "workspace-write",
  approved: ReadonlySet<string>,
): string | undefined {
  const origin = requestedOrigin(args);
  if (origin && !approved.has(origin))
    return `需要在本次任务中用内置浏览器访问外部网站：${origin}。浏览器可能已登录该网站`;
  if (mode === "read-only" && typeof args.action === "string" && MUTATIONS.has(args.action))
    return "只读模式下在网页中执行操作需要批准";
  return undefined;
}
