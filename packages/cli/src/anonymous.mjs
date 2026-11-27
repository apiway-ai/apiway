import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Server limits mirrored here so the CLI refuses before it uploads (Apiway re-checks them). */
export const ANON_ARCHIVE_MAX_BYTES = 100 * 1024 * 1024;

export function anonymousPath(home = homedir()) {
  return join(home, ".apiway", "anonymous.json");
}

/** Secret tokens of apps made without an account, per Apiway address and slug — kept out of apiway.json, which gets committed. */
export function loadTokens(path = anonymousPath()) {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) ?? {};
  } catch {
    return {};
  }
}

export function tokenFor(base, slug, path = anonymousPath()) {
  return loadTokens(path)[base]?.[slug] ?? null;
}

export function saveToken(base, slug, entry, path = anonymousPath()) {
  const all = loadTokens(path);
  all[base] = { ...(all[base] ?? {}), [slug]: entry };
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
  chmodSync(path, 0o600);
}

/**
 * The deploy's tool calls, answered by Apiway's endpoint for apps without an account (/api/cli/anonymous) instead of
 * MCP. Same shape as callTool: { text, data, isError }.
 */
export function anonymousCaller({ fetchImpl = fetch, path = anonymousPath() } = {}) {
  return async (base, name, args) => {
    const post = async (body) => {
      const res = await fetchImpl(`${base}/api/cli/anonymous`, { method: "POST", headers: { "content-type": "application/json", "user-agent": "apiway-cli/0.2" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      // 404 on a token action: the app was claimed (or expired) — the caller switches to the person's own sign-in.
      if (!res.ok) return { text: data.error || `Apiway answered HTTP ${res.status}.`, data, isError: true, gone: res.status === 404 && body.action !== "create" };
      return { text: data.message || "", data, isError: data.status === "failed" };
    };
    const token = () => tokenFor(base, args.slug, path)?.token ?? null;
    if (name === "create_code_app") {
      const r = await post({ action: "create", name: args.name });
      if (!r.isError) saveToken(base, r.data.slug, { token: r.data.token, claim_url: r.data.claim_url, expires_at: r.data.expires_at }, path);
      return r;
    }
    if (name === "start_preview_update") return post({ action: "upload", token: token() });
    if (name === "finish_preview_update" || name === "get_preview_update_status") {
      return post({ action: "status", token: token(), update_id: args.update_id });
    }
    if (name === "set_code_app_env") {
      const r = await post({ action: "env", token: token(), vars: args.vars });
      return r.isError ? r : { ...r, text: `Saved: ${(r.data.saved ?? Object.keys(args.vars)).join(", ")}. The app restarts with them.` };
    }
    return { text: `Without an account the CLI only deploys and saves secrets. Claim the app first (the claim link), then sign in: npx -y @apiway/cli login`, data: {}, isError: true };
  };
}
