import { NextResponse } from "next/server";

import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type Period = "weekly" | "monthly";

function formatDateLabel(value: Date) {
  const y = value.getFullYear();
  const m = String(value.getMonth() + 1).padStart(2, "0");
  const d = String(value.getDate()).padStart(2, "0");
  return `${y}.${m}.${d}`;
}

function resolveRange(period: Period, shift: number) {
  const now = new Date();
  const base = new Date(now);
  if (period === "weekly") {
    const day = base.getDay();
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const start = new Date(base);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() + diffToMonday + shift * 7);
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    return {
      start,
      end,
      label: `${formatDateLabel(start)} ~ ${formatDateLabel(new Date(end.getTime() - 1))}`,
    };
  } else {
    const start = new Date(base.getFullYear(), base.getMonth() + shift, 1, 0, 0, 0, 0);
    const end = new Date(base.getFullYear(), base.getMonth() + shift + 1, 1, 0, 0, 0, 0);
    return {
      start,
      end,
      label: `${start.getFullYear()}년 ${start.getMonth() + 1}월`,
    };
  }
}

function buildTopRows(countByMemberId: Map<number, number>, nicknameByMemberId: Map<number, string>) {
  return [...countByMemberId.entries()]
    .map(([memberId, count]) => ({
      memberId,
      nickname: nicknameByMemberId.get(memberId) ?? `회원#${memberId}`,
      count,
    }))
    .sort((a, b) => {
      if (b.count !== a.count) {
        return b.count - a.count;
      }
      return a.nickname.localeCompare(b.nickname, "ko");
    })
    .slice(0, 10)
    .map((row, index) => ({
      rank: index + 1,
      nickname: row.nickname,
      count: row.count,
    }));
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const period = (url.searchParams.get("period") === "monthly" ? "monthly" : "weekly") as Period;
    const shift = Number(url.searchParams.get("shift") ?? "0");
    const safeShift = Number.isFinite(shift) ? Math.max(-52, Math.min(52, Math.trunc(shift))) : 0;
    const range = resolveRange(period, safeShift);

    const supabase = getSupabaseAdminClient() as any;
    const [restaurantsResult, reviewsResult] = await Promise.all([
      supabase
        .from("restaurants")
        .select("created_by_member_id, created_at")
        .gte("created_at", range.start.toISOString())
        .lt("created_at", range.end.toISOString()),
      supabase
        .from("restaurant_details")
        .select("created_by_member_id, created_at")
        .gte("created_at", range.start.toISOString())
        .lt("created_at", range.end.toISOString()),
    ]);

    if (restaurantsResult.error) {
      return NextResponse.json(
        { message: `식당 등록 통계 조회 실패: ${restaurantsResult.error.message}` },
        { status: 500 },
      );
    }
    if (reviewsResult.error) {
      return NextResponse.json(
        { message: `한줄평 통계 조회 실패: ${reviewsResult.error.message}` },
        { status: 500 },
      );
    }

    const restaurantRows = (restaurantsResult.data ?? []) as Array<{ created_by_member_id: number }>;
    const reviewRows = (reviewsResult.data ?? []) as Array<{ created_by_member_id: number }>;

    const registerCountByMemberId = new Map<number, number>();
    const reviewCountByMemberId = new Map<number, number>();
    const memberIds = new Set<number>();

    for (const row of restaurantRows) {
      const memberId = Number(row.created_by_member_id);
      if (!Number.isFinite(memberId)) continue;
      memberIds.add(memberId);
      registerCountByMemberId.set(memberId, (registerCountByMemberId.get(memberId) ?? 0) + 1);
    }
    for (const row of reviewRows) {
      const memberId = Number(row.created_by_member_id);
      if (!Number.isFinite(memberId)) continue;
      memberIds.add(memberId);
      reviewCountByMemberId.set(memberId, (reviewCountByMemberId.get(memberId) ?? 0) + 1);
    }

    let nicknameByMemberId = new Map<number, string>();
    if (memberIds.size > 0) {
      const { data: members, error: membersError } = await supabase
        .from("members")
        .select("id, nickname")
        .in("id", [...memberIds]);
      if (membersError) {
        return NextResponse.json(
          { message: `사용자 통계 조회 실패: ${membersError.message}` },
          { status: 500 },
        );
      }
      nicknameByMemberId = new Map(
        (members ?? []).map((row: { id: number; nickname: string }) => [row.id, row.nickname]),
      );
    }

    return NextResponse.json({
      period,
      shift: safeShift,
      periodLabel: range.label,
      registeredTop: buildTopRows(registerCountByMemberId, nicknameByMemberId),
      reviewTop: buildTopRows(reviewCountByMemberId, nicknameByMemberId),
    });
  } catch {
    return NextResponse.json({ message: "통계 조회 중 오류가 발생했습니다." }, { status: 500 });
  }
}
