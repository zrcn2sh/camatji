import { NextResponse } from "next/server";

import { parseSessionToken, SESSION_COOKIE_NAME } from "@/lib/server/session";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type CreateRestaurantBody = {
  name?: string;
  latitude?: number;
  longitude?: number;
  category?: string;
  mainMenu?: string;
  rating?: number;
  oneLineReview?: string;
  discountInfo?: string;
};

function normalizeRestaurantName(name: string) {
  return name.toLowerCase().replace(/\s+/g, "");
}

function roundCoordinate(value: number) {
  return Math.round(value * 10000) / 10000;
}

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

export async function GET() {
  try {
    const supabase = getSupabaseAdminClient() as any;
    const { data: restaurants, error: restaurantsError } = await supabase
      .from("restaurants")
      .select("id, name, latitude, longitude, category, main_menu")
      .order("created_at", { ascending: false });

    if (restaurantsError) {
      return NextResponse.json(
        { message: `식당 목록 조회 실패: ${restaurantsError.message}` },
        { status: 500 },
      );
    }

    const ids = (restaurants ?? []).map((row: { id: number }) => row.id);
    if (ids.length === 0) {
      return NextResponse.json({ restaurants: [] });
    }

    const { data: details, error: detailsError } = await supabase
      .from("restaurant_details")
      .select("restaurant_id, rating")
      .in("restaurant_id", ids)
      .order("created_at", { ascending: false });

    if (detailsError) {
      return NextResponse.json(
        { message: `식당 상세 조회 실패: ${detailsError.message}` },
        { status: 500 },
      );
    }

    const statsByRestaurantId = new Map<number, { ratingSum: number; ratingCount: number }>();
    (details ?? []).forEach((detail: { restaurant_id: number; rating: number }) => {
      const prev = statsByRestaurantId.get(detail.restaurant_id);
      if (!prev) {
        statsByRestaurantId.set(detail.restaurant_id, {
          ratingSum: Number(detail.rating) || 0,
          ratingCount: 1,
        });
        return;
      }
      prev.ratingSum += Number(detail.rating) || 0;
      prev.ratingCount += 1;
    });

    const { data: discounts, error: discountsError } = await supabase
      .from("restaurant_discounts")
      .select("restaurant_id, discount_info, created_at")
      .in("restaurant_id", ids)
      .order("created_at", { ascending: false });

    if (discountsError) {
      return NextResponse.json(
        { message: `할인정보 조회 실패: ${discountsError.message}` },
        { status: 500 },
      );
    }

    const latestDiscountByRestaurantId = new Map<number, string>();
    (discounts ?? []).forEach((row: { restaurant_id: number; discount_info: string }) => {
      if (!latestDiscountByRestaurantId.has(row.restaurant_id)) {
        latestDiscountByRestaurantId.set(row.restaurant_id, row.discount_info);
      }
    });

    const serialized = (restaurants ?? []).map(
      (row: {
        id: number;
        name: string;
        latitude: number;
        longitude: number;
        category: string;
        main_menu: string;
      }) => {
        const stats = statsByRestaurantId.get(row.id);
        return {
          id: row.id,
          name: row.name,
          category: row.category,
          mainMenu: row.main_menu,
          lat: Number(row.latitude),
          lng: Number(row.longitude),
          rating:
            stats && stats.ratingCount > 0
              ? Number((stats.ratingSum / stats.ratingCount).toFixed(1))
              : 0,
          discount: latestDiscountByRestaurantId.get(row.id) ?? "할인정보 없음",
        };
      },
    );

    return NextResponse.json({ restaurants: serialized });
  } catch {
    return NextResponse.json({ message: "식당 목록 조회에 실패했습니다." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const cookieHeader = request.headers.get("cookie") ?? "";
    const sessionToken = readCookie(cookieHeader, SESSION_COOKIE_NAME);
    const session = parseSessionToken(sessionToken);
    if (!session) {
      return NextResponse.json({ message: "로그인 후 식당 등록이 가능합니다." }, { status: 401 });
    }

    const body = (await request.json()) as CreateRestaurantBody;
    const name = body.name?.trim() ?? "";
    const category = body.category?.trim() ?? "";
    const mainMenu = body.mainMenu?.trim() ?? "";
    const oneLineReview = body.oneLineReview?.trim() ?? "";
    const discountInfo = body.discountInfo?.trim() ?? "";
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);
    const rating = Math.max(0, Math.min(5, Number(body.rating) || 0));

    if (!name || !category || !mainMenu) {
      return NextResponse.json({ message: "식당명, 구분, 주요메뉴를 입력해주세요." }, { status: 400 });
    }
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      return NextResponse.json({ message: "좌표 정보가 올바르지 않습니다." }, { status: 400 });
    }
    if (!oneLineReview) {
      return NextResponse.json({ message: "한줄평을 입력해주세요." }, { status: 400 });
    }

    const supabase = getSupabaseAdminClient() as any;
    const { data: member, error: memberError } = await supabase
      .from("members")
      .select("id")
      .eq("username", session.username)
      .maybeSingle();

    if (memberError || !member) {
      return NextResponse.json({ message: "등록자 정보를 찾을 수 없습니다." }, { status: 401 });
    }

    const normalizedName = normalizeRestaurantName(name);
    const roundedLat = roundCoordinate(latitude);
    const roundedLng = roundCoordinate(longitude);
    const { data: existingRestaurants, error: existingError } = await supabase
      .from("restaurants")
      .select("id, name, latitude, longitude, category")
      .gte("latitude", roundedLat - 0.00005)
      .lte("latitude", roundedLat + 0.00005)
      .gte("longitude", roundedLng - 0.00005)
      .lte("longitude", roundedLng + 0.00005);

    if (existingError) {
      return NextResponse.json(
        { message: `중복 검사 실패: ${existingError.message}` },
        { status: 500 },
      );
    }

    const duplicate = (existingRestaurants ?? []).find(
      (item: { id: number; name: string }) => normalizeRestaurantName(item.name) === normalizedName,
    );
    if (duplicate) {
      return NextResponse.json(
        {
          message: "이미 등록된 식당입니다. 기존 식당에 리뷰를 추가해주세요.",
          duplicateRestaurantId: duplicate.id,
        },
        { status: 409 },
      );
    }

    const { data: restaurant, error: restaurantError } = await supabase
      .from("restaurants")
      .insert({
        name,
        latitude,
        longitude,
        category,
        main_menu: mainMenu,
        created_by_member_id: member.id,
      })
      .select("id, name, latitude, longitude, category, main_menu")
      .single();

    if (restaurantError || !restaurant) {
      if (restaurantError?.code === "23505") {
        return NextResponse.json(
          { message: "이미 등록된 식당입니다. 기존 식당에 리뷰를 추가해주세요." },
          { status: 409 },
        );
      }
      return NextResponse.json(
        { message: `식당 저장 실패: ${restaurantError?.message ?? "unknown error"}` },
        { status: 500 },
      );
    }

    const { error: detailError } = await supabase.from("restaurant_details").insert({
      restaurant_id: restaurant.id,
      rating,
      one_line_review: oneLineReview,
      discount_info: "할인 정보 없음",
      created_by_member_id: member.id,
    });

    if (detailError) {
      return NextResponse.json(
        { message: `상세정보 저장 실패: ${detailError.message}` },
        { status: 500 },
      );
    }

    if (discountInfo) {
      const { error: discountError } = await supabase.from("restaurant_discounts").insert({
        restaurant_id: restaurant.id,
        discount_info: discountInfo,
        created_by_member_id: member.id,
      });
      if (discountError) {
        return NextResponse.json(
          { message: `할인정보 저장 실패: ${discountError.message}` },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        category: restaurant.category,
        mainMenu: restaurant.main_menu,
        lat: Number(restaurant.latitude),
        lng: Number(restaurant.longitude),
        rating,
        discount: discountInfo || "할인정보 없음",
      },
      message: "식당 정보가 등록되었습니다.",
    });
  } catch {
    return NextResponse.json({ message: "식당 등록 처리에 실패했습니다." }, { status: 500 });
  }
}
