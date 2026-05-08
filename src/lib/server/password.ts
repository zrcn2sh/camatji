import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "crypto";
import { promisify } from "util";

const scrypt = promisify(scryptCallback);

const KEY_LENGTH = 64;

function normalizePasswordInput(value: string) {
  // Ensure Korean composition/decomposition variants compare consistently.
  return value.normalize("NFC");
}

function buildVerifyCandidates(value: string) {
  const candidates = [value, value.normalize("NFC"), value.normalize("NFD")];
  return Array.from(new Set(candidates));
}

export async function hashPassword(plainPassword: string) {
  const normalizedPassword = normalizePasswordInput(plainPassword);
  const salt = randomBytes(16).toString("hex");
  const derivedKey = (await scrypt(normalizedPassword, salt, KEY_LENGTH)) as Buffer;
  return `${salt}:${derivedKey.toString("hex")}`;
}

export async function verifyPassword(plainPassword: string, storedPasswordHash: string) {
  const [salt, key] = storedPasswordHash.split(":");
  if (!salt || !key) {
    return false;
  }

  const keyBuffer = Buffer.from(key, "hex");
  const verifyCandidates = buildVerifyCandidates(plainPassword);
  for (const candidate of verifyCandidates) {
    const derivedKey = (await scrypt(candidate, salt, keyBuffer.length)) as Buffer;
    if (timingSafeEqual(keyBuffer, derivedKey)) {
      return true;
    }
  }
  return false;
}
