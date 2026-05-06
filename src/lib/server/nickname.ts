import { getSupabaseAdminClient } from "./supabaseAdmin";

const NICKNAME_REGEX = /^[가-힣]{4,6}$/;

function normalizeNickname(raw: string) {
  return raw.replace(/[^가-힣]/g, "").slice(0, 6);
}

async function requestGeminiNicknameCandidates() {
  const geminiApiKey = process.env.GEMINI_API_KEY;
  if (!geminiApiKey) {
    throw new Error("GEMINI_API_KEY is not configured.");
  }

  const endpoint =
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent";
  const prompt = [
    "한국어 닉네임 12개를 만들어줘.",
    "조건:",
    "1) 반드시 'OO한XX' 형태로 만들 것 (예: 고독한미식가, 진지한먹보, 엉뚱한국밥러)",
    "2) 전체 길이 4~6자",
    "3) 한글만 사용",
    "4) 약간 코믹하고 귀여운 분위기",
    "5) 동일 단어 반복 금지",
    "6) 줄바꿈으로만 반환, 설명 금지",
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
        temperature: 0.8,
        maxOutputTokens: 200,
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
  return text
    .split("\n")
    .map((line) => normalizeNickname(line.trim()))
    .filter((line) => NICKNAME_REGEX.test(line));
}

export async function suggestUniqueNicknames(limit = 8) {
  const supabase = getSupabaseAdminClient() as any;
  const collected = new Set<string>();

  for (let attempt = 0; attempt < 3 && collected.size < limit; attempt += 1) {
    const candidates = await requestGeminiNicknameCandidates();
    if (candidates.length === 0) {
      continue;
    }

    const deduped = [...new Set(candidates)];
    const { data: existingRows, error } = await supabase
      .from("members")
      .select("nickname")
      .in("nickname", deduped);

    if (error) {
      throw new Error(error.message);
    }

    const existingSet = new Set(
      (existingRows ?? []).map((row: { nickname: string }) => row.nickname),
    );
    deduped
      .filter((name) => !existingSet.has(name))
      .forEach((name) => {
        if (collected.size < limit) {
          collected.add(name);
        }
      });
  }

  return [...collected];
}
