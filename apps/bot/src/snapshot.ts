import type { SnapshotResponse } from "@eta/core/agent/protocol";
import { displaySnapshot as forClient } from "@eta/core/shared/display-snapshot";
export { displayOperation } from "@eta/core/shared/display-snapshot";

export function displaySnapshot<T extends SnapshotResponse>(response: T): T {
  return forClient(response, "http:messages:");
}
