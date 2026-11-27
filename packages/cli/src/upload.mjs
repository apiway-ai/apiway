import { accessToken } from "./credentials.mjs";

const PART_BYTES = 8 * 1024 * 1024;

/** A PUT that could not connect at all (a sandbox that blocks the S3 host), as opposed to S3 answering an error. */
export function isNetworkFailure(e) {
  const code = e?.cause?.code ?? e?.code ?? "";
  return e instanceof TypeError || /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|UND_ERR|CERT|EPROTO/.test(String(code) + String(e?.message ?? ""));
}

/**
 * The archive to the update's signed S3 link; when the shell cannot reach S3, the same bytes go through apiway.ai in
 * 8 MiB parts (/api/cli/upload). `anonToken` — an unclaimed app's token instead of the sign-in.
 */
export async function uploadArchive({ base, uploadUrl, contentType = "application/gzip", archive, updateId, anonToken = null, fetchImpl = fetch, say = () => {}, env = process.env }) {
  try {
    const put = await fetchImpl(uploadUrl, { method: "PUT", headers: { "content-type": contentType }, body: archive });
    if (put.ok) return "direct";
    throw new Error(`The upload failed (HTTP ${put.status}). Run the command again.`);
  } catch (e) {
    if (!isNetworkFailure(e)) throw e;
  }
  say("This shell cannot reach the storage host — uploading through apiway.ai instead…");
  const headers = { "content-type": "application/json" };
  if (!anonToken) headers.authorization = `Bearer ${await accessToken(base, { env, fetchImpl })}`;
  const call = async (method, query, body, extra = {}) => {
    const res = await fetchImpl(`${base}/api/cli/upload${query}`, { method, headers: { ...headers, ...extra }, body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `apiway.ai refused the upload (HTTP ${res.status}).`);
    return data;
  };
  const auth = anonToken ? { token: anonToken } : {};
  const { upload_id } = await call("POST", "", JSON.stringify({ action: "start", update_id: updateId, ...auth }));
  const parts = [];
  for (let i = 0, n = 1; i < archive.length; i += PART_BYTES, n++) {
    const q = new URLSearchParams({ update_id: updateId, upload_id, part: String(n), ...(anonToken ? { token: anonToken } : {}) });
    const { etag } = await call("PUT", `?${q}`, archive.subarray(i, i + PART_BYTES), { "content-type": "application/octet-stream" });
    parts.push({ part: n, etag });
  }
  await call("POST", "", JSON.stringify({ action: "complete", update_id: updateId, upload_id, parts, ...auth }));
  return "proxy";
}
