// 命令行辅助：--check / --list-tools / --call <tool> [json]
import { PKG_NAME, PKG_VERSION, CREATOR, loadConfig, configDir } from "./config.mjs";
import { listTools, callTool, TOOL_NAMES } from "./tools.mjs";
import path from "node:path";

function helpText() {
  const cfg = loadConfig();
  return [
    `${PKG_NAME} v${PKG_VERSION} — 腾讯 IMA 知识库 MCP 服务（created by ${CREATOR}）`,
    "",
    "用法：",
    "  xhai-ima-kb-mcp                       以 MCP stdio 服务运行（给 MCP 客户端调用）",
    "  xhai-ima-kb-mcp --check               检查凭证与接口是否可用（会调用一次知识库列表）",
    "  xhai-ima-kb-mcp --list-tools          列出当前可用工具（JSON）",
    "  xhai-ima-kb-mcp --call <tool> <json>  直接调用某个工具，例如 --call ima_search_knowledge_bases '{\"query\":\"\"}'",
    "  xhai-ima-kb-mcp --help | --version",
    "",
    `配置文件：${path.join(configDir(), "config.json")}（client_id / api_key / enable_write）`,
    `环境变量：IMA_OPENAPI_CLIENTID / IMA_OPENAPI_APIKEY / IMA_ENABLE_WRITE=1 / IMA_BASE_URL`,
    `当前写开关：${cfg.enableWrite ? "已开启" : "未开启（默认只读）"}`,
    "",
    "可用工具：",
    ...TOOL_NAMES.map((n) => `  - ${n}`),
  ].join("\n");
}

export async function runCli(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === "-h" || cmd === "--help" || cmd === "help") {
    console.log(helpText());
    return;
  }
  if (cmd === "-v" || cmd === "--version") {
    console.log(`${PKG_NAME} ${PKG_VERSION}`);
    return;
  }
  if (cmd === "--list-tools") {
    console.log(JSON.stringify(listTools(), null, 2));
    return;
  }
  if (cmd === "--check") {
    try {
      const result = await callTool("ima_check_credentials", {});
      console.log(JSON.stringify(result, null, 2));
    } catch (e) {
      console.error(`检查失败：${e.message}`);
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === "--call") {
    const toolName = rest[0];
    if (!toolName) {
      console.error("用法：--call <tool> [json-args]");
      process.exitCode = 2;
      return;
    }
    let args = {};
    if (rest[1]) {
      try {
        args = JSON.parse(rest.slice(1).join(" "));
      } catch (e) {
        console.error(`参数不是合法 JSON：${e.message}`);
        process.exitCode = 2;
        return;
      }
    }
    try {
      const result = await callTool(toolName, args);
      console.log(typeof result === "string" ? result : JSON.stringify(result, null, 2));
    } catch (e) {
      console.error(`调用失败：${e.message}`);
      process.exitCode = 1;
    }
    return;
  }
  console.error(`未知参数：${cmd}\n运行 --help 查看用法`);
  process.exitCode = 2;
}
