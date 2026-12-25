#!/usr/bin/env node
// xhai-ima-kb-mcp — 腾讯 IMA 知识库 MCP 服务（created by 程少 (xhai)）
import { runCli } from "../src/cli.mjs";
import { startServer } from "../src/mcp-server.mjs";

const args = process.argv.slice(2);
if (args.length > 0) {
  await runCli(args);
} else {
  startServer();
}
