import { readFileSync } from "node:fs";

/** Vendor key shapes (the strong half of Apiway's lib/code-apps/secret-detect.ts — no generic hex or JWT, they hit lockfiles). */
const PATTERNS = [
  { re: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/, label: "Telegram bot token" },
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}/, label: "Anthropic key" },
  { re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/, label: "Stripe live key" },
  { re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/, label: "OpenAI key" },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/, label: "Google API key" },
  { re: /\b(?:ghp|gho|ghs)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{40,}/, label: "GitHub token" },
  { re: /\bxox[bpas]-[A-Za-z0-9-]{10,}/, label: "Slack token" },
  { re: /\bAKIA[0-9A-Z]{16}\b/, label: "AWS access key" },
];
const SKIP = /(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb)$|\.(?:png|jpe?g|gif|webp|avif|ico|svg|woff2?|ttf|otf|mp4|webm|mp3|pdf|zip|gz|wasm|glb)$/i;
const MAX_BYTES = 1024 * 1024;

export function findSecretIn(text) {
  for (const p of PATTERNS) if (p.re.test(text)) return p.label;
  return null;
}

/** Files of the archive list that carry a key in code: [{ file, label }]. */
export function scanForSecrets(files) {
  const found = [];
  for (const f of files) {
    if (f.type !== "file" || f.size > MAX_BYTES || SKIP.test(f.rel)) continue;
    const label = findSecretIn(readFileSync(f.abs, "utf8"));
    if (label) found.push({ file: f.rel, label });
  }
  return found;
}
