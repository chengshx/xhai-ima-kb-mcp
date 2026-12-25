// IMA OpenAPI 客户端（官方接口：https://ima.qq.com/openapi/...）
import { requireCredentials, PKG_NAME, PKG_VERSION } from "./config.mjs";

export class ImaApiError extends Error {
  constructor(message, code = -1, details = null) {
    super(message);
    this.name = "ImaApiError";
    this.code = code;
    this.details = details;
  }
}

/**
 * 调用 IMA OpenAPI。
 * @param {string} apiPath 相对路径，例如 openapi/wiki/v1/search_knowledge_base
 * @param {object} body 请求体
 * @param {{timeoutMs?: number}} opts
 * @returns {Promise<any>} 成功时返回响应里的 data（若无 data 则返回整个响应）
 */
export async function callIma(apiPath, body = {}, opts = {}) {
  if (
    typeof apiPath !== "string" ||
    !apiPath ||
    apiPath.startsWith("/") ||
    apiPath.includes("://") ||
    apiPath.includes("..")
  ) {
    throw new ImaApiError("api_path 必须是相对路径，例如 openapi/wiki/v1/search_knowledge_base", -100);
  }
  const cfg = requireCredentials();
  const url = `${cfg.baseUrl}/${apiPath}`;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "ima-openapi-clientid": cfg.clientId,
        "ima-openapi-apikey": cfg.apiKey,
        "ima-openapi-ctx": `mcp_version=${PKG_NAME}@${PKG_VERSION}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(opts.timeoutMs ?? 60000),
    });
  } catch (e) {
    throw new ImaApiError(`请求 IMA 接口失败：${e.message}`, -100);
  }
  const text = await res.text().catch(() => "");
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 响应 */
  }
  if (!res.ok) {
    const detail = parsed && typeof parsed === "object" ? `${parsed.msg || ""}${parsed.request_id ? `（request_id: ${parsed.request_id}）` : ""}` : text.slice(0, 300);
    throw new ImaApiError(
      `IMA 接口 HTTP ${res.status}：${detail || "请求失败"}`,
      parsed && typeof parsed.code === "number" ? parsed.code : res.status,
      parsed,
    );
  }
  if (parsed && typeof parsed.code === "number" && parsed.code !== 0) {
    const reqId = parsed.request_id ? `（request_id: ${parsed.request_id}）` : "";
    throw new ImaApiError(`IMA 接口错误 [${parsed.code}]：${parsed.msg || "未知错误"}${reqId}`, parsed.code, parsed);
  }
  if (parsed && typeof parsed === "object" && Object.prototype.hasOwnProperty.call(parsed, "data")) {
    return parsed.data;
  }
  return parsed;
}
