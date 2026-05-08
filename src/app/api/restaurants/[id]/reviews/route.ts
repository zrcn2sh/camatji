import { NextResponse } from "next/server";

import { parseSessionToken, SESSION_COOKIE_NAME } from "@/lib/server/session";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

const PAGE_SIZE = 5;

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

type CreateReviewBody = {
  rating?: number;
  review?: string;
  discountInfo?: string;
};

type DiscountHistoryItem = {
  id: number;
  discountInfo: string;
  createdAt: string;
  nickname: string;
};

function isMissingRestaurantReviewStatsRpc(message: string) {
  return (
    message.includes("Could not find the function") ||
    message.includes("schema cache") ||
    message.includes("PGRST202")
  );
}

/** RPC가 없거나 스키마 캐시에 없을 때는 rating 행만 읽어 집계합니다. */
async function fetchRestaurantReviewStats(supabase: any, restaurantId: number) {
  type StatsRow = {
    avg_rating: number | string | null;
    review_count: number | string | null;
  };

  const rpcResult = await supabase.rpc("restaurant_review_stats", {
    p_restaurant_id: restaurantId,
  });

  if (!rpcResult.error && rpcResult.data != null) {
    const rawStats = rpcResult.data as StatsRow[] | StatsRow | null;
    const statsRow = Array.isArray(rawStats)
      ? rawStats[0]
      : rawStats && typeof rawStats === "object"
        ? rawStats
        : null;
    if (
      statsRow != null &&
      (statsRow.review_count !== undefined || statsRow.avg_rating !== undefined)
    ) {
      return {
        averageRating: Number(statsRow.avg_rating ?? 0),
        totalCount: Number(statsRow.review_count ?? 0),
        error: null as null,
      };
    }
  }

  if (rpcResult.error) {
    const msg = rpcResult.error.message ?? "";
    if (!isMissingRestaurantReviewStatsRpc(msg)) {
      return { averageRating: 0, totalCount: 0, error: rpcResult.error };
    }
  }

  const { data: ratingRows, error: rowsError } = await supabase
    .from("restaurant_details")
    .select("rating")
    .eq("restaurant_id", restaurantId);

  if (rowsError) {
    return { averageRating: 0, totalCount: 0, error: rowsError };
  }

  const list = ratingRows ?? [];
  const totalCount = list.length;
  const averageRating =
    totalCount > 0
      ? Number(
          (
            list.reduce(
              (acc: number, row: { rating: number }) => acc + Number(row.rating ?? 0),
              0,
            ) / totalCount
          ).toFixed(1),
        )
      : 0;

  return { averageRating, totalCount, error: null as null };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const params = await context.params;
    const restaurantId = Number(params.id);
    if (!Number.isFinite(restaurantId) || restaurantId <= 0) {
      return NextResponse.json({ message: "잘못된 식당 ID입니다." }, { status: 400 });
    }

    const url = new URL(request.url);
    const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
    const from = (page - 1) * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;

    const supabase = getSupabaseAdminClient() as any;
    const sessionToken = readCookie(request.headers.get("cookie") ?? "", SESSION_COOKIE_NAME);
    const session = parseSessionToken(sessionToken);

    const [meResult, discountsResult, pageDetailsResult, statsOutcome] = await Promise.all([
      session
        ? supabase.from("members").select("id").eq("username", session.username).maybeSingle()
        : Promise.resolve({ data: null, error: null }),
      supabase
        .from("restaurant_discounts")
        .select("id, discount_info, created_at, created_by_member_id")
        .eq("restaurant_id", restaurantId)
        .order("created_at", { ascending: false }),
      supabase
        .from("restaurant_details")
        .select("id, one_line_review, created_by_member_id, created_at, rating")
        .eq("restaurant_id", restaurantId)
        .order("created_at", { ascending: false })
        .range(from, to),
      fetchRestaurantReviewStats(supabase, restaurantId),
    ]);

    const currentMemberId =
      session && meResult.data ? (meResult.data as { id: number }).id : null;
    if (session && meResult.error) {
      return NextResponse.json(
        { message: `사용자 조회 실패: ${meResult.error.message}` },
        { status: 500 },
      );
    }

    if (statsOutcome.error) {
      return NextResponse.json(
        { message: `상세 통계 조회 실패: ${statsOutcome.error.message}` },
        { status: 500 },
      );
    }

    const { averageRating, totalCount } = statsOutcome;
    const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

    if (discountsResult.error) {
      return NextResponse.json(
        { message: `할인정보 조회 실패: ${discountsResult.error.message}` },
        { status: 500 },
      );
    }

    if (pageDetailsResult.error) {
      return NextResponse.json(
        { message: `리뷰 목록 조회 실패: ${pageDetailsResult.error.message}` },
        { status: 500 },
      );
    }

    const discountRows = discountsResult.data ?? [];
    const pageDetails = pageDetailsResult.data ?? [];

    const memberIdsForNicknames = [
      ...new Set([
        ...discountRows.map((row: { created_by_member_id: number }) => row.created_by_member_id),
        ...pageDetails.map((row: { created_by_member_id: number }) => row.created_by_member_id),
      ]),
    ];

    let nicknameMap = new Map<number, string>();
    if (memberIdsForNicknames.length > 0) {
      const { data: members, error: membersError } = await supabase
        .from("members")
        .select("id, nickname")
        .in("id", memberIdsForNicknames);

      if (membersError) {
        return NextResponse.json(
          { message: `작성자 조회 실패: ${membersError.message}` },
          { status: 500 },
        );
      }

      nicknameMap = new Map(
        (members ?? []).map((member: { id: number; nickname: string }) => [member.id, member.nickname]),
      );
    }

    const discountHistory: DiscountHistoryItem[] = discountRows.map(
      (row: {
        id: number;
        discount_info: string;
        created_at: string;
        created_by_member_id: number;
      }) => ({
        id: row.id,
        discountInfo: row.discount_info,
        createdAt: row.created_at,
        nickname: nicknameMap.get(row.created_by_member_id) ?? "익명",
      }),
    );

    const discountInfoSummary = discountHistory[0]?.discountInfo ?? "할인정보 없음";

    const reviews = pageDetails.map(
      (row: {
        id: number;
        one_line_review: string;
        created_by_member_id: number;
        rating: number;
        created_at: string;
      }) => ({
        id: row.id,
        nickname: nicknameMap.get(row.created_by_member_id) ?? "익명",
        review: row.one_line_review,
        rating: Math.round(Number(row.rating ?? 0)),
        createdAt: row.created_at,
        canEdit: currentMemberId !== null && row.created_by_member_id === currentMemberId,
      }),
    );

    return NextResponse.json({
      averageRating,
      discountInfoSummary,
      discountHistory: discountHistory.slice(0, 10),
      hasMoreDiscountHistory: discountHistory.length > 10,
      reviews,
      pagination: {
        page,
        pageSize: PAGE_SIZE,
        totalCount,
        totalPages,
      },
    });
  } catch {
    return NextResponse.json({ message: "리뷰 조회 중 오류가 발생했습니다." }, { status: 500 });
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

    const cookieHeader = request.headers.get("cookie") ?? "";
    const sessionToken = readCookie(cookieHeader, SESSION_COOKIE_NAME);
    const session = parseSessionToken(sessionToken);
    if (!session) {
      return NextResponse.json({ message: "로그인 후 작성 가능합니다." }, { status: 401 });
    }

    const body = (await request.json()) as CreateReviewBody;
    const rating = Math.round(Math.max(0, Math.min(5, Number(body.rating) || 0)));
    const review = body.review?.trim() ?? "";
    const discountInfo = body.discountInfo?.trim() ?? "";

    if (!review) {
      return NextResponse.json({ message: "한줄평을 입력해주세요." }, { status: 400 });
    }

    const supabase = getSupabaseAdminClient() as any;
    const { data: member, error: memberError } = await supabase
      .from("members")
      .select("id")
      .eq("username", session.username)
      .maybeSingle();

    if (memberError || !member) {
      return NextResponse.json({ message: "사용자 정보를 찾을 수 없습니다." }, { status: 401 });
    }

    const { error: insertError } = await supabase.from("restaurant_details").insert({
      restaurant_id: restaurantId,
      rating,
      one_line_review: review,
      discount_info: "할인 정보 없음",
      created_by_member_id: member.id,
    });

    if (insertError) {
      return NextResponse.json(
        { message: `한줄평 저장 실패: ${insertError.message}` },
        { status: 500 },
      );
    }

    if (discountInfo) {
      const { error: discountError } = await supabase.from("restaurant_discounts").insert({
        restaurant_id: restaurantId,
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

    return NextResponse.json({ message: "내 평점/한줄평이 저장되었습니다." });
  } catch {
    return NextResponse.json({ message: "저장 처리 중 오류가 발생했습니다." }, { status: 500 });
  }
}
