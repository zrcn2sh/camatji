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
    let currentMemberId: number | null = null;
    if (session) {
      const { data: me } = await supabase
        .from("members")
        .select("id")
        .eq("username", session.username)
        .maybeSingle();
      currentMemberId = me?.id ?? null;
    }

    const { data: allDetails, error: allDetailsError } = await supabase
      .from("restaurant_details")
      .select("id, rating, created_at")
      .eq("restaurant_id", restaurantId);

    if (allDetailsError) {
      return NextResponse.json(
        { message: `상세 통계 조회 실패: ${allDetailsError.message}` },
        { status: 500 },
      );
    }

    const detailRows = allDetails ?? [];
    const totalCount = detailRows.length;
    const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
    const averageRating =
      totalCount > 0
        ? Number(
            (detailRows.reduce((acc: number, row: { rating: number }) => acc + Number(row.rating), 0) /
              totalCount).toFixed(1),
          )
        : 0;
    const { data: discountRows, error: discountsError } = await supabase
      .from("restaurant_discounts")
      .select("id, discount_info, created_at, created_by_member_id")
      .eq("restaurant_id", restaurantId)
      .order("created_at", { ascending: false });

    if (discountsError) {
      return NextResponse.json(
        { message: `할인정보 조회 실패: ${discountsError.message}` },
        { status: 500 },
      );
    }

    const discountMemberIds = [
      ...new Set(
        (discountRows ?? []).map((row: { created_by_member_id: number }) => row.created_by_member_id),
      ),
    ];

    let discountNicknameMap = new Map<number, string>();
    if (discountMemberIds.length > 0) {
      const { data: discountMembers, error: discountMembersError } = await supabase
        .from("members")
        .select("id, nickname")
        .in("id", discountMemberIds);
      if (discountMembersError) {
        return NextResponse.json(
          { message: `할인정보 작성자 조회 실패: ${discountMembersError.message}` },
          { status: 500 },
        );
      }
      discountNicknameMap = new Map(
        (discountMembers ?? []).map((member: { id: number; nickname: string }) => [
          member.id,
          member.nickname,
        ]),
      );
    }

    const discountHistory: DiscountHistoryItem[] = (discountRows ?? []).map(
      (row: {
        id: number;
        discount_info: string;
        created_at: string;
        created_by_member_id: number;
      }) => ({
        id: row.id,
        discountInfo: row.discount_info,
        createdAt: row.created_at,
        nickname: discountNicknameMap.get(row.created_by_member_id) ?? "익명",
      }),
    );

    const discountInfoSummary = discountHistory[0]?.discountInfo ?? "할인정보 없음";

    const { data: pageDetails, error: pageDetailsError } = await supabase
      .from("restaurant_details")
      .select("id, one_line_review, created_by_member_id, created_at, rating")
      .eq("restaurant_id", restaurantId)
      .order("created_at", { ascending: false })
      .range(from, to);

    if (pageDetailsError) {
      return NextResponse.json(
        { message: `리뷰 목록 조회 실패: ${pageDetailsError.message}` },
        { status: 500 },
      );
    }

    const memberIds = [...new Set((pageDetails ?? []).map((row: { created_by_member_id: number }) => row.created_by_member_id))];
    let nicknameMap = new Map<number, string>();
    if (memberIds.length > 0) {
      const { data: members, error: membersError } = await supabase
        .from("members")
        .select("id, nickname")
        .in("id", memberIds);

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

    const reviews = (pageDetails ?? []).map(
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
