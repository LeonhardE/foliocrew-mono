import { userManagementProxy } from "@/lib/server/user-management";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = userManagementProxy;
export const PUT = userManagementProxy;
