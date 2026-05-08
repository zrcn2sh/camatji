import { NextResponse } from "next/server";

import { getSupabaseAdminClient } from "@/lib/server/supabaseAdmin";

type RestaurantRow = {
  id: number;
  name: string;
  category: string;
  main_menu: string | null;
  latitude: number;
  longitude: number;
  base_distance_km: number | null;
};

type RecommendBody = {
  query?: string;
  limit?: number;
  baseLat?: number;
  baseLng?: number;
  baseLabel?: string;
};

type GeminiRecommendResult = {
  recommended_ids: number[];
  reasons: string[];
};

type ScoredRestaurant = RestaurantRow & {
  score: number;
  rating: number;
  distanceFromBaseKm: number;
};

function normalize(value: string) {
  return value.toLowerCase().normalize("NFC");
}

function includesAny(text: string, keywords: string[]) {
  return keywords.some((keyword) => text.includes(keyword));
}

function deterministicHash(input: string) {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash * 31 + input.charCodeAt(i)) >>> 0;
  }
  return hash;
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

function toPublicRestaurant(item: RestaurantRow & { distanceFromBaseKm?: number; rating?: number }) {
  const distanceKm =
    typeof item.distanceFromBaseKm === "number" && Number.isFinite(item.distanceFromBaseKm)
      ? item.distanceFromBaseKm
      : item.base_distance_km === null || item.base_distance_km === undefined
        ? null
        : Number(item.base_distance_km);
  return {
    id: item.id,
    name: item.name,
    category: item.category,
    mainMenu: item.main_menu ?? "",
    lat: Number(item.latitude),
    lng: Number(item.longitude),
    baseDistanceKm: distanceKm === null ? null : Number(distanceKm.toFixed(3)),
    distance: distanceKm === null ? "거리 정보 없음" : `${distanceKm.toFixed(1)}km`,
    rating: typeof item.rating === "number" ? Number(item.rating.toFixed(1)) : undefined,
  };
}

function tryParseGeminiJson(rawText: string): GeminiRecommendResult | null {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return null;
  }

  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const target = fencedMatch?.[1] ?? trimmed;
  try {
    const parsed = JSON.parse(target) as GeminiRecommendResult;
    if (!Array.isArray(parsed.recommended_ids) || !Array.isArray(parsed.reasons)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sanitizeReasonsWithoutRestaurantNames(reasons: string[], restaurants: RestaurantRow[]) {
  if (!reasons.length) {
    return [];
  }
  const names = restaurants
    .map((item) => item.name.trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);

  return reasons
    .map((line) => {
      let sanitized = line;
      for (const name of names) {
        sanitized = sanitized.replace(new RegExp(escapeRegExp(name), "gi"), "해당 식당");
      }
      return sanitized;
    })
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3);
}

async function requestGeminiRecommendation(params: {
  query: string;
  limit: number;
  baseLabel: string;
  restaurants: ScoredRestaurant[];
}) {
  const geminiApiKey = process.env.GEMINI_API_KEY;
  if (!geminiApiKey) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  const endpoint =
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent";
  const compactCandidates = params.restaurants.slice(0, 120).map((item) => ({
    id: item.id,
    name: item.name,
    category: item.category,
    main_menu: item.main_menu ?? "",
    rating: Number(item.rating.toFixed(2)),
    distance_from_base_km: item.distanceFromBaseKm,
  }));

  const prompt = [
    "너는 한국 직장인 점심 추천 도우미야.",
    `사용자 입력: "${params.query}"`,
    "",
    "아래 후보 식당 목록에서 정확히 5곳을 골라 추천해.",
    `기준 위치는 "${params.baseLabel}"이며, 주변 식당 위주로 추천해.`,
    "추천 기준은 식당명, 식당 구분(category), 대표 메뉴(main_menu), 평점(rating), 기준 위치 거리(distance_from_base_km)를 함께 사용해.",
    "응답은 반드시 JSON만 반환해. 설명 문장/마크다운/코드블록 금지.",
    "",
    "JSON 형식:",
    "{",
    '  "recommended_ids": [숫자ID 5개],',
    '  "reasons": ["부드러운 한국어 문장", "부드러운 한국어 문장", "부드러운 한국어 문장"]',
    "}",
    "",
    "rules:",
    `- recommended_ids는 반드시 ${params.limit}개`,
    "- reasons는 최대 3개, 각 문장은 너무 길지 않게(약 1줄)",
    "- 이유 문체는 안내 문구처럼 부드럽고 친절하게",
    "- reasons에는 특정 식당명(고유명사)을 넣지 말고, 선정 기준 중심으로 작성",
    "",
    "후보 식당 JSON:",
    JSON.stringify(compactCandidates),
  ].join("\n");

  const response = await fetch(`${endpoint}?key=${geminiApiKey}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature: 0.6,
        maxOutputTokens: 700,
      },
    }),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Gemini API error ${response.status}: ${errorBody}`);
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string }>;
      };
    }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  return tryParseGeminiJson(text);
}

