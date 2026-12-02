// The few S3 operations the off-site backups need, for Cloudflare R2. Requests
// are signed with AWS Signature Version 4, and checked against AWS's own
// published examples in tests/r2-backup.test.ts. Credentials are never logged,
// and errors never contain them.
import crypto from "crypto";
import http from "http";
import https from "https";
import { Readable } from "stream";

export interface ObjectStoreConfig {
  /** https://<account id>.r2.cloudflarestorage.com */
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface ObjectStore {
  /** Every object whose key starts with `prefix`. */
  list: (prefix: string) => Promise<{ key: string; size: number; modified: Date }[]>;
  put: (key: string, body: Buffer | Readable, size: number) => Promise<void>;
  get: (key: string) => Promise<Readable>;
  remove: (key: string) => Promise<void>;
}

const sha256 = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => crypto.createHmac("sha256", key).update(data).digest();
/** Percent-encoding as Signature Version 4 requires it. */
const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignInput {
  method: string;
  /** Already percent-encoded. */
  path: string;
  query: Record<string, string>;
  /** Lower-case names, including host, x-amz-date and x-amz-content-sha256. */
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

/** The Authorization header for an S3 request (AWS Signature Version 4). */
export function signRequest(input: SignInput): string {
  const { method, path, query, headers, payloadHash, region, accessKeyId, secretAccessKey } = input;
  const canonicalQuery = Object.keys(query).sort().map((k) => `${encode(k)}=${encode(query[k])}`).join("&");
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(";");
  const canonicalHeaders = names.map((n) => `${n}:${headers[n].trim()}\n`).join("");
  const canonical = [method, path, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const date = headers["x-amz-date"];
  const scope = `${date.slice(0, 8)}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", date, scope, sha256(canonical)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, date.slice(0, 8)), region), "s3"), "aws4_request");
  const signature = crypto.createHmac("sha256", signingKey).update(toSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope},SignedHeaders=${signedHeaders},Signature=${signature}`;
}

const xmlText = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

async function readAll(stream: Readable, limit = 5 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new Error("the storage answer is too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createObjectStore(config: ObjectStoreConfig, { idleTimeoutMs = 60_000 } = {}): ObjectStore {
  const endpoint = new URL(config.endpoint);
  const send = endpoint.protocol === "https:" ? https.request : http.request;

  const request = (method: string, key: string, query: Record<string, string>, body?: Buffer | Readable, size = 0) =>
    new Promise<http.IncomingMessage>((resolve, reject) => {
      const path = `/${[config.bucket, ...(key ? key.split("/") : [])].map(encode).join("/")}`;
      const payloadHash = body instanceof Readable ? "UNSIGNED-PAYLOAD" : sha256(body ?? "");
      const headers: Record<string, string> = {
        host: endpoint.host,
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": new Date().toISOString().replace(/[-:]|\.\d{3}/g, ""),
      };
      const authorization = signRequest({ method, path, query, headers, payloadHash, region: "auto", ...config });
      const search = Object.keys(query).sort().map((k) => `${encode(k)}=${encode(query[k])}`).join("&");
      const req = send(
        {
          protocol: endpoint.protocol,
          hostname: endpoint.hostname,
          port: endpoint.port || undefined,
          method,
          path: search ? `${path}?${search}` : path,
          headers: { ...headers, authorization, ...(body ? { "content-length": String(size), "content-type": "application/octet-stream" } : {}) },
        },
        resolve
      );
      req.setTimeout(idleTimeoutMs, () => req.destroy(new Error("the backup storage did not answer in time")));
      req.on("error", (e) => {
        if (body instanceof Readable) body.destroy();
        reject(e);
      });
      if (body instanceof Readable) {
        body.on("error", (e) => req.destroy(e));
        body.pipe(req);
      } else req.end(body);
    });

  /** The answer, or an error that says what failed: the status and S3's short error code only. */
  const expect = async (action: string, res: http.IncomingMessage, ...statuses: number[]) => {
    if (statuses.includes(res.statusCode || 0)) return res;
    const code = (await readAll(res).catch(() => "")).match(/<Code>([A-Za-z0-9]+)<\/Code>/)?.[1];
    throw new Error(`${action} failed: HTTP ${res.statusCode}${code ? ` ${code}` : ""}`);
  };

  return {
    async list(prefix) {
      const objects: { key: string; size: number; modified: Date }[] = [];
      let token = "";
      do {
        const query: Record<string, string> = { "list-type": "2", prefix, ...(token ? { "continuation-token": token } : {}) };
        const xml = await readAll(await expect("listing the backups", await request("GET", "", query), 200));
        if (!xml.includes("ListBucketResult")) throw new Error("listing the backups failed: unexpected answer");
        for (const [, item] of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const field = (name: string) => item.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? "";
          objects.push({ key: xmlText(field("Key")), size: Number(field("Size")), modified: new Date(field("LastModified")) });
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlText(xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1] ?? "") : "";
      } while (token);
      return objects;
    },
    async put(key, body, size) {
      try {
        (await expect("uploading", await request("PUT", key, {}, body, size), 200)).resume();
      } finally {
        if (body instanceof Readable) body.destroy();
      }
    },
    async get(key) {
      return expect("downloading", await request("GET", key, {}), 200);
    },
    async remove(key) {
      (await expect("deleting", await request("DELETE", key, {}), 200, 204)).resume();
    },
  };
}
