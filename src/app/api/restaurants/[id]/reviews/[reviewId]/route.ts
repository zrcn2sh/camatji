import { NextResponse } from "next/server";

import { parseSessionToken, SESSION_COOKIE_NAME } from "@/lib/server/session";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type UpdateReviewBody = {
  rating?: number;
  review?: string;
  discountInfo?: string;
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

async function getCurrentMemberId(request: Request) {
  const token = readCookie(request.headers.get("cookie") ?? "", SESSION_COOKIE_NAME);
  const session = parseSessionToken(token);
  if (!session) {
    return null;
  }
  const supabase = getSupabaseAdminClient() as any;
  const { data: member } = await supabase
    .from("members")
    .select("id")
    .eq("username", session.username)
    .maybeSingle();
  return member?.id ?? null;
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string; reviewId: string }> },
) {
  try {
    const params = await context.params;
    const restaurantId = Number(params.id);
    const reviewId = Number(params.reviewId);
    if (!Number.isFinite(restaurantId) || !Number.isFinite(reviewId)) {
      return NextResponse.json({ message: "잘못된 요청입니다." }, { status: 400 });
    }

    const memberId = await getCurrentMemberId(request);
    if (!memberId) {
      return NextResponse.json({ message: "로그인 후 수정 가능합니다." }, { status: 401 });
    }

    const body = (await request.json()) as UpdateReviewBody;
    const rating = Math.round(Math.max(0, Math.min(5, Number(body.rating) || 0)));
    const review = body.review?.trim() ?? "";
    const discountInfo = body.discountInfo?.trim() ?? "";
    if (!review) {
      return NextResponse.json({ message: "한줄평을 입력해주세요." }, { status: 400 });
    }

    const supabase = getSupabaseAdminClient() as any;
    const { error } = await supabase
      .from("restaurant_details")
      .update({
        rating,
        one_line_review: review,
        discount_info: "할인 정보 없음",
      })
      .eq("id", reviewId)
      .eq("restaurant_id", restaurantId)
      .eq("created_by_member_id", memberId);

    if (error) {
      return NextResponse.json({ message: `수정 실패: ${error.message}` }, { status: 500 });
    }

    if (discountInfo) {
      const { error: discountError } = await supabase.from("restaurant_discounts").insert({
        restaurant_id: restaurantId,
        discount_info: discountInfo,
        created_by_member_id: memberId,
      });
      if (discountError) {
        return NextResponse.json(
          { message: `할인정보 저장 실패: ${discountError.message}` },
          { status: 500 },
        );
      }
    }
    return NextResponse.json({ message: "내 한줄평/평점을 수정했습니다." });
  } catch {
    return NextResponse.json({ message: "수정 처리 중 오류가 발생했습니다." }, { status: 500 });
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string; reviewId: string }> },
) {
  try {
    const params = await context.params;
    const restaurantId = Number(params.id);
    const reviewId = Number(params.reviewId);
    if (!Number.isFinite(restaurantId) || !Number.isFinite(reviewId)) {
      return NextResponse.json({ message: "잘못된 요청입니다." }, { status: 400 });
    }

    const memberId = await getCurrentMemberId(request);
    if (!memberId) {
      return NextResponse.json({ message: "로그인 후 삭제 가능합니다." }, { status: 401 });
    }

    const supabase = getSupabaseAdminClient() as any;
    const { error } = await supabase
      .from("restaurant_details")
      .delete()
      .eq("id", reviewId)
      .eq("restaurant_id", restaurantId)
      .eq("created_by_member_id", memberId);

    if (error) {
      return NextResponse.json({ message: `삭제 실패: ${error.message}` }, { status: 500 });
    }
    return NextResponse.json({ message: "내 한줄평/평점을 삭제했습니다." });
  } catch {
    return NextResponse.json({ message: "삭제 처리 중 오류가 발생했습니다." }, { status: 500 });
  }
}
