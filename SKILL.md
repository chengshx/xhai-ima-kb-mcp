---
name: xhai-ima-kb-mcp
description: 腾讯 IMA 知识库（ima.qq.com）读写与上传：搜索/浏览/读取知识库与笔记，上传本地文件、导入网页/公众号、创建/追加笔记。当用户要求查询、整理、写入或上传内容到 IMA 知识库时使用。对应 MCP 服务 xhai-ima-kb（由程少 xhai 创建）。
---

# xhai-ima-kb-mcp（腾讯 IMA 知识库 MCP 工具）

对应本机 MCP 服务：`skills/xhai-ima-kb-mcp/`（名称 `xhai-ima-kb`，创建者：程少 (xhai)）。
凭证在 `~/.config/ima/config.json`（`client_id` / `api_key` / `enable_write`）。

## 什么时候用

- 用户提到「IMA」「ima 知识库」「我的知识库」「把这份资料传到 IMA」「在 IMA 里找一下…」「帮我记到 IMA 笔记」等。
- 先找知识库再读内容：`ima_search_knowledge_bases` → `ima_list_knowledge` / `ima_search_knowledge` → `ima_get_media_info` 取原文链接。
- 上传前先看可写知识库：`ima_list_addable_knowledge_bases`；不确定目标知识库 ID 时问用户，不要乱猜。
- 读笔记：`ima_search_notes` / `ima_list_notes` → `ima_get_note_content`。

## 写操作规则（重要）

- 写/上传工具（`ima_upload_file`、`ima_import_urls`、`ima_add_knowledge`、`ima_create_note`、`ima_append_note`、`ima_raw_call`）只有在主人明确要求写入/上传时才调用；写入目标知识库或笔记不确定时先问。
- `ima_upload_file` 默认遇到同名文件会返回 `status: "duplicate"` 而不上传；若主人确认保留两份，再传 `duplicate_policy: "keep_both"`。不要擅自覆盖/改名。
- `ima_append_note` 不可撤销；确认笔记 ID 唯一后再调用。
- `ima_raw_call` 属于高级兜底，仅在已封装工具无法完成且明确知道要调哪个 OpenAPI 时使用。
- 工具返回 `ISError` 或报错时，把原因转告主人；常见原因：凭证缺失/失效、写开关未开启、目标知识库无写权限、同名文件、文件类型/大小超限。
- 不要把 `api_key`、COS 临时凭证等敏感信息写入回复、记忆或文件。

## 上传文件提示

- 支持格式：pdf、doc/docx、ppt/pptx、xls/xlsx/csv、md、txt、png/jpg/jpeg/webp、xmind、mp3/m4a/wav/aac、html、epub；不支持视频。
- 本地文件路径需是本机 MCP 服务可访问的路径（绝对路径最稳）。
- 上传成功后返回 `media_id` 与 `file_name`；如需给用户看原文链接，再用 `ima_get_media_info(media_id)`。
