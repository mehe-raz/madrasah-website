// ============================================================================
// lib/s3Lite.js — tiny S3-compatible client (AWS Signature V4), no packages
// ============================================================================
// Works with Cloudflare R2, Backblaze B2 (S3 API), AWS S3, MinIO... — anything
// that speaks the S3 API with path-style URLs. Written with Node's built-in
// `crypto` + `fetch` on purpose: the company backup copy (lib/companyBackup.js)
// only needs put / get / list / delete, and that is not worth adding a large
// SDK dependency (AGENTS.md rule 5).
//
// `signRequest` is a pure function so it can be checked against the worked
// example in AWS's own documentation (see __tests__/s3Lite.test.js).
// ============================================================================

const crypto = require("crypto");

const sha256Hex = (data) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => crypto.createHmac("sha256", key).update(data).digest();

// RFC 3986 encoding, as SigV4 requires (encodeURIComponent leaves !'()* alone).
function rfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodePath(path) {
  return path
    .split("/")
    .map((seg) => rfc3986(seg))
    .join("/");
}

function canonicalQuery(query) {
  return Object.keys(query || {})
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(String(query[k]))}`)
    .join("&");
}

// Returns { authorization, signedHeaders, canonicalRequest, stringToSign, signature }.
// `headers` must already contain every header to be signed (at least `host`,
// `x-amz-content-sha256` and `x-amz-date`); names are lower-cased here.
function signRequest({ method, path, query = {}, headers, payloadHash, accessKeyId, secretAccessKey, region, service = "s3", amzDate }) {
  const dateStamp = amzDate.slice(0, 8);
  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = String(v).trim().replace(/\s+/g, " ");
  const names = Object.keys(lower).sort();
  const canonicalHeaders = names.map((n) => `${n}:${lower[n]}\n`).join("");
  const signedHeaders = names.join(";");

  const canonicalRequest = [method, encodePath(path), canonicalQuery(query), canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    signedHeaders,
    canonicalRequest,
    stringToSign,
    signature,
  };
}

function toAmzDate(date = new Date()) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, ""); // 20260101T000000Z
}

const decodeXml = (s) =>
  String(s)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

function pick(xml, tag) {
  const m = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? decodeXml(m[1]) : "";
}

// Parses a ListObjectsV2 response. Exported for tests.
function parseListResponse(xml) {
  const objects = [];
  const re = /<Contents>([\s\S]*?)<\/Contents>/g;
  let m;
  while ((m = re.exec(xml))) {
    objects.push({
      key: pick(m[1], "Key"),
      size: Number(pick(m[1], "Size")) || 0,
      lastModified: pick(m[1], "LastModified"),
    });
  }
  return {
    objects,
    truncated: pick(xml, "IsTruncated") === "true",
    nextToken: pick(xml, "NextContinuationToken"),
  };
}

function createClient({ endpoint, region = "auto", bucket, accessKeyId, secretAccessKey }) {
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("S3 storage is not fully configured");
  }
  const base = new URL(endpoint);

  async function request(method, key, { query = {}, body = null, contentType = "" } = {}) {
    const path = `/${bucket}${key ? `/${key}` : ""}`;
    const payload = body ? Buffer.from(body) : Buffer.alloc(0);
    const payloadHash = sha256Hex(payload);
    const amzDate = toAmzDate();
    const headers = { host: base.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
    if (contentType) headers["content-type"] = contentType;

    const { authorization } = signRequest({ method, path, query, headers, payloadHash, accessKeyId, secretAccessKey, region, amzDate });
    const qs = canonicalQuery(query);
    const url = `${base.origin}${encodePath(path)}${qs ? `?${qs}` : ""}`;

    const { host: _host, ...sendHeaders } = headers; // fetch sets Host itself
    const res = await fetch(url, {
      method,
      headers: { ...sendHeaders, Authorization: authorization },
      body: method === "PUT" ? payload : undefined,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const code = pick(text, "Code");
      const msg = pick(text, "Message");
      throw new Error(`S3 ${method} ${key || "/"} failed (${res.status}${code ? ` ${code}` : ""}${msg ? `: ${msg}` : ""})`);
    }
    return res;
  }

  return {
    async putObject(key, body, contentType = "application/octet-stream") {
      await request("PUT", key, { body, contentType });
    },
    async getObject(key) {
      const res = await request("GET", key);
      return Buffer.from(await res.arrayBuffer());
    },
    async deleteObject(key) {
      await request("DELETE", key);
    },
    // Every object under `prefix` (follows pagination).
    async listObjects(prefix = "") {
      const all = [];
      let token = "";
      for (let page = 0; page < 200; page += 1) {
        const query = { "list-type": "2", prefix };
        if (token) query["continuation-token"] = token;
        const res = await request("GET", "", { query });
        const parsed = parseListResponse(await res.text());
        all.push(...parsed.objects);
        if (!parsed.truncated || !parsed.nextToken) break;
        token = parsed.nextToken;
      }
      return all;
    },
  };
}

module.exports = { createClient, signRequest, parseListResponse, toAmzDate, sha256Hex };
