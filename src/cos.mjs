// IMA 文件上传用的腾讯云 COS PUT（临时凭证 + HMAC-SHA1 签名）
import crypto from "node:crypto";

export class CosCredentialError extends Error {
  constructor(message, badCredential = false) {
    super(message);
    this.name = "CosCredentialError";
    this.badCredential = badCredential;
  }
}

function pick(obj, keys, fallback = "") {
  for (const k of keys) {
    if (obj && obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
  }
  return fallback;
}

export function normalizeCosCredential(raw) {
  if (!raw || typeof raw !== "object") {
    throw new CosCredentialError("create_media 未返回 cos_credential");
  }
  const cred = {
    secretId: String(pick(raw, ["secret_id", "secretId", "SecretId"])),
    secretKey: String(pick(raw, ["secret_key", "secretKey", "SecretKey"])),
    token: String(pick(raw, ["token", "Token"])),
    bucket: String(pick(raw, ["bucket_name", "bucketName", "BucketName"])),
    region: String(pick(raw, ["region", "Region"], "ap-shanghai")),
    cosKey: String(pick(raw, ["cos_key", "cosKey", "Key", "key"])).replace(/^\/+/, ""),
    startTime: Number(pick(raw, ["start_time", "startTime", "StartTime"], Math.floor(Date.now() / 1000))),
    expiredTime: Number(pick(raw, ["expired_time", "expiredTime", "ExpiredTime"], 0)),
  };
  if (!cred.secretId || !cred.secretKey || !cred.token || !cred.bucket || !cred.cosKey) {
    throw new CosCredentialError("create_media 返回的 cos_credential 不完整（缺少 secret_id/secret_key/token/bucket_name/cos_key）");
  }
  if (/[/:@?#]/.test(cred.bucket) || /[/:@?#]/.test(cred.region)) {
    throw new CosCredentialError("create_media 返回的 bucket_name/region 含有非法字符");
  }
  if (!Number.isFinite(cred.startTime) || cred.startTime <= 0) cred.startTime = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(cred.expiredTime) || cred.expiredTime <= cred.startTime) cred.expiredTime = cred.startTime + 3600;
  return cred;
}

export function encodeRFC3986(value, keepSlash = false) {
  let s = encodeURIComponent(String(value)).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  if (keepSlash) s = s.replace(/%2F/g, "/");
  return s;
}

export function hmacSha1Hex(key, data) {
  return crypto.createHmac("sha1", key).update(data, "utf8").digest("hex");
}

export function sha1Hex(data) {
  return crypto.createHash("sha1").update(data, "utf8").digest("hex");
}

/**
 * 生成 COS 签名（腾讯云 COS 请求签名，HMAC-SHA1）。
 * headers 的 key 应为小写。
 */
export function buildCosAuthorization({ secretId, secretKey, method, path, headers, startTime, expiredTime }) {
  const keyTime = `${startTime};${expiredTime}`;
  const signKey = hmacSha1Hex(secretKey, keyTime);
  const keys = Object.keys(headers)
    .map((k) => k.toLowerCase())
    .sort();
  const headerMap = {};
  for (const [k, v] of Object.entries(headers)) headerMap[k.toLowerCase()] = String(v);
  const headerPairs = keys.map((k) => `${k}=${encodeRFC3986(headerMap[k])}`).join("&");
  const httpString = `${String(method).toLowerCase()}\n${path}\n\n${headerPairs}\n`;
  const stringToSign = `sha1\n${keyTime}\n${sha1Hex(httpString)}\n`;
  const signature = hmacSha1Hex(signKey, stringToSign);
  return [
    "q-sign-algorithm=sha1",
    `q-ak=${secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    `q-header-list=${keys.join(";")}`,
    "q-url-param-list=",
    `q-signature=${signature}`,
  ].join("&");
}

function buildAuthVariant(variant, cred, host, path, contentType, bodyLength) {
  if (variant === "signed-token") {
    // 参考 dzz-777/ima-mcp-cos-upload：固定签 content-type / host / x-cos-security-token
    const headers = {
      "content-type": contentType,
      host,
      "x-cos-security-token": cred.token,
    };
    return buildCosAuthorization({
      secretId: cred.secretId,
      secretKey: cred.secretKey,
      method: "PUT",
      path,
      headers,
      startTime: cred.startTime,
      expiredTime: cred.expiredTime,
    });
  }
  // 备选：签 content-length / host（参考 steamwo/ima-mcp-server）
  const headers = {
    "content-length": String(bodyLength),
    host,
  };
  return buildCosAuthorization({
    secretId: cred.secretId,
    secretKey: cred.secretKey,
    method: "PUT",
    path,
    headers,
    startTime: cred.startTime,
    expiredTime: cred.expiredTime,
  });
}

/**
 * 把 Buffer 上传到 COS。先尝试签名 token 的写法，403 时自动换另一种签名头重试一次。
 */
export async function putToCos(rawCredential, bodyBuffer, contentType) {
  const cred = normalizeCosCredential(rawCredential);
  const host = `${cred.bucket}.cos.${cred.region}.myqcloud.com`;
  const encodedKey = encodeRFC3986(cred.cosKey, true);
  const cosPath = `/${encodedKey}`;
  const url = `https://${host}${cosPath}`;
  const variants = ["signed-token", "signed-length"];
  let lastError = "";
  for (const variant of variants) {
    const authorization = buildAuthVariant(variant, cred, host, cosPath, contentType, bodyBuffer.length);
    let res;
    try {
      res = await fetch(url, {
        method: "PUT",
        headers: {
          "Content-Type": contentType,
          "x-cos-security-token": cred.token,
          Authorization: authorization,
        },
        body: bodyBuffer,
        signal: AbortSignal.timeout(120000),
      });
    } catch (e) {
      throw new CosCredentialError(`上传到 COS 失败：${e.message}`);
    }
    if (res.status >= 200 && res.status < 300) {
      return { host, cosKey: cred.cosKey, status: res.status, variant };
    }
    const text = await res.text().catch(() => "");
    lastError = `COS HTTP ${res.status}（${variant}）：${text.slice(0, 300)}`;
    // 只有签名/权限类错误才换另一种签名头重试
    if (![400, 403].includes(res.status)) break;
  }
  throw new CosCredentialError(`上传到 COS 失败：${lastError || "未知错误"}`);
}
