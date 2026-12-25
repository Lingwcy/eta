import type { SessionRef } from "./sessions.ts";
import type { SshBinding } from "./ssh.ts";

export interface ThreadMetadata {
  readonly requestId?: string;
  readonly id: string;
  readonly workspaceId: string;
  readonly projectId?: string | null;
  readonly ssh?: SshBinding;
  readonly sessionRef: SessionRef;
  readonly archivedAt?: number;
  readonly title: string;
  readonly titleSource?: "temporary" | "generated" | "manual";
  readonly createdAt: number;
}
