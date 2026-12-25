// 配置读取：环境变量 > ~/.config/ima/config.json > ~/.config/ima/client_id + api_key
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PKG_NAME = "xhai-ima-kb-mcp";
export const PKG_VERSION = "0.1.1";
export const CREATOR = "程少 (xhai)";
export const DEFAULT_BASE_URL = "https://ima.qq.com";

export function configDir() {
  return process.env.IMA_CONFIG_DIR || path.join(os.homedir(), ".config", "ima");
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return {};
  }
}

function parseBool(value) {
  if (value === true) return true;
  if (value === false) return false;
  if (value === undefined || value === null) return false;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

export function loadConfig() {
  const dir = configDir();
  const fileCfg = readJson(path.join(dir, "config.json")) || {};
  const clientId =
    process.env.IMA_OPENAPI_CLIENTID ||
    process.env.IMA_CLIENT_ID ||
    fileCfg.client_id ||
    fileCfg.clientId ||
    readText(path.join(dir, "client_id"));
  const apiKey =
    process.env.IMA_OPENAPI_APIKEY ||
    process.env.IMA_API_KEY ||
    fileCfg.api_key ||
    fileCfg.apiKey ||
    readText(path.join(dir, "api_key"));
  const writeRaw =
    process.env.IMA_ENABLE_WRITE !== undefined
      ? process.env.IMA_ENABLE_WRITE
      : fileCfg.enable_write !== undefined
        ? fileCfg.enable_write
        : fileCfg.enableWrite;
  const baseUrl = String(process.env.IMA_BASE_URL || fileCfg.base_url || fileCfg.baseUrl || DEFAULT_BASE_URL).replace(
    /\/+$/,
    "",
  );
  return {
    clientId: String(clientId || "").trim(),
    apiKey: String(apiKey || "").trim(),
    enableWrite: parseBool(writeRaw),
    baseUrl,
    configDir: dir,
  };
}

export function requireCredentials() {
  const cfg = loadConfig();
  if (!cfg.clientId || !cfg.apiKey) {
    const cfgPath = path.join(cfg.configDir, "config.json");
    throw new Error(
      [
        "未找到 IMA OpenAPI 凭证。",
        `请在 ${cfgPath} 里填写 client_id 和 api_key，`,
        `或设置环境变量 IMA_OPENAPI_CLIENTID / IMA_OPENAPI_APIKEY（也兼容 IMA_CLIENT_ID / IMA_API_KEY）。`,
        `也可把凭证分别写入 ${path.join(cfg.configDir, "client_id")} 与 ${path.join(cfg.configDir, "api_key")}。`,
        "凭证获取：https://ima.qq.com/agent-interface",
      ].join(""),
    );
  }
  return cfg;
}

export function maskClientId(clientId) {
  const s = String(clientId || "");
  if (s.length <= 8) return "****";
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}
