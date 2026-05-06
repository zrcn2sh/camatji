import { NextResponse } from "next/server";

import { suggestUniqueNicknames } from "@/lib/server/nickname";

export async function POST() {
  try {
    const suggestions = await suggestUniqueNicknames(8);
    return NextResponse.json({ suggestions });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    return NextResponse.json(
      { message: `닉네임 추천에 실패했습니다. (${message})` },
      { status: 500 },
    );
  }
}
