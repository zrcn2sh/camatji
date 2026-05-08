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
  baseLabel?: string;
};

function normalizeRestaurantName(name: string) {
  return name.toLowerCase().replace(/\s+/g, "");
}

function roundCoordinate(value: number) {
  return Math.round(value * 10000) / 10000;
}

function calculateStraightDistanceKm(fromLat: number, fromLng: number, toLat: number, toLng: number) {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(toLat - fromLat);
  const dLng = toRad(toLng - fromLng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(fromLat)) * Math.cos(toRad(toLat)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return earthRadiusKm * c;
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

export async function GET(request: Request) {
  try {
    const cookieHeader = request.headers.get("cookie") ?? "";
    const sessionToken = readCookie(cookieHeader, SESSION_COOKIE_NAME);
    const session = parseSessionToken(sessionToken);
    const url = new URL(request.url);
    const includeHiddenRequested = url.searchParams.get("includeHidden") === "1";

    const supabase = getSupabaseAdminClient() as any;
    let canIncludeHidden = false;
    if (includeHiddenRequested && session) {
      const { data: me } = await supabase
        .from("members")
        .select("role_code")
        .eq("username", session.username)
        .maybeSingle();
      canIncludeHidden = me?.role_code === "admin";
    }

    let restaurantsQuery = supabase
      .from("restaurants")
      .select(
        "id, name, latitude, longitude, category, main_menu, is_hidden, registered_base_label, base_distance_km",
      )
      .order("created_at", { ascending: false });
    if (!canIncludeHidden) {
      restaurantsQuery = restaurantsQuery.eq("is_hidden", false);
    }
    const { data: restaurants, error: restaurantsError } = await restaurantsQuery;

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

    const [detailsResult, discountsResult] = await Promise.all([
      supabase
        .from("restaurant_details")
        .select("restaurant_id, rating")
        .in("restaurant_id", ids)
        .order("created_at", { ascending: false }),
      supabase
        .from("restaurant_discounts")
        .select("restaurant_id, discount_info, created_at")
        .in("restaurant_id", ids)
        .order("created_at", { ascending: false }),
    ]);

    const detailsError = detailsResult.error;
    if (detailsError) {
      return NextResponse.json(
        { message: `식당 상세 조회 실패: ${detailsError.message}` },
        { status: 500 },
      );
    }

    const statsByRestaurantId = new Map<number, { ratingSum: number; ratingCount: number }>();
    (detailsResult.data ?? []).forEach((detail: { restaurant_id: number; rating: number }) => {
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

    const discountsError = discountsResult.error;
    if (discountsError) {
      return NextResponse.json(
        { message: `할인정보 조회 실패: ${discountsError.message}` },
        { status: 500 },
      );
    }

    const discounts = discountsResult.data;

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
        is_hidden: boolean;
        registered_base_label: string | null;
        base_distance_km: number | null;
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
          isHidden: Boolean(row.is_hidden),
          registeredBaseLabel: row.registered_base_label ?? null,
          baseDistanceKm:
            row.base_distance_km === null || row.base_distance_km === undefined
              ? null
              : Number(row.base_distance_km),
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
    const baseLabel = body.baseLabel?.trim() ?? "";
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

    let registeredBaseLabel: string | null = null;
    let baseDistanceKm: number | null = null;
    if (baseLabel) {
      const { data: office } = await supabase
        .from("office_locations")
        .select("label, latitude, longitude")
        .eq("label", baseLabel)
        .maybeSingle();
      const officeLat = office?.latitude !== null ? Number(office?.latitude) : NaN;
      const officeLng = office?.longitude !== null ? Number(office?.longitude) : NaN;
      if (office?.label && Number.isFinite(officeLat) && Number.isFinite(officeLng)) {
        registeredBaseLabel = office.label;
        baseDistanceKm = Number(calculateStraightDistanceKm(officeLat, officeLng, latitude, longitude).toFixed(3));
      } else {
        registeredBaseLabel = baseLabel;
      }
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
        registered_base_label: registeredBaseLabel,
        base_distance_km: baseDistanceKm,
      })
      .select("id, name, latitude, longitude, category, main_menu, registered_base_label, base_distance_km")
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
        registeredBaseLabel: restaurant.registered_base_label ?? null,
        baseDistanceKm:
          restaurant.base_distance_km === null || restaurant.base_distance_km === undefined
            ? null
            : Number(restaurant.base_distance_km),
      },
      message: "식당 정보가 등록되었습니다.",
    });
  } catch {
    return NextResponse.json({ message: "식당 등록 처리에 실패했습니다." }, { status: 500 });
  }
}
