import { NextResponse } from "next/server";

import { parseSessionToken, SESSION_COOKIE_NAME } from "@/lib/server/session";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type UpdateRestaurantBody = {
  category?: string;
  mainMenu?: string;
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

async function verifyAdminFromRequest(request: Request, supabase: any) {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const sessionToken = readCookie(cookieHeader, SESSION_COOKIE_NAME);
  const session = parseSessionToken(sessionToken);
  if (!session) {
    return { ok: false as const, response: NextResponse.json({ message: "로그인이 필요합니다." }, { status: 401 }) };
  }
  const { data: member, error } = await supabase
    .from("members")
    .select("role_code")
    .eq("username", session.username)
    .maybeSingle();
  if (error || !member) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "사용자 정보를 찾을 수 없습니다." }, { status: 401 }),
    };
  }
  if (member.role_code !== "admin") {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "관리자만 처리할 수 있습니다." }, { status: 403 }),
    };
  }
  return { ok: true as const };
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const params = await context.params;
    const restaurantId = Number(params.id);
    if (!Number.isFinite(restaurantId) || restaurantId <= 0) {
      return NextResponse.json({ message: "잘못된 식당 ID입니다." }, { status: 400 });
    }

    const body = (await request.json()) as UpdateRestaurantBody;
    const category = body.category?.trim() ?? "";
    const mainMenu = body.mainMenu?.trim() ?? "";
    if (!category || !mainMenu) {
      return NextResponse.json({ message: "음식 종류와 대표 메뉴를 입력해주세요." }, { status: 400 });
    }

    const supabase = getSupabaseAdminClient() as any;
    const { data: updated, error } = await supabase
      .from("restaurants")
      .update({ category, main_menu: mainMenu })
      .eq("id", restaurantId)
      .select("id, name, latitude, longitude, category, main_menu")
      .single();

    if (error || !updated) {
      return NextResponse.json(
        { message: `식당 정보 수정 실패: ${error?.message ?? "unknown error"}` },
        { status: 500 },
      );
    }

    return NextResponse.json({
      message: "식당 정보가 수정되었습니다.",
      restaurant: {
        id: updated.id,
        name: updated.name,
        category: updated.category,
        mainMenu: updated.main_menu,
        lat: Number(updated.latitude),
        lng: Number(updated.longitude),
      },
    });
  } catch {
    return NextResponse.json({ message: "식당 정보 수정 중 오류가 발생했습니다." }, { status: 500 });
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const params = await context.params;
    const restaurantId = Number(params.id);
    if (!Number.isFinite(restaurantId) || restaurantId <= 0) {
      return NextResponse.json({ message: "잘못된 식당 ID입니다." }, { status: 400 });
    }

    const body = (await request.json()) as { hidden?: boolean };
    const hidden = Boolean(body.hidden);

    const supabase = getSupabaseAdminClient() as any;
    const adminCheck = await verifyAdminFromRequest(request, supabase);
    if (!adminCheck.ok) {
      return adminCheck.response;
    }

    const { data: updated, error } = await supabase
      .from("restaurants")
      .update({ is_hidden: hidden })
      .eq("id", restaurantId)
      .select("id, is_hidden")
      .single();

    if (error || !updated) {
      return NextResponse.json(
        { message: `식당 표시 상태 변경 실패: ${error?.message ?? "unknown error"}` },
        { status: 500 },
      );
    }

    return NextResponse.json({
      message: hidden ? "식당을 미표시 처리했습니다." : "식당을 다시 표시했습니다.",
      restaurant: {
        id: updated.id,
        isHidden: Boolean(updated.is_hidden),
      },
    });
  } catch {
    return NextResponse.json({ message: "식당 표시 상태 변경 중 오류가 발생했습니다." }, { status: 500 });
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const params = await context.params;
    const restaurantId = Number(params.id);
    if (!Number.isFinite(restaurantId) || restaurantId <= 0) {
      return NextResponse.json({ message: "잘못된 식당 ID입니다." }, { status: 400 });
    }

    const supabase = getSupabaseAdminClient() as any;
    const adminCheck = await verifyAdminFromRequest(request, supabase);
    if (!adminCheck.ok) {
      return adminCheck.response;
    }

    const { error } = await supabase
      .from("restaurants")
      .delete()
      .eq("id", restaurantId);

    if (error) {
      return NextResponse.json(
        { message: `식당 삭제 실패: ${error.message}` },
        { status: 500 },
      );
    }

    return NextResponse.json({ message: "식당이 삭제되었습니다." });
  } catch {
    return NextResponse.json({ message: "식당 삭제 중 오류가 발생했습니다." }, { status: 500 });
  }
}
