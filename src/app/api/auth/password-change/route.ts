import { NextResponse } from "next/server";

import { hashPassword, verifyPassword } from "@/lib/server/password";
import { parseSessionToken, SESSION_COOKIE_NAME } from "@/lib/server/session";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type PasswordChangeBody = {
  currentPassword?: string;
  newPassword?: string;
  newPasswordConfirm?: string;
};

function readCookie(cookieHeader: string, key: string) {
  const cookies = Object.fromEntries(
    cookieHeader
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [k, ...rest] = part.split("=");
        return [k, rest.join("=")];
      }),
  );
  return cookies[key];
}

export async function POST(request: Request) {
  try {
    const cookieHeader = request.headers.get("cookie") ?? "";
    const sessionToken = readCookie(cookieHeader, SESSION_COOKIE_NAME);
    const session = parseSessionToken(sessionToken);
    if (!session) {
      return NextResponse.json({ message: "로그인이 필요합니다." }, { status: 401 });
    }

    const body = (await request.json()) as PasswordChangeBody;
    const currentPassword = body.currentPassword ?? "";
    const newPassword = body.newPassword ?? "";
    const newPasswordConfirm = body.newPasswordConfirm ?? "";
    if (!currentPassword || !newPassword || !newPasswordConfirm) {
      return NextResponse.json({ message: "현재/새 비밀번호를 모두 입력해주세요." }, { status: 400 });
    }
    if (newPassword.length < 8) {
      return NextResponse.json({ message: "새 비밀번호는 8자 이상이어야 합니다." }, { status: 400 });
    }
    if (newPassword !== newPasswordConfirm) {
      return NextResponse.json({ message: "새 비밀번호 확인이 일치하지 않습니다." }, { status: 400 });
    }

    const supabase = getSupabaseAdminClient() as any;
    const { data: member, error } = await supabase
      .from("members")
      .select("id, password_hash")
      .eq("username", session.username)
      .maybeSingle();
    if (error || !member) {
      return NextResponse.json({ message: "사용자 정보를 찾을 수 없습니다." }, { status: 404 });
    }

    const validCurrent = await verifyPassword(currentPassword, member.password_hash);
    if (!validCurrent) {
      return NextResponse.json({ message: "현재 비밀번호가 올바르지 않습니다." }, { status: 401 });
    }

    const newPasswordHash = await hashPassword(newPassword);
    const { error: updateError } = await supabase
      .from("members")
      .update({
        password_hash: newPasswordHash,
        require_password_change: false,
        failed_login_count: 0,
        is_locked: false,
        locked_at: null,
      })
      .eq("id", member.id);
    if (updateError) {
      return NextResponse.json({ message: `비밀번호 변경 실패: ${updateError.message}` }, { status: 500 });
    }

    return NextResponse.json({ message: "비밀번호가 변경되었습니다." });
  } catch {
    return NextResponse.json({ message: "비밀번호 변경 처리 중 오류가 발생했습니다." }, { status: 500 });
  }
}
