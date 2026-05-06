import { NextResponse } from "next/server";

import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type UpdateRestaurantBody = {
  category?: string;
  mainMenu?: string;
};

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
