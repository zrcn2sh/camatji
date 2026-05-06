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
      .select("username, nickname, role_code, password_hash")
      .eq("username", username)
      .maybeSingle();

    if (error) {
      return NextResponse.json({ message: `로그인 조회 오류: ${error.message}` }, { status: 500 });
    }
    if (!member) {
      return NextResponse.json({ message: "아이디 또는 비밀번호가 올바르지 않습니다." }, { status: 401 });
    }

    const validPassword = await verifyPassword(password, member.password_hash);
    if (!validPassword) {
      return NextResponse.json({ message: "아이디 또는 비밀번호가 올바르지 않습니다." }, { status: 401 });
    }

    const token = createSessionToken(member.username, member.nickname, member.role_code);
    const response = NextResponse.json({
      user: { username: member.username, nickname: member.nickname, roleCode: member.role_code },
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
