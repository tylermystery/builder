import crypto from "node:crypto";
import jwt from "jsonwebtoken";

export { decryptSecret, encryptSecret } from "./secret-box.mjs";

function signingSecret() {
  const secret =
    process.env.CRM_SIGNING_SECRET || process.env.JWT_SECRET || process.env.CRM_TOKEN_ENCRYPTION_KEY;
  if (!secret) throw new Error("CRM signing is not configured");
  return secret;
}

export function signCrmToken(
  payload: Record<string, unknown>,
  expiresIn: jwt.SignOptions["expiresIn"] = "15m",
) {
  return jwt.sign(payload, signingSecret(), { expiresIn });
}

export function verifyCrmToken<T extends object>(token: string) {
  return jwt.verify(token, signingSecret()) as T;
}

export function hashValue(value: string) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function timingSafeEqual(value: string, expected: string) {
  const left = Buffer.from(value);
  const right = Buffer.from(expected);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