function buildReasonLines(params: {
  query: string;
  picks: Array<{ category: string; mainMenu: string; baseDistanceKm: number | null; rating?: number }>;
  preferNear: boolean;
}) {
  const { query, picks, preferNear } = params;
  if (picks.length === 0) {
    return ["입력하신 조건에 맞는 추천 식당을 찾지 못했습니다."];
  }
  const categoryCount = new Map<string, number>();
  picks.forEach((item) => {
    categoryCount.set(item.category, (categoryCount.get(item.category) ?? 0) + 1);
  });
  const topCategory = Array.from(categoryCount.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "기타";
  const menuSamples = picks
    .map((item) => item.mainMenu)
    .filter(Boolean)
    .slice(0, 2)
    .join(", ");
  const distances = picks
    .map((item) => item.baseDistanceKm)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const avgDistance =
    distances.length > 0
      ? `${(distances.reduce((sum, value) => sum + value, 0) / distances.length).toFixed(1)}km`
      : "거리 데이터 없음";
  const ratings = picks
    .map((item) => item.rating)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  const avgRating =
    ratings.length > 0
      ? (ratings.reduce((sum, value) => sum + value, 0) / ratings.length).toFixed(1)
      : "평점 데이터 없음";

  return [
    `입력해 주신 "${query}" 분위기에 맞춰 ${topCategory} 계열 식당을 먼저 골라봤어요.`,
    menuSamples
      ? `대표 메뉴 흐름(예: ${menuSamples})도 함께 살펴보면서 어울리는 곳을 추렸어요.`
      : "식당명과 대표 메뉴의 결을 함께 보면서 잘 맞는 후보를 정리했어요.",
    preferNear
      ? `가까운 곳을 우선으로 반영했고, 평균 직선거리는 ${avgDistance}, 평균 평점은 ${avgRating}예요.`
      : `거리와 평점을 함께 고려해 정리했고, 평균 직선거리는 ${avgDistance}, 평균 평점은 ${avgRating}예요.`,
  ];
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as RecommendBody;
    const query = body.query?.trim() ?? "";
    const limit = Math.max(1, Math.min(10, Number(body.limit) || 5));
    const baseLat = Number(body.baseLat);
    const baseLng = Number(body.baseLng);
    const baseLabel = body.baseLabel?.trim() || "선택 기준 위치";
    if (!query) {
      return NextResponse.json({ message: "추천 검색 문장을 입력해주세요." }, { status: 400 });
    }
    if (!Number.isFinite(baseLat) || !Number.isFinite(baseLng)) {
      return NextResponse.json({ message: "기준 위치 좌표가 올바르지 않습니다." }, { status: 400 });
    }

    const q = normalize(query);
    const preferNear = includesAny(q, ["가까", "근처", "주변", "도보", "거리"]);

    const supabase = getSupabaseAdminClient() as any;
    const { data: restaurants, error } = await supabase
      .from("restaurants")
      .select("id, name, category, main_menu, latitude, longitude, base_distance_km")
      .eq("is_hidden", false)
      .order("created_at", { ascending: false });
    if (error) {
      return NextResponse.json({ message: `추천 목록 조회 실패: ${error.message}` }, { status: 500 });
    }

    const list = (restaurants ?? []) as RestaurantRow[];
    if (list.length === 0) {
      return NextResponse.json({ restaurants: [], reasons: ["등록된 식당이 없어 추천을 생성할 수 없습니다."] });
    }

    const ids = list.map((item) => item.id);
    const { data: details, error: detailsError } = await supabase
      .from("restaurant_details")
      .select("restaurant_id, rating")
      .in("restaurant_id", ids);
    if (detailsError) {
      return NextResponse.json({ message: `평점 데이터 조회 실패: ${detailsError.message}` }, { status: 500 });
    }

    const ratingStats = new Map<number, { sum: number; count: number }>();
    (details ?? []).forEach((detail: { restaurant_id: number; rating: number }) => {
      const prev = ratingStats.get(detail.restaurant_id);
      if (!prev) {
        ratingStats.set(detail.restaurant_id, {
          sum: Number(detail.rating) || 0,
          count: 1,
        });
      } else {
        prev.sum += Number(detail.rating) || 0;
        prev.count += 1;
      }
    });

    const queryTokens = q.split(/\s+/).filter(Boolean);
    const scored: ScoredRestaurant[] = list.map((item) => {
      const name = normalize(item.name);
      const category = normalize(item.category ?? "");
      const menu = normalize(item.main_menu ?? "");
      const stat = ratingStats.get(item.id);
      const rating = stat && stat.count > 0 ? stat.sum / stat.count : 0;
      const distanceFromBaseKm = calculateStraightDistanceKm(
        baseLat,
        baseLng,
        Number(item.latitude),
        Number(item.longitude),
      );
      let score = 0;
      for (const token of queryTokens) {
        if (name.includes(token)) score += 4;
        else if (category.includes(token)) score += 3;
        else if (menu.includes(token)) score += 2;
      }
      if (preferNear) {
        score += Math.max(0, 5 - distanceFromBaseKm * 0.9);
      } else {
        score += Math.max(0, 2 - distanceFromBaseKm * 0.25);
      }
      score += Math.max(0, rating - 2.5) * 1.4;
      return { ...item, score, rating, distanceFromBaseKm };
    });

    scored.sort((a, b) => b.score - a.score);
    const fallbackPicked = scored.slice(0, limit);

    let picked = fallbackPicked;
    let reasons = buildReasonLines({
      query,
      picks: fallbackPicked.map((item) => ({
        category: item.category,
        mainMenu: item.main_menu ?? "",
        baseDistanceKm: item.distanceFromBaseKm,
        rating: item.rating,
      })),
      preferNear,
    });

    try {
      const gemini = await requestGeminiRecommendation({
        query,
        limit,
        baseLabel,
        restaurants: scored,
      });
      if (gemini?.recommended_ids?.length) {
        const rankedById = new Map(scored.map((item) => [item.id, item]));
        const fromGemini = gemini.recommended_ids
          .map((id) => rankedById.get(Number(id)))
          .filter((item): item is ScoredRestaurant => Boolean(item));
        if (fromGemini.length > 0) {
          const deduped = new Map<number, ScoredRestaurant>();
          fromGemini.forEach((item) => {
            if (!deduped.has(item.id)) {
              deduped.set(item.id, item);
            }
          });
          if (deduped.size < limit) {
            for (const item of fallbackPicked) {
              if (!deduped.has(item.id)) {
                deduped.set(item.id, item);
              }
              if (deduped.size >= limit) {
                break;
              }
            }
          }
          picked = Array.from(deduped.values()).slice(0, limit);
        }
      }
      if (gemini?.reasons?.length) {
        const sanitizedReasons = sanitizeReasonsWithoutRestaurantNames(gemini.reasons, list);
        if (sanitizedReasons.length > 0) {
          reasons = sanitizedReasons;
        }
      }
    } catch {
      // Gemini 실패 시 기존 규칙 기반 추천 결과를 그대로 사용합니다.
    }

    return NextResponse.json({
      restaurants: picked.map(toPublicRestaurant),
      reasons,
    });
  } catch {
    return NextResponse.json({ message: "추천 검색 처리에 실패했습니다." }, { status: 500 });
  }
}
