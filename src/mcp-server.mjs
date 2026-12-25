// 最小零依赖 MCP stdio 服务（newline-delimited JSON-RPC 2.0）
import readline from "node:readline";
import { PKG_NAME, PKG_VERSION, CREATOR, loadConfig } from "./config.mjs";
import { listTools, callTool } from "./tools.mjs";

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendError(id, code, message) {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}

function sendResult(id, result) {
  send({ jsonrpc: "2.0", id, result });
}

function toolResult(value, isError = false) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);
  return { content: [{ type: "text", text }], isError };
}

function instructionsText() {
  const cfg = loadConfig();
  return [
    `${PKG_NAME} v${PKG_VERSION} — 腾讯 IMA 知识库 MCP 服务，由 ${CREATOR} 创建。`,
    "读取/搜索类工具始终可用；写入/上传/追加类工具需要开启写开关（~/.config/ima/config.json 的 enable_write=true 或环境变量 IMA_ENABLE_WRITE=1），当前写开关：" +
      (cfg.enableWrite ? "已开启" : "未开启（只能读）") +
      "。",
    "凭证配置：~/.config/ima/config.json（client_id/api_key）或环境变量 IMA_OPENAPI_CLIENTID / IMA_OPENAPI_APIKEY。",
    "上传本地文件前先确认目标知识库 ID（可用 ima_list_addable_knowledge_bases）；默认遇到同名文件会返回 status=duplicate 而不覆盖。",
  ].join(" ");
}

async function handleMessage(msg) {
  const isNotification = msg.id === undefined || msg.id === null;
  const { id, method, params } = msg || {};
  if (!method || typeof method !== "string") {
    if (!isNotification) sendError(id, -32600, "Invalid Request");
    return;
  }
  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return;
  }
  try {
    if (method === "initialize") {
      const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
      sendResult(id, {
        protocolVersion: requested || "2024-11-05",
        capabilities: { tools: { listChanged: false } },
        serverInfo: {
          name: PKG_NAME,
          version: PKG_VERSION,
          title: `${PKG_NAME} (created by ${CREATOR})`,
        },
        instructions: instructionsText(),
      });
      return;
    }
    if (method === "ping") {
      sendResult(id, {});
      return;
    }
    if (method === "tools/list") {
      sendResult(id, { tools: listTools() });
      return;
    }
    if (method === "tools/call") {
      const name = params?.name;
      const args = params?.arguments ?? {};
      if (typeof name !== "string" || !name) {
        sendResult(id, toolResult("tools/call 缺少工具名 name", true));
        return;
      }
      try {
        const result = await callTool(name, args);
        sendResult(id, toolResult(result, false));
      } catch (e) {
        sendResult(id, toolResult(`错误：${e && e.message ? e.message : String(e)}`, true));
      }
      return;
    }
    if (method === "shutdown") {
      sendResult(id, {});
      return;
    }
    if (!isNotification) sendError(id, -32601, `Method not found: ${method}`);
  } catch (e) {
    if (!isNotification) sendError(id, -32603, e && e.message ? e.message : String(e));
  }
}

export function startServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      sendError(null, -32700, "Parse error");
      return;
    }
    // 异步处理，允许慢工具调用不阻塞其他请求
    void handleMessage(msg);
  });
  rl.on("close", () => {
    process.exit(0);
  });
  process.on("SIGINT", () => process.exit(0));
  process.on("SIGTERM", () => process.exit(0));
  process.stdout.on("error", (e) => {
    if (e && e.code === "EPIPE") process.exit(0);
  });
}
