import { randomBytes, scrypt, timingSafeEqual } from "crypto";

const SALT_LEN = 16;
const KEY_LEN = 64;
const N = 16384;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LEN);
  const key = await new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, KEY_LEN, { N }, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey as Buffer);
    });
  });
  return `scrypt$${N}$${salt.toString("hex")}$${key.toString("hex")}`;
}

export async function verifyPassword(
  stored: string | undefined,
  input: string,
): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "scrypt") return false;
  const cost = Number(parts[1]);
  const salt = Buffer.from(parts[2], "hex");
  const expectedKey = Buffer.from(parts[3], "hex");
  const actualKey = await new Promise<Buffer>((resolve, reject) => {
    scrypt(input, salt, KEY_LEN, { N: cost }, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey as Buffer);
    });
  });
  if (expectedKey.length !== actualKey.length) return false;
  try {
    return timingSafeEqual(expectedKey, actualKey);
  } catch {
    return false;
  }
}
