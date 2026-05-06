import { createHmac, timingSafeEqual } from "crypto";

export const SESSION_COOKIE_NAME = "camatji_session";
const ONE_HOUR_SECONDS = 60 * 60;

type SessionPayload = {
  username: string;
  nickname: string;
  roleCode: string;
  exp: number;
};

function getSessionSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error("JWT_SECRET is not configured.");
  }
  return secret;
}

function encodeBase64Url(input: string) {
  return Buffer.from(input, "utf8").toString("base64url");
}

function decodeBase64Url(input: string) {
  return Buffer.from(input, "base64url").toString("utf8");
}

function sign(unsignedToken: string) {
  return createHmac("sha256", getSessionSecret()).update(unsignedToken).digest("base64url");
}

export function createSessionToken(username: string, nickname: string, roleCode: string) {
  const payload: SessionPayload = {
    username,
    nickname,
    roleCode,
    exp: Math.floor(Date.now() / 1000) + ONE_HOUR_SECONDS,
  };
  const payloadEncoded = encodeBase64Url(JSON.stringify(payload));
  const signature = sign(payloadEncoded);
  return `${payloadEncoded}.${signature}`;
}

export function parseSessionToken(token: string | undefined): SessionPayload | null {
  if (!token) {
    return null;
  }
  const [payloadEncoded, signature] = token.split(".");
  if (!payloadEncoded || !signature) {
    return null;
  }

  const expectedSignature = sign(payloadEncoded);
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSignature))) {
    return null;
  }

  try {
    const payload = JSON.parse(decodeBase64Url(payloadEncoded)) as SessionPayload;
    if (!payload.exp || payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    if (!payload.username || !payload.nickname || !payload.roleCode) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function getSessionMaxAgeSeconds() {
  return ONE_HOUR_SECONDS;
}
