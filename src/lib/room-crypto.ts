import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
const PASSWORD_KEY_LENGTH = 64;
const ENCRYPTION_VERSION = "v1";

function getRoomEncryptionKey() {
  const secret = process.env.ROOM_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error("ROOM_SECRET must contain at least 32 characters.");
  }

  return createHash("sha256").update(secret, "utf8").digest();
}

export async function hashRoomPassword(password: string) {
  const salt = randomBytes(16);
  const derivedKey = (await scryptAsync(
    password,
    salt,
    PASSWORD_KEY_LENGTH,
  )) as Buffer;

  return [
    "scrypt",
    salt.toString("base64url"),
    derivedKey.toString("base64url"),
  ].join("$");
}

export async function verifyRoomPassword(password: string, encodedHash: string) {
  const [algorithm, encodedSalt, encodedKey] = encodedHash.split("$");

  if (algorithm !== "scrypt" || !encodedSalt || !encodedKey) {
    return false;
  }

  try {
    const salt = Buffer.from(encodedSalt, "base64url");
    const expectedKey = Buffer.from(encodedKey, "base64url");
    const actualKey = (await scryptAsync(
      password,
      salt,
      expectedKey.length,
    )) as Buffer;

    return (
      actualKey.length === expectedKey.length &&
      timingSafeEqual(actualKey, expectedKey)
    );
  } catch {
    return false;
  }
}

export function encryptRoomPassword(password: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getRoomEncryptionKey(), iv);
  const ciphertext = Buffer.concat([
    cipher.update(password, "utf8"),
    cipher.final(),
  ]);
  const authenticationTag = cipher.getAuthTag();

  return [
    ENCRYPTION_VERSION,
    iv.toString("base64url"),
    authenticationTag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decryptRoomPassword(encodedValue: string) {
  const [version, encodedIv, encodedTag, encodedCiphertext] =
    encodedValue.split(".");

  if (
    version !== ENCRYPTION_VERSION ||
    !encodedIv ||
    !encodedTag ||
    !encodedCiphertext
  ) {
    throw new Error("Stored room password has an invalid format.");
  }

  const decipher = createDecipheriv(
    "aes-256-gcm",
    getRoomEncryptionKey(),
    Buffer.from(encodedIv, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(encodedTag, "base64url"));

  return Buffer.concat([
    decipher.update(Buffer.from(encodedCiphertext, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export function createParticipantSession() {
  const token = randomBytes(32).toString("base64url");

  return {
    token,
    tokenHash: hashParticipantSessionToken(token),
  };
}

export function hashParticipantSessionToken(token: string) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
