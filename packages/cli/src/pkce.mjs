import { createHash, randomBytes } from "node:crypto";

/** RFC 7636 S256: a 43-char verifier and its base64url SHA-256 challenge. */
export function makePkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: challengeOf(verifier), method: "S256" };
}

export function challengeOf(verifier) {
  return createHash("sha256").update(verifier).digest("base64url");
}
