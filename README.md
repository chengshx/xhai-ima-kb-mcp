# xhai-ima-kb-mcp

腾讯 IMA（ima.qq.com）知识库的 MCP 服务：读取、搜索、写入、上传本地文件、导入网页/公众号、读写笔记。

> **作者 / Creator：程少（xhai）** · License: MIT
> 本项目不是腾讯官方项目，基于腾讯 IMA 官方 OpenAPI（`https://ima.qq.com/openapi/...`）封装。

## 功能

- **读**：搜索/列出知识库、浏览目录、全文搜索、取原文访问链接、浏览/搜索/读取笔记
- **写**：上传本地文件（预检 → 查重 → `create_media` → COS 直传 → `add_knowledge`）、导入网页/公众号文章、添加笔记到知识库、新建/追加笔记
- **兜底**：`ima_raw_call` 可调用任意官方 OpenAPI 相对路径（需开启写开关）
- 默认**只读**；写/上传/追加类工具需显式开启写开关；没有内置删除工具（如需删除请用 IMA 客户端）

## 环境要求

- Node.js ≥ 18（零第三方依赖，只用内置 `fetch` / `crypto` / `fs`）

## 1. 获取 IMA 凭证

打开 <https://ima.qq.com/agent-interface> 登录后获取 **Client ID** 和 **API Key**（这是官方 IMA OpenAPI 凭证，不是网页登录 Cookie）。

凭证通过以下任一方式提供（不要提交到代码仓库）：

```bash
# 方式 A：环境变量
IMA_OPENAPI_CLIENTID=your_client_id
IMA_OPENAPI_APIKEY=your_api_key

# 方式 B：配置文件（推荐）
# 路径：~/.config/ima/config.json（Windows：%USERPROFILE%\.config\ima\config.json）
{
  "client_id": "your_client_id",
  "api_key": "your_api_key",
  "enable_write": false,
  "base_url": "https://ima.qq.com"
}

# 方式 C：兼容旧式纯文本文件
~/.config/ima/client_id
~/.config/ima/api_key
```

优先级：环境变量 > `config.json` > 单独的 `client_id`/`api_key` 文件。可用 `IMA_CONFIG_DIR` 指定配置目录。

**开启写/上传**：把 `config.json` 里的 `"enable_write": true`，或设置环境变量 `IMA_ENABLE_WRITE=1`。未开启时只暴露只读工具。

## 2. 接入 MCP 客户端

**Orca**（注册为当前 bot 的工具）：

```bash
orca bot tools add "node /absolute/path/to/xhai-ima-kb-mcp/bin/xhai-ima-kb-mcp.mjs" \
  --name xhai-ima-kb --bot <bot 名>
```

**Claude Desktop / Cursor / Cherry Studio**（`mcpServers` 配置）：

```json
{
  "mcpServers": {
    "xhai-ima-kb": {
      "command": "node",
      "args": ["/absolute/path/to/xhai-ima-kb-mcp/bin/xhai-ima-kb-mcp.mjs"],
      "env": {
        "IMA_OPENAPI_CLIENTID": "your_client_id",
        "IMA_OPENAPI_APIKEY": "your_api_key",
        "IMA_ENABLE_WRITE": "1"
      }
    }
  }
}
```

发布到 npm 后也可以写成：

```json
"command": "npx", "args": ["-y", "xhai-ima-kb-mcp"]
```

## 3. 命令行自检 / 调试

```bash
node bin/xhai-ima-kb-mcp.mjs --help
node bin/xhai-ima-kb-mcp.mjs --check            # 验证凭证（调用一次知识库列表）
node bin/xhai-ima-kb-mcp.mjs --list-tools       # 查看当前可用工具
node bin/xhai-ima-kb-mcp.mjs --call ima_search_knowledge_bases '{"query":""}'
node bin/xhai-ima-kb-mcp.mjs --call ima_upload_file '{"knowledge_base_id":"<id>","file_path":"C:/path/to/file.md"}'
npm run selftest                                # 零凭证自检（MCP 协议、COS 签名、写开关）
```

