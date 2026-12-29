export type MobileCommand =
  | { action: "status" | "pair" }
  | { action: "enable"; address: string }
  | { action: "disable"; address?: string }
  | { action: "revoke" | "cancel-pair"; id: string };

export interface MobileStatus {
  interfaces: { address: string; name: string; tailscale: boolean }[];
  configured: string[];
  listening: string[];
  port: number;
  devices: { id: string; name: string; online: boolean; pairedAt: number }[];
  invitationId?: string;
  invitation?: { id: string; code: string; expiresAt: number };
}
