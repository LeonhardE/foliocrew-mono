export const USER_MANAGEMENT_PATH = "/api/private/user-management";
export const PERMISSIONS_ME_PATH = "/api/v1/permissions/me";
export const PERM_MANAGE_USERS = "manage:users:*";
export const PERM_UNLIMITED_GEMINI_QUOTA = "unlimited:gemini_quota:*";
export const OWNER_SUBJECT_ID = /^[a-f0-9]{64}$/;
export const PERMISSION_SCOPE = /^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*:(?:\*|[a-f0-9]{64})$/;
export const USER_REGISTRATION_SOURCES = ["admin", "invited", "pre_invitation"] as const;
export const MAX_PERMISSION_REVISION = 1_000_000_000;

export type UserRegistrationSource = (typeof USER_REGISTRATION_SOURCES)[number];

export type UserPermissionsSnapshot = {
  ownerSubject: string;
  permissions: string[];
  revision: number;
};

export type ManagedUser = {
  ownerSubject: string;
  email: string;
  displayName: string | null;
  isAdmin: boolean;
  isCurrentUser: boolean;
  registrationSource: UserRegistrationSource;
  state: string;
  joinedAt: number | null;
  lastSignInAt: number | null;
  updatedAt: number | null;
  permissionRevision: number;
  unlimitedGeminiQuota: boolean;
};

export type ManagedUsersPage = {
  items: ManagedUser[];
  nextCursor: string | null;
};

export type UpdateUserPermissionsRequest = {
  expectedRevision: number;
  unlimitedGeminiQuota: boolean;
};

export type UpdateUserPermissionsResult = {
  ownerSubject: string;
  unlimitedGeminiQuota: boolean;
  permissionRevision: number;
  updatedAt: number;
};

export function hasManageUsersPermission(
  permissions: readonly string[] | null | undefined,
): boolean {
  return Boolean(permissions?.includes(PERM_MANAGE_USERS));
}

export function hasUnlimitedGeminiQuotaPermission(
  permissions: readonly string[] | null | undefined,
): boolean {
  return Boolean(permissions?.includes(PERM_UNLIMITED_GEMINI_QUOTA));
}

export function readUserPermissionsSnapshot(value: unknown): UserPermissionsSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (
    keys.length !== 3 ||
    !Object.hasOwn(value, "ownerSubject") ||
    !Object.hasOwn(value, "permissions") ||
    !Object.hasOwn(value, "revision")
  ) {
    return null;
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.ownerSubject !== "string" ||
    !OWNER_SUBJECT_ID.test(candidate.ownerSubject) ||
    !Array.isArray(candidate.permissions) ||
    candidate.permissions.length > 128 ||
    !candidate.permissions.every(
      (item) => typeof item === "string" && PERMISSION_SCOPE.test(item),
    ) ||
    typeof candidate.revision !== "number" ||
    !Number.isSafeInteger(candidate.revision) ||
    candidate.revision < 0 ||
    candidate.revision > MAX_PERMISSION_REVISION
  ) {
    return null;
  }
  return {
    ownerSubject: candidate.ownerSubject,
    permissions: [...candidate.permissions],
    revision: candidate.revision,
  };
}

export function userManagementRoute(path: string, method: string): string | null {
  if (!path.startsWith(USER_MANAGEMENT_PATH)) return null;
  const suffix = path.slice(USER_MANAGEMENT_PATH.length);
  if (method === "GET") {
    if (
      suffix === "/users" ||
      suffix === "/users?refresh=true" ||
      /^\/users\?after=[a-f0-9]{64}$/.test(suffix) ||
      /^\/users\?after=[a-f0-9]{64}&refresh=true$/.test(suffix) ||
      /^\/users\?refresh=true&after=[a-f0-9]{64}$/.test(suffix)
    ) {
      return suffix;
    }
    return null;
  }
  if (method === "PUT" && /^\/users\/[a-f0-9]{64}\/permissions$/.test(suffix)) {
    return suffix;
  }
  return null;
}
