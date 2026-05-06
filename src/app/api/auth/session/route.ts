import { NextResponse } from "next/server";

import { parseSessionToken, SESSION_COOKIE_NAME } from "@/lib/server/session";

export async function GET(request: Request) {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const cookies = Object.fromEntries(
    cookieHeader
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [key, ...rest] = part.split("=");
        return [key, rest.join("=")];
      }),
  );

  const token = cookies[SESSION_COOKIE_NAME];
  const payload = parseSessionToken(token);
  if (!payload) {
    return NextResponse.json({ user: null }, { status: 401 });
  }

  return NextResponse.json({
    user: {
      username: payload.username,
      nickname: payload.nickname,
      roleCode: payload.roleCode,
    },
  });
}
