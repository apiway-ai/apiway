import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_BASE = "https://apiway.ai";

export function baseUrl(env = process.env) {
  return (env.APIWAY_URL || DEFAULT_BASE).replace(/\/+$/, "");
}

export function credentialsPath(home = homedir()) {
  return join(home, ".apiway", "credentials.json");
}

/** All saved sign-ins, one per Apiway address (APIWAY_URL lets a developer keep a local one beside production). */
export function loadAll(path = credentialsPath()) {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) ?? {};
  } catch {
    return {};
  }
}

export function load(base, path = credentialsPath()) {
  return loadAll(path)[base] ?? null;
}

export function save(base, entry, path = credentialsPath()) {
  const all = loadAll(path);
  if (entry) all[base] = entry;
  else delete all[base];
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}

export class NotSignedIn extends Error {
  constructor(message = "Not signed in. Run `npx -y @apiway/cli login`, set APIWAY_TOKEN, or deploy without an account: npx -y @apiway/cli deploy --anonymous") {
    super(message);
  }
}

/** A refresh token rotates: the new pair is saved before the old one is used anywhere else. */
export async function refresh(base, entry, { fetchImpl = fetch, path = credentialsPath() } = {}) {
  if (!entry?.refresh_token || !entry.client_id) throw new NotSignedIn();
  const res = await fetchImpl(`${base}/api/mcp/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: entry.refresh_token, client_id: entry.client_id }).toString(),
  });
  if (!res.ok) {
    save(base, { client_id: entry.client_id }, path);
    throw new NotSignedIn("The sign-in has expired. Run `npx -y @apiway/cli login` again.");
  }
  const t = await res.json();
  const next = storeTokens(entry.client_id, t);
  save(base, next, path);
  return next;
}

export function storeTokens(clientId, t, now = Date.now()) {
  return {
    client_id: clientId,
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    expires_at: now + (Number(t.expires_in) || 3600) * 1000,
  };
}

/** APIWAY_TOKEN wins (CI, sandboxes); otherwise the saved sign-in, refreshed a minute before it ends. */
export async function accessToken(base, { env = process.env, fetchImpl = fetch, path = credentialsPath(), now = Date.now(), force = false } = {}) {
  if (env.APIWAY_TOKEN) return env.APIWAY_TOKEN;
  const entry = load(base, path);
  if (!entry?.access_token) throw new NotSignedIn();
  if (!force && entry.expires_at - 60_000 > now) return entry.access_token;
  return (await refresh(base, entry, { fetchImpl, path })).access_token;
}
