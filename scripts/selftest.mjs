#!/usr/bin/env node
// 零网络/零凭据自检：MCP 协议、工具列表、COS 签名结构、写开关门禁
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildCosAuthorization, encodeRFC3986 } from "../src/cos.mjs";
import { TOOL_NAMES } from "../src/tools.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "xhai-ima-kb-mcp.mjs");

function assert(cond, msg) {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exitCode = 1;
    throw new Error(msg);
  }
  console.log(`ok - ${msg}`);
}

async function main() {
  // 1) COS 签名结构（确定性）
  const auth = buildCosAuthorization({
    secretId: "AKIDselftest0000000000000000000000",
    secretKey: "selftest-secret-key",
    method: "PUT",
    path: "/5/selftest/a.md",
    headers: { "content-type": "text/markdown", host: "example.cos.ap-shanghai.myqcloud.com", "x-cos-security-token": "t" },
    startTime: 1700000000,
    expiredTime: 1700000600,
  });
  const parts = Object.fromEntries(auth.split("&").map((p) => p.split("=")));
  assert(parts["q-sign-algorithm"] === "sha1", "COS q-sign-algorithm=sha1");
  assert(parts["q-ak"] === "AKIDselftest0000000000000000000000", "COS q-ak 透传");
  assert(parts["q-header-list"] === "content-type;host;x-cos-security-token", "COS 签名头固定三项按字母序");
  assert(/^[0-9a-f]{40}$/.test(parts["q-signature"] || ""), "COS 签名 40 位 hex");
  assert(encodeRFC3986("5/a b.md", true) === "5/a%20b.md", "COS URL 编码保留 /");
  assert(TOOL_NAMES.includes("ima_search_knowledge") && TOOL_NAMES.includes("ima_upload_file"), "工具清单包含读/写工具");

  // 2) MCP stdio 协议（空配置目录，无凭据）
  const tmpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhai-ima-selftest-"));
  const child = spawn(process.execPath, [BIN], {
    cwd: ROOT,
    env: { ...process.env, IMA_CONFIG_DIR: tmpConfigDir, IMA_ENABLE_WRITE: "true", IMA_OPENAPI_CLIENTID: "", IMA_OPENAPI_APIKEY: "" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const lines = [];
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d.toString("utf8");
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      lines.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  let seq = 1;
  const pending = (id) =>
    new Promise((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => {
        const found = lines.find((m) => m.id === id);
        if (found) return resolve(found);
        if (Date.now() - t0 > 5000) return reject(new Error(`timeout waiting for id ${id}`));
        setTimeout(tick, 20);
      };
      tick();
    });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: seq, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "selftest", version: "0" } } }) + "\n");
  const init = await pending(seq++);
  assert(init.result?.serverInfo?.name === "xhai-ima-kb-mcp", "initialize 返回 serverInfo.name");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: seq, method: "tools/list" }) + "\n");
  const toolsList = await pending(seq++);
  const names = (toolsList.result?.tools || []).map((t) => t.name);
  assert(names.includes("ima_check_credentials") && names.includes("ima_upload_file"), "tools/list 在写开关开启时包含读写工具");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: seq, method: "tools/call", params: { name: "ima_check_credentials", arguments: {} } }) + "\n");
  const call = await pending(seq++);
  assert(call.result?.isError === true && /凭证|credential/i.test(JSON.stringify(call.result)), "无凭据调用返回 isError + 清晰提示");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: seq, method: "tools/call", params: { name: "ima_upload_file", arguments: {} } }) + "\n");
  const call2 = await pending(seq++);
  assert(call2.result?.isError === true, "写工具缺少参数返回 isError");
  child.kill();
  fs.rmSync(tmpConfigDir, { recursive: true, force: true });

  // 3) 只读模式下 tools/list 不暴露写工具
  const roDir = fs.mkdtempSync(path.join(os.tmpdir(), "xhai-ima-selftest-ro-"));
  const ro = spawn(process.execPath, [BIN], {
    cwd: ROOT,
    env: { ...process.env, IMA_CONFIG_DIR: roDir, IMA_ENABLE_WRITE: "0" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const roLines = [];
  let roBuf = "";
  ro.stdout.on("data", (d) => {
    roBuf += d.toString("utf8");
    let i;
    while ((i = roBuf.indexOf("\n")) >= 0) {
      roLines.push(JSON.parse(roBuf.slice(0, i)));
      roBuf = roBuf.slice(i + 1);
    }
  });
  ro.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }) + "\n");
  ro.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
  await new Promise((r) => setTimeout(r, 500));
  const roTools = (roLines.find((m) => m.id === 2)?.result?.tools || []).map((t) => t.name);
  assert(roTools.includes("ima_search_knowledge") && !roTools.includes("ima_upload_file"), "只读模式下不暴露写工具");
  ro.kill();
  fs.rmSync(roDir, { recursive: true, force: true });

  if (!process.exitCode) console.log("\nALL SELFTESTS PASSED");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
