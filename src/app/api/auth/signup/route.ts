import { NextResponse } from "next/server";

import { hashPassword } from "@/lib/server/password";
import {
  createSessionToken,
  getSessionMaxAgeSeconds,
  SESSION_COOKIE_NAME,
} from "@/lib/server/session";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type SignupBody = {
  username?: string;
  password?: string;
  passwordConfirm?: string;
  nickname?: string;
  inviteKey?: string;
};

const USERNAME_REGEX = /^[a-zA-Z0-9_]{4,20}$/;
const NICKNAME_REGEX = /^[가-힣]{4,6}$/;

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as SignupBody;
    const username = body.username?.trim() ?? "";
    const password = body.password ?? "";
    const passwordConfirm = body.passwordConfirm ?? "";
    const nickname = body.nickname?.trim() ?? "";
    const inviteKey = body.inviteKey?.trim() ?? "";

    if (!USERNAME_REGEX.test(username)) {
      return NextResponse.json(
        { message: "아이디는 영문/숫자/밑줄 4~20자로 입력해주세요." },
        { status: 400 },
      );
    }

    if (password.length < 8) {
      return NextResponse.json(
        { message: "비밀번호는 8자 이상으로 입력해주세요." },
        { status: 400 },
      );
    }

    if (password !== passwordConfirm) {
      return NextResponse.json({ message: "비밀번호 확인이 일치하지 않습니다." }, { status: 400 });
    }

    if (!NICKNAME_REGEX.test(nickname)) {
      return NextResponse.json(
        { message: "별명은 한글 4~6자로 입력해주세요." },
        { status: 400 },
      );
    }

    const expectedInviteKey = process.env.SIGNUP_INVITE_KEY;
    if (!expectedInviteKey || inviteKey !== expectedInviteKey) {
      return NextResponse.json({ message: "인증키가 올바르지 않습니다." }, { status: 403 });
    }

    const supabase = getSupabaseAdminClient() as any;

    const { data: duplicateUsername } = await supabase
      .from("members")
      .select("id")
      .eq("username", username)
      .maybeSingle();

    if (duplicateUsername) {
      return NextResponse.json({ message: "이미 사용 중인 아이디입니다." }, { status: 409 });
    }

    const { data: duplicateNickname } = await supabase
      .from("members")
      .select("id")
      .eq("nickname", nickname)
      .maybeSingle();

    if (duplicateNickname) {
      return NextResponse.json({ message: "이미 사용 중인 별명입니다." }, { status: 409 });
    }

    const passwordHash = await hashPassword(password);

    const { error: insertError } = await supabase.from("members").insert({
      username,
      password_hash: passwordHash,
      nickname,
      role_code: "user",
      invite_key_used: inviteKey,
    });

    if (insertError) {
      return NextResponse.json(
        { message: `회원가입 저장 중 오류가 발생했습니다. (${insertError.message})` },
        { status: 500 },
      );
    }

    const token = createSessionToken(username, nickname, "user");
    const response = NextResponse.json({
      user: { username, nickname, roleCode: "user" },
      message: "회원가입이 완료되었습니다.",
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
    return NextResponse.json({ message: "요청을 처리하지 못했습니다." }, { status: 500 });
  }
}
