import { NextResponse } from "next/server";

import { hashPassword } from "@/lib/server/password";
import { parseSessionToken, SESSION_COOKIE_NAME } from "@/lib/server/session";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type CreateAdminRequestBody = {
  username?: string;
  nickname?: string;
  category?: string;
};

type ResetPasswordBody = {
  requestId?: number;
  username?: string;
  nickname?: string;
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

async function verifyAdmin(request: Request, supabase: any) {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const sessionToken = readCookie(cookieHeader, SESSION_COOKIE_NAME);
  const session = parseSessionToken(sessionToken);
  if (!session) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "로그인이 필요합니다." }, { status: 401 }),
    };
  }

  const { data: me, error } = await supabase
    .from("members")
    .select("role_code")
    .eq("username", session.username)
    .maybeSingle();
  if (error || !me) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "사용자 정보를 찾을 수 없습니다." }, { status: 401 }),
    };
  }
  if (me.role_code !== "admin") {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "관리자만 조회할 수 있습니다." }, { status: 403 }),
    };
  }
  return { ok: true as const };
}

export async function GET(request: Request) {
  try {
    const supabase = getSupabaseAdminClient() as any;
    const adminCheck = await verifyAdmin(request, supabase);
    if (!adminCheck.ok) {
      return adminCheck.response;
    }

    const { data, error } = await supabase
      .from("admin_requests")
      .select("id, username, nickname, category, status, created_at")
      .order("created_at", { ascending: false })
      .limit(200);

    if (error) {
      return NextResponse.json({ message: `관리자 요청 조회 실패: ${error.message}` }, { status: 500 });
    }

    return NextResponse.json({
      requests: (data ?? []).map((row: any) => ({
        id: row.id,
        username: row.username,
        nickname: row.nickname,
        category: row.category,
        status: row.status,
        createdAt: row.created_at,
      })),
    });
  } catch {
    return NextResponse.json({ message: "관리자 요청 조회 중 오류가 발생했습니다." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as CreateAdminRequestBody;
    const username = body.username?.trim() ?? "";
    const nickname = body.nickname?.trim() ?? "";
    const category = body.category?.trim() ?? "";

    if (!username || !nickname || !category) {
      return NextResponse.json({ message: "아이디, 별명, 카테고리를 입력해주세요." }, { status: 400 });
    }
    if (category !== "password_reset") {
      return NextResponse.json({ message: "지원하지 않는 요청 카테고리입니다." }, { status: 400 });
    }

    const supabase = getSupabaseAdminClient() as any;
    const { error } = await supabase.from("admin_requests").insert({
      username,
      nickname,
      category,
      status: "pending",
    });

    if (error) {
      return NextResponse.json({ message: `관리자 요청 저장 실패: ${error.message}` }, { status: 500 });
    }

    return NextResponse.json({ message: "관리자 요청이 접수되었습니다." });
  } catch {
    return NextResponse.json({ message: "관리자 요청 접수 중 오류가 발생했습니다." }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const supabase = getSupabaseAdminClient() as any;
    const adminCheck = await verifyAdmin(request, supabase);
    if (!adminCheck.ok) {
      return adminCheck.response;
    }

    const body = (await request.json()) as ResetPasswordBody;
    const requestId = Number(body.requestId);
    const username = body.username?.trim() ?? "";
    const nickname = body.nickname?.trim() ?? "";
    if (!Number.isFinite(requestId) || requestId <= 0 || !username || !nickname) {
      return NextResponse.json({ message: "요청 정보가 올바르지 않습니다." }, { status: 400 });
    }

    const { data: targetRequest, error: requestError } = await supabase
      .from("admin_requests")
      .select("id, username, nickname, category, status")
      .eq("id", requestId)
      .maybeSingle();
    if (requestError || !targetRequest) {
      return NextResponse.json({ message: "관리자 요청을 찾을 수 없습니다." }, { status: 404 });
    }
    if (targetRequest.category !== "password_reset") {
      return NextResponse.json({ message: "패스워드초기화 요청만 처리할 수 있습니다." }, { status: 400 });
    }
    if (targetRequest.username !== username || targetRequest.nickname !== nickname) {
      return NextResponse.json(
        { message: "요청 정보와 아이디/별명이 일치하지 않습니다." },
        { status: 400 },
      );
    }
    if (targetRequest.status === "done") {
      return NextResponse.json({ message: "이미 처리된 요청입니다." }, { status: 400 });
    }

    const { data: member, error: memberError } = await supabase
      .from("members")
      .select("id, username, nickname, is_locked")
      .eq("username", username)
      .eq("nickname", nickname)
      .maybeSingle();
    if (memberError || !member) {
      return NextResponse.json(
        { message: "해당 아이디/별명과 일치하는 계정을 찾을 수 없습니다." },
        { status: 404 },
      );
    }

    const resetPassword = `${username}1234`;
    const newPasswordHash = await hashPassword(resetPassword);
    const { error: resetError } = await supabase
      .from("members")
      .update({
        password_hash: newPasswordHash,
        failed_login_count: 0,
        is_locked: false,
        locked_at: null,
        require_password_change: Boolean(member.is_locked),
      })
      .eq("id", member.id);
    if (resetError) {
      return NextResponse.json({ message: `패스워드 초기화 실패: ${resetError.message}` }, { status: 500 });
    }

    const { error: updateRequestError } = await supabase
      .from("admin_requests")
      .update({ status: "done" })
      .eq("id", requestId);
    if (updateRequestError) {
      return NextResponse.json(
        { message: `요청 상태 변경 실패: ${updateRequestError.message}` },
        { status: 500 },
      );
    }

    return NextResponse.json({
      message: "패스워드가 아이디+1234로 초기화되었습니다.",
    });
  } catch {
    return NextResponse.json({ message: "패스워드 초기화 처리 중 오류가 발생했습니다." }, { status: 500 });
  }
}
