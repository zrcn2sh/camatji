import { NextResponse } from "next/server";

import { parseSessionToken, SESSION_COOKIE_NAME } from "@/lib/server/session";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

export async function GET(request: Request) {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const cookies = Object.fromEntries(
    cookieHeader
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [key, ...rest] = part.split("=");
        return [key, rest.join("=")];
      }),
  );

  const token = cookies[SESSION_COOKIE_NAME];
  const payload = parseSessionToken(token);
  if (!payload) {
    return NextResponse.json({ user: null }, { status: 401 });
  }

  const supabase = getSupabaseAdminClient() as any;
  const { data: member } = await supabase
    .from("members")
    .select("role_code, require_password_change")
    .eq("username", payload.username)
    .maybeSingle();

  const normalizedRoleCode = (member?.role_code ?? payload.roleCode ?? "").trim().toLowerCase();

  return NextResponse.json({
    user: {
      username: payload.username,
      nickname: payload.nickname,
      roleCode: normalizedRoleCode,
      requirePasswordChange: Boolean(member?.require_password_change),
    },
  });
}
