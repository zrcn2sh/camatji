import { NextResponse } from "next/server";

import { parseSessionToken, SESSION_COOKIE_NAME } from "@/lib/server/session";
import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type CreateBranchBody = {
  label?: string;
  address?: string;
  latitude?: number;
  longitude?: number;
  markerType?: string;
};

function normalizeMarkerType(value: string | null | undefined): "home" | "factory" | "office" {
  if (value === "home" || value === "factory" || value === "office") {
    return value;
  }
  return "office";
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
    const { data, error } = await supabase
      .from("office_locations")
      .select("id, label, address, latitude, longitude, marker_type")
      .order("created_at", { ascending: true });

    if (error) {
      return NextResponse.json({ message: `지사 목록 조회 실패: ${error.message}` }, { status: 500 });
    }

    const branches = (data ?? []).map(
      (row: {
        id: number;
        label: string;
        address: string;
        latitude: number | null;
        longitude: number | null;
        marker_type: string;
      }) => ({
        id: row.id,
        label: row.label,
        address: row.address,
        lat: row.latitude !== null ? Number(row.latitude) : null,
        lng: row.longitude !== null ? Number(row.longitude) : null,
        markerType: normalizeMarkerType(row.marker_type),
      }),
    );

    return NextResponse.json({ branches });
  } catch {
    return NextResponse.json({ message: "지사 목록 조회에 실패했습니다." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const sessionToken = readCookie(request.headers.get("cookie") ?? "", SESSION_COOKIE_NAME);
    const session = parseSessionToken(sessionToken);
    if (!session) {
      return NextResponse.json({ message: "로그인 후 등록 가능합니다." }, { status: 401 });
    }

    const supabase = getSupabaseAdminClient() as any;
    const { data: member, error: memberError } = await supabase
      .from("members")
      .select("id, role_code")
      .eq("username", session.username)
      .maybeSingle();

    if (memberError || !member) {
      return NextResponse.json({ message: "사용자 정보를 찾을 수 없습니다." }, { status: 401 });
    }

    if (member.role_code !== "admin") {
      return NextResponse.json({ message: "관리자만 지사를 등록할 수 있습니다." }, { status: 403 });
    }

    const body = (await request.json()) as CreateBranchBody;
    const label = body.label?.trim() ?? "";
    const address = body.address?.trim() ?? "";
    const markerType = normalizeMarkerType(body.markerType?.trim());
    const lat = Number(body.latitude);
    const lng = Number(body.longitude);

    if (!label || !address) {
      return NextResponse.json({ message: "명칭과 주소를 입력해주세요." }, { status: 400 });
    }

    const { data: inserted, error: insertError } = await supabase
      .from("office_locations")
      .insert({
        label,
        address,
        latitude: Number.isFinite(lat) ? lat : null,
        longitude: Number.isFinite(lng) ? lng : null,
        marker_type: markerType,
        created_by_member_id: member.id,
      })
      .select("id, label, address, latitude, longitude, marker_type")
      .single();

    if (insertError || !inserted) {
      return NextResponse.json(
        { message: `지사 등록 실패: ${insertError?.message ?? "unknown error"}` },
        { status: 500 },
      );
    }

    return NextResponse.json({
      message: "지사가 등록되었습니다.",
      branch: {
        id: inserted.id,
        label: inserted.label,
        address: inserted.address,
        lat: inserted.latitude !== null ? Number(inserted.latitude) : null,
        lng: inserted.longitude !== null ? Number(inserted.longitude) : null,
        markerType: normalizeMarkerType(inserted.marker_type),
      },
    });
  } catch {
    return NextResponse.json({ message: "지사 등록 처리 중 오류가 발생했습니다." }, { status: 500 });
  }
}