## 工具清单

### 只读（始终可用）

| 工具 | 作用 |
| --- | --- |
| `ima_check_credentials` | 检查凭证与写开关是否正常 |
| `ima_search_knowledge_bases` | 搜索/列出知识库（拿 `knowledge_base_id`） |
| `ima_get_knowledge_bases` | 按 ID 获取知识库详情（1-20 个） |
| `ima_list_knowledge` | 浏览知识库文件/文件夹 |
| `ima_search_knowledge` | 在知识库内全文搜索 |
| `ima_get_media_info` | 获取媒体原文访问地址/笔记扩展信息 |
| `ima_list_addable_knowledge_bases` | 列出有权限写入的知识库 |
| `ima_check_repeated_names` | 上传前查重（同名文件） |
| `ima_search_notes` | 搜索笔记（标题/正文） |
| `ima_list_notes` | 浏览笔记列表 |
| `ima_list_notebooks` | 列出笔记本 |
| `ima_get_note_content` | 读取笔记正文 |

### 写入（需 `enable_write` / `IMA_ENABLE_WRITE=1`）

| 工具 | 作用 |
| --- | --- |
| `ima_upload_file` | 上传本地文件到知识库（全流程，含 COS 直传） |
| `ima_import_urls` | 批量导入网页/公众号文章（1-10 个） |
| `ima_add_knowledge` | 通用「添加知识」接口（文件/笔记/网页） |
| `ima_create_note` | 新建笔记（Markdown） |
| `ima_append_note` | 追加内容到已有笔记（不可撤销） |
| `ima_raw_call` | 直接调用任意 `openapi/` 接口（高级，慎用） |

## 上传本地文件说明（`ima_upload_file`）

- 支持类型与媒体类型：`pdf`(1)、`doc/docx`(3)、`ppt/pptx`(4)、`xls/xlsx/csv`(5)、`md/markdown`(7)、`png/jpg/jpeg/webp`(9)、`txt`(13)、`xmind`(14)、`mp3/m4a/wav/aac`(15)、`html`(20)、`epub`(21)。
- 大小上限：`md/txt/xmind/csv/html` 等 10 MiB；图片 30 MiB；epub 50 MiB；其余 200 MiB。视频不在 OpenAPI 上传支持范围。
- 流程：本地预检（类型/大小/图片魔数）→ `check_repeated_names` 查重 → `create_media`（获取临时 COS 凭证）→ COS PUT 上传 → `add_knowledge` 入库。
- 重名：默认返回 `status: "duplicate"` 且不上传；若确认保留两份，传 `duplicate_policy: "keep_both"` 自动加时间戳后缀后上传。默认不覆盖已有文件。
- `folder_id` 需传 IMA 的全格式（通常形如 `folder_xxx`，以 `ima_list_knowledge` 返回为准）。

## 安全说明

- 凭证只读本地配置/环境变量，不打印到日志或响应；`ima_check_credentials` 只显示脱敏后的 Client ID。
- 写/上传默认关闭；`raw_call` 在开启写开关后可用，能调用任意官方 OpenAPI（权限取决于你的 IMA API Key），请只在明确需求时使用。
- 没有内置删除接口；如需删除文件/笔记，请在 IMA 客户端操作或确认官方 OpenAPI 后再用 `ima_raw_call`。

## 致谢 / 参考

- 腾讯 IMA OpenAPI 接口说明与社区实现参考：`frontbots/ima-kb-mcp`、`duhanjun/ima-mcp`、`steamwo/ima-mcp-server`、`dzz-777/ima-mcp-cos-upload`。
- 本项目中的 COS 上传签名已内置两种签名头写法（优先签名 `x-cos-security-token`，403 时自动回退到签名 `content-length`）。

## License

MIT © 2026 程少 (xhai)
