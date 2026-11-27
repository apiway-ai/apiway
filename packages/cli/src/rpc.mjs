import { accessToken, NotSignedIn } from "./credentials.mjs";

let nextId = 1;

/** One MCP tools/call over Streamable HTTP. Apiway's endpoint is stateless and answers JSON. */
export async function callTool(base, name, args, { fetchImpl = fetch, token, env = process.env, tokenOpts = {} } = {}) {
  const send = (bearer) =>
    fetchImpl(`${base}/api/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${bearer}`,
        "user-agent": "apiway-cli/0.2",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } }),
    });
  let bearer = token ?? (await accessToken(base, { env, fetchImpl, ...tokenOpts }));
  let res = await send(bearer);
  if (res.status === 401 && !token && !env.APIWAY_TOKEN) {
    bearer = await accessToken(base, { env, fetchImpl, ...tokenOpts, force: true });
    res = await send(bearer);
  }
  if (res.status === 401) throw new NotSignedIn(env.APIWAY_TOKEN ? "APIWAY_TOKEN was not accepted. Make a new one with `npx -y @apiway/cli token`." : undefined);
  const body = await readJsonRpc(res);
  if (body.error) throw new Error(body.error.message || `Apiway answered an error to ${name}.`);
  const result = body.result ?? {};
  const text = (result.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
  const image = (result.content ?? []).find((c) => c.type === "image")?.data ?? null;
  return { text, data: result.structuredContent ?? {}, isError: result.isError === true, image };
}

/** The body as JSON-RPC, whether the server answered application/json or a single SSE event. */
export async function readJsonRpc(res) {
  const raw = await res.text();
  if (!res.ok && !raw.trim().startsWith("{")) throw new Error(`Apiway answered HTTP ${res.status}.`);
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  const data = trimmed
    .split("\n")
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .join("");
  if (!data) throw new Error(`Apiway answered HTTP ${res.status} with no data.`);
  return JSON.parse(data);
}
