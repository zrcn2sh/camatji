import { NextResponse } from "next/server";

import { verifyPassword } from "@/lib/server/password";
import {
  createSessionToken,
  getSessionMaxAgeSeconds,
  SESSION_COOKIE_NAME,
} from "@/lib/server/session";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type LoginBody = {
  username?: string;
  password?: string;
};

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as LoginBody;
    const username = body.username?.trim() ?? "";
    const password = body.password ?? "";

    if (!username || !password) {
      return NextResponse.json({ message: "아이디와 비밀번호를 입력해주세요." }, { status: 400 });
    }

    const supabase = getSupabaseAdminClient() as any;
    const { data: member, error } = await supabase
      .from("members")
      .select(
        "username, nickname, role_code, password_hash, failed_login_count, is_locked, require_password_change",
      )
      .eq("username", username)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ message: `로그인 조회 오류: ${error.message}` }, { status: 500 });
    }
    if (!member) {
      return NextResponse.json({ message: "아이디 또는 비밀번호가 올바르지 않습니다." }, { status: 401 });
    }
    if (member.is_locked) {
      return NextResponse.json(
        {
          message: "해당 계정은 로그인 5회 실패로 잠금 상태입니다.",
          locked: true,
        },
        { status: 423 },
      );
    }

    const validPassword = await verifyPassword(password, member.password_hash);
    if (!validPassword) {
      const nextFailedCount = Number(member.failed_login_count ?? 0) + 1;
      const shouldLock = nextFailedCount >= 5;
      await supabase
        .from("members")
        .update({
          failed_login_count: nextFailedCount,
          is_locked: shouldLock,
          locked_at: shouldLock ? new Date().toISOString() : null,
        })
        .eq("username", member.username);

      if (shouldLock) {
        return NextResponse.json(
          {
            message: "비밀번호 5회 실패로 계정이 잠겼습니다. 관리자에게 문의해주세요.",
            locked: true,
          },
          { status: 423 },
        );
      }

      return NextResponse.json(
        {
          message: `아이디 또는 비밀번호가 올바르지 않습니다. (${nextFailedCount}/5)`,
          locked: false,
        },
        { status: 401 },
      );
    }

    if (Number(member.failed_login_count ?? 0) > 0 || member.is_locked) {
      await supabase
        .from("members")
        .update({ failed_login_count: 0, is_locked: false, locked_at: null })
        .eq("username", member.username);
    }

    const normalizedRoleCode = (member.role_code ?? "").trim().toLowerCase() || "user";
    const token = createSessionToken(member.username, member.nickname, normalizedRoleCode);
    const response = NextResponse.json({
      user: {
        username: member.username,
        nickname: member.nickname,
        roleCode: normalizedRoleCode,
        requirePasswordChange: Boolean(member.require_password_change),
      },
      message: "로그인되었습니다.",
    });
    response.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: getSessionMaxAgeSeconds(),
    });
    return response;
  } catch {
    return NextResponse.json({ message: "로그인 처리에 실패했습니다." }, { status: 500 });
  }
}
