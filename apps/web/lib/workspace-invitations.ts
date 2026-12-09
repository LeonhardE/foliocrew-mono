export const WORKSPACE_INVITATIONS = "/api/private/invitations";
export const WORKSPACE_INVITATION_REQUESTS = `${WORKSPACE_INVITATIONS}/requests`;
export const INVITATION_REQUIRED_MESSAGE =
  "Your Google account needs an invitation to access the workspace.";
export const INVITATION_ID = /^[a-f0-9]{64}$/;
export const INVITATION_REVISION = /^[a-f0-9]{32}$/;
export const INVITATION_EMAIL = /^[a-z0-9]+(?:\.[a-z0-9]+)*@gmail\.com$/;
export const INVITATION_REQUEST_NOTE_MAX = 280;

export const INVITATION_STATUSES = [
  "sending",
  "send_failed",
  "invited",
  "joined",
  "expired",
  "revoked",
] as const;

export const INVITATION_REQUEST_STATUSES = ["pending", "approved", "dismissed"] as const;
export const INVITATION_NOTIFICATION_STATUSES = [
  "pending",
  "notified",
  "notify_failed",
  "cap_reached",
] as const;

export type Invitation = {
  id: string;
  revision: string;
  email: string;
  status: (typeof INVITATION_STATUSES)[number];
  updatedAt: number;
  expiresAt: number;
  canRetry: boolean;
  canRevoke: boolean;
};

export type InvitationPage = {
  items: Invitation[];
  nextCursor: string | null;
};

export type InvitationRequest = {
  id: string;
  revision: string;
  email: string;
  note: string;
  status: (typeof INVITATION_REQUEST_STATUSES)[number];
  notificationStatus: (typeof INVITATION_NOTIFICATION_STATUSES)[number];
  requestCount: number;
  createdAt: number;
  updatedAt: number;
};

export type InvitationRequestPage = {
  items: InvitationRequest[];
  nextCursor: string | null;
};

export type ApproveInvitationRequestResult = {
  request: InvitationRequest;
  invitation: Invitation;
};

export function invitationRoute(path: string, method: string) {
  if (!path.startsWith(WORKSPACE_INVITATIONS)) return null;
  const suffix = path.slice(WORKSPACE_INVITATIONS.length);
  if (method === "GET") {
    if (
      suffix === "" ||
      suffix === "/capability" ||
      suffix === "/requests" ||
      /^\?after=[a-f0-9]{64}$/.test(suffix) ||
      /^\/requests\?after=[a-f0-9]{64}$/.test(suffix)
    )
      return suffix;
  }
  if (method === "POST") {
    if (
      suffix === "" ||
      /^\/[a-f0-9]{64}\/[a-f0-9]{32}\/(?:retry|revoke)$/.test(suffix) ||
      /^\/requests\/[a-f0-9]{64}\/[a-f0-9]{32}\/(?:approve|dismiss)$/.test(suffix)
    )
      return suffix;
  }
  if (
    method === "DELETE" &&
    (/^\/[a-f0-9]{64}\/[a-f0-9]{32}$/.test(suffix) ||
      /^\/requests\/[a-f0-9]{64}\/[a-f0-9]{32}$/.test(suffix))
  )
    return suffix;
  return null;
}
