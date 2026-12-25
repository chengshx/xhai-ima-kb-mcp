// IMA 知识库 MCP 工具定义与实现
import fs from "node:fs";
import path from "node:path";
import { callIma } from "./ima-client.mjs";
import { loadConfig, requireCredentials, maskClientId, PKG_NAME, PKG_VERSION, CREATOR } from "./config.mjs";
import { putToCos, normalizeCosCredential, CosCredentialError } from "./cos.mjs";

const FILE_TYPES = {
  pdf: { mediaType: 1, contentType: "application/pdf" },
  doc: { mediaType: 3, contentType: "application/msword" },
  docx: { mediaType: 3, contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
  ppt: { mediaType: 4, contentType: "application/vnd.ms-powerpoint" },
  pptx: { mediaType: 4, contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
  xls: { mediaType: 5, contentType: "application/vnd.ms-excel" },
  xlsx: { mediaType: 5, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  csv: { mediaType: 5, contentType: "text/csv" },
  md: { mediaType: 7, contentType: "text/markdown" },
  markdown: { mediaType: 7, contentType: "text/markdown" },
  png: { mediaType: 9, contentType: "image/png" },
  jpg: { mediaType: 9, contentType: "image/jpeg" },
  jpeg: { mediaType: 9, contentType: "image/jpeg" },
  webp: { mediaType: 9, contentType: "image/webp" },
  txt: { mediaType: 13, contentType: "text/plain" },
  xmind: { mediaType: 14, contentType: "application/x-xmind" },
  mp3: { mediaType: 15, contentType: "audio/mpeg" },
  m4a: { mediaType: 15, contentType: "audio/x-m4a" },
  wav: { mediaType: 15, contentType: "audio/wav" },
  aac: { mediaType: 15, contentType: "audio/aac" },
  html: { mediaType: 20, contentType: "text/html" },
  epub: { mediaType: 21, contentType: "application/epub+zip" },
};

const UNSUPPORTED_VIDEO = new Set(["mp4", "avi", "mov", "mkv", "wmv", "flv", "webm", "m4v", "rmvb", "rm", "3gp"]);
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;

function sizeLimitFor(mediaType) {
  if ([5, 7, 13, 14, 20].includes(mediaType)) return 10 * 1024 * 1024;
  if (mediaType === 9) return 30 * 1024 * 1024;
  if (mediaType === 21) return 50 * 1024 * 1024;
  return MAX_UPLOAD_BYTES;
}

function strArg(args, key, { required = false, label = key } = {}) {
  const value = args?.[key];
  if (value === undefined || value === null) {
    if (required) throw new Error(`缺少参数 ${label}`);
    return "";
  }
  if (typeof value !== "string") {
    if (required) throw new Error(`参数 ${label} 必须是字符串`);
    return String(value);
  }
  const s = value.trim();
  if (required && !s) throw new Error(`参数 ${label} 不能为空`);
  return s;
}

function optInt(args, key, fallback, min, max) {
  const raw = args?.[key];
  if (raw === undefined || raw === null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`参数 ${key} 必须是 ${min}~${max} 的整数`);
  }
  return n;
}

function textResult(value) {
  return value;
}

async function callWiki(apiPath, body) {
  return callIma(apiPath, body);
}

// ---------- 上传相关辅助 ----------
function detectImageType(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return "";
}

function preflightFile(args) {
  const rawPath = strArg(args, "file_path", { required: true, label: "file_path" });
  const abs = path.resolve(rawPath);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    throw new Error(`找不到文件：${abs}`);
  }
  if (!stat.isFile()) throw new Error(`不是普通文件：${abs}`);
  if (stat.size <= 0) throw new Error("文件为空，无法上传");

  const originalName = path.basename(abs);
  const ext = path.extname(originalName).slice(1).toLowerCase();
  if (UNSUPPORTED_VIDEO.has(ext)) {
    throw new Error("IMA OpenAPI 上传流程不支持视频文件，请在 IMA 客户端中操作");
  }
  const typeInfo = FILE_TYPES[ext];
  const overrideMediaType = args?.media_type === undefined ? null : optInt(args, "media_type", 0, 1, 100);
  if (!typeInfo && !overrideMediaType) {
    throw new Error(
      `不支持的文件类型 .${ext || "(无扩展名)"}；支持：${Object.keys(FILE_TYPES).sort().join(", ")}；也可以显式传 media_type`,
    );
  }
  const mediaType = overrideMediaType ?? typeInfo.mediaType;
  let contentType = strArg(args, "content_type") || typeInfo?.contentType || "application/octet-stream";
  let fileExt = ext || "bin";

  let imageMagicType = "";
  if (mediaType === 9) {
    const fd = fs.openSync(abs, "r");
    try {
      const head = Buffer.alloc(12);
      fs.readSync(fd, head, 0, 12, 0);
      imageMagicType = detectImageType(head);
    } finally {
      fs.closeSync(fd);
    }
    if (!imageMagicType) throw new Error("图片文件格式校验失败：仅支持 PNG / JPEG / WebP");
    if (!args?.content_type) contentType = imageMagicType;
  }

  const limit = sizeLimitFor(mediaType);
  if (stat.size > limit) {
    throw new Error(`文件大小 ${stat.size} 字节超过该类型上限 ${limit} 字节`);
  }
  return {
    abs,
    originalName,
    fileName: originalName,
    ext: fileExt,
    size: stat.size,
    mtimeSec: Math.floor(stat.mtimeMs / 1000),
    mediaType,
    contentType,
    imageMagicType,
  };
}

function isRepeatedValue(v) {
  return v === true || v === 1 || v === "1" || v === "true";
}

async function checkRepeated(knowledgeBaseId, folderId, name, mediaType) {
  const body = {
    knowledge_base_id: knowledgeBaseId,
    params: [{ name, media_type: mediaType }],
  };
  if (folderId) body.folder_id = folderId;
  const data = await callIma("openapi/wiki/v1/check_repeated_names", body);
  const results = Array.isArray(data?.results) ? data.results : [];
  return results.some((r) => r && r.name === name && isRepeatedValue(r.is_repeated));
}

function timestampedName(fileName, attempt = 0) {
  const ext = path.extname(fileName);
  const base = ext ? fileName.slice(0, -ext.length) : fileName;
  const d = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `${base}_${stamp}${attempt > 0 ? `_${attempt + 1}` : ""}${ext}`;
}

async function createMediaAndUpload(meta, knowledgeBaseId, fileName, fileExt) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const created = await callIma("openapi/wiki/v1/create_media", {
      knowledge_base_id: knowledgeBaseId,
      file_name: fileName,
      file_size: meta.size,
      content_type: meta.contentType,
      file_ext: fileExt,
    });
    const mediaId = created?.media_id;
    const cosRaw = created?.cos_credential;
    if (!mediaId || !cosRaw) {
      throw new Error("create_media 返回缺少 media_id 或 cos_credential");
    }
    try {
      const normalized = normalizeCosCredential(cosRaw);
      const content = fs.readFileSync(meta.abs);
      const uploaded = await putToCos(cosRaw, content, meta.contentType);
      return { mediaId, cosKey: normalized.cosKey || uploaded.cosKey };
    } catch (e) {
      lastErr = e;
      if (attempt === 1) continue; // COS 临时凭证/签名失败时重新 create_media 再试一次
      throw e;
    }
  }
  throw lastErr || new Error("create_media 上传失败");
}

function normalizeUrls(args) {
  const urls = args?.urls;
  if (!Array.isArray(urls) || urls.length === 0) throw new Error("urls 不能为空，至少提供 1 个 URL");
  if (urls.length > 10) throw new Error("urls 一次最多 10 个");
  return urls.map((u) => {
    if (typeof u !== "string" || !/^https?:\/\//i.test(u.trim())) {
      throw new Error(`无效 URL：${String(u)}`);
    }
    return u.trim();
  });
}

// ---------- 工具定义 ----------
const TOOLS = [
  {
    name: "ima_check_credentials",
    write: false,
    description: `检查 IMA OpenAPI 凭证是否可用，以及写开关是否开启（调用一次知识库列表接口验证）。${PKG_NAME} by ${CREATOR}`,
    inputSchema: { type: "object", properties: {} },
    handler: async () => {
      const cfg = requireCredentials();
      const data = await callIma("openapi/wiki/v1/search_knowledge_base", { query: "", cursor: "", limit: 1 });
      return {
        ok: true,
        package: `${PKG_NAME}@${PKG_VERSION}`,
        created_by: CREATOR,
        client_id_preview: maskClientId(cfg.clientId),
        base_url: cfg.baseUrl,
        write_enabled: cfg.enableWrite,
        api_reachable: true,
        knowledge_bases_sample: data?.knowledge_bases ?? data?.list ?? data ?? null,
      };
    },
  },
  {
    name: "ima_search_knowledge_bases",
    write: false,
    description: "搜索或列出 IMA 知识库。query 为空时列出有权访问的知识库；返回知识库 ID 供后续读取或写入使用。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索关键词，留空列出全部" },
        cursor: { type: "string", description: "分页游标，首页传空字符串" },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "每页数量 1-20，默认 20" },
      },
    },
    handler: async (args) =>
      callIma("openapi/wiki/v1/search_knowledge_base", {
        query: strArg(args, "query"),
        cursor: strArg(args, "cursor"),
        limit: optInt(args, "limit", 20, 1, 20),
      }),
  },
  {
    name: "ima_get_knowledge_bases",
    write: false,
    description: "按知识库 ID 批量获取知识库详细信息（1-20 个）。",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 20, description: "知识库 ID 列表" },
      },
      required: ["ids"],
    },
    handler: async (args) => {
      const ids = Array.isArray(args?.ids) ? args.ids.filter((x) => typeof x === "string" && x.trim()) : [];
      if (ids.length < 1 || ids.length > 20) throw new Error("ids 需要 1-20 个知识库 ID");
      return callIma("openapi/wiki/v1/get_knowledge_base", { ids });
    },
  },
  {
    name: "ima_list_knowledge",
    write: false,
    description: "浏览 IMA 知识库里的文件和文件夹；folder_id 留空浏览根目录。",
    inputSchema: {
      type: "object",
      properties: {
        knowledge_base_id: { type: "string", description: "知识库 ID（必需）" },
        folder_id: { type: "string", description: "文件夹 ID，留空表示根目录" },
        cursor: { type: "string", description: "分页游标，首页传空字符串" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "每页数量 1-50，默认 50" },
      },
      required: ["knowledge_base_id"],
    },
    handler: async (args) => {
      const body = {
        knowledge_base_id: strArg(args, "knowledge_base_id", { required: true }),
        cursor: strArg(args, "cursor"),
        limit: optInt(args, "limit", 50, 1, 50),
      };
      const folderId = strArg(args, "folder_id");
      if (folderId) body.folder_id = folderId;
      return callIma("openapi/wiki/v1/get_knowledge_list", body);
    },
  },
  {
    name: "ima_search_knowledge",
    write: false,
    description: "在指定 IMA 知识库内全文搜索文件与文件夹内容。",
    inputSchema: {
      type: "object",
      properties: {
        knowledge_base_id: { type: "string", description: "知识库 ID（必需）" },
        query: { type: "string", description: "搜索关键词（必需）" },
        cursor: { type: "string", description: "分页游标，首页传空字符串" },
      },
      required: ["knowledge_base_id", "query"],
    },
    handler: async (args) =>
      callIma("openapi/wiki/v1/search_knowledge", {
        knowledge_base_id: strArg(args, "knowledge_base_id", { required: true }),
        query: strArg(args, "query", { required: true }),
        cursor: strArg(args, "cursor"),
      }),
  },
  {
    name: "ima_get_media_info",
    write: false,
    description: "获取知识库媒体条目的原文访问地址或笔记扩展信息（media_id 来自 list/search 返回结果）。",
    inputSchema: {
      type: "object",
      properties: {
        media_id: { type: "string", description: "媒体 ID（必需）" },
      },
      required: ["media_id"],
    },
    handler: async (args) =>
      callIma("openapi/wiki/v1/get_media_info", { media_id: strArg(args, "media_id", { required: true }) }),
  },
  {
    name: "ima_list_addable_knowledge_bases",
    write: false,
    description: "列出当前用户有权限添加内容（可写）的 IMA 知识库；上传/添加前如果未指定目标知识库可先用它确认。",
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string", description: "分页游标，首页传空字符串" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "每页数量 1-50，默认 20" },
      },
    },
    handler: async (args) =>
      callIma("openapi/wiki/v1/get_addable_knowledge_base_list", {
        cursor: strArg(args, "cursor"),
        limit: optInt(args, "limit", 20, 1, 50),
      }),
  },
  {
    name: "ima_check_repeated_names",
    write: false,
    description: "上传前检查目标知识库中是否已有同名文件（仅对文件类型有效，不用于网页/笔记）。",
    inputSchema: {
      type: "object",
      properties: {
        knowledge_base_id: { type: "string", description: "知识库 ID（必需）" },
        params: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              media_type: { type: "integer" },
            },
            required: ["name", "media_type"],
          },
          description: "待检查列表，例如 [{name:'a.pdf', media_type:1}]",
        },
        folder_id: { type: "string", description: "可选文件夹 ID" },
      },
      required: ["knowledge_base_id", "params"],
    },
    handler: async (args) => {
      const params = Array.isArray(args?.params) ? args.params : [];
      if (!params.length) throw new Error("params 不能为空");
      const clean = params.map((p) => ({
        name: String(p?.name || "").trim(),
        media_type: Number(p?.media_type),
      }));
      if (clean.some((p) => !p.name || !Number.isInteger(p.media_type))) {
        throw new Error("params 每项需要 name（字符串）与 media_type（整数）");
      }
      const body = { knowledge_base_id: strArg(args, "knowledge_base_id", { required: true }), params: clean };
      const folderId = strArg(args, "folder_id");
      if (folderId) body.folder_id = folderId;
      return callIma("openapi/wiki/v1/check_repeated_names", body);
    },
  },
  {
    name: "ima_search_notes",
    write: false,
    description: "搜索 IMA 笔记（按标题或正文），返回笔记 ID 供读取。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "搜索关键词（必需）" },
        search_type: { type: "string", enum: ["title", "content"], description: "title 按标题（默认），content 按正文" },
        start: { type: "integer", minimum: 0, description: "起始偏移，默认 0" },
        end: { type: "integer", minimum: 1, description: "结束偏移，默认 20，且 end-start 不超过 20" },
      },
      required: ["query"],
    },
    handler: async (args) => {
      const query = strArg(args, "query", { required: true });
      const searchType = args?.search_type === "content" ? 1 : 0;
      const start = optInt(args, "start", 0, 0, 100000);
      const end = optInt(args, "end", start + 20, 1, 100020);
      if (end <= start || end - start > 20) throw new Error("search_notes 要求 0 <= start < end 且 end - start <= 20");
      return callIma("openapi/note/v1/search_note", {
        search_type: searchType,
        sort_type: 0,
        start,
        end,
        query_info: searchType === 1 ? { content: query } : { title: query },
      });
    },
  },
  {
    name: "ima_list_notes",
    write: false,
    description: "按笔记本/文件夹浏览 IMA 笔记列表。",
    inputSchema: {
      type: "object",
      properties: {
        folder_id: { type: "string", description: "笔记本/文件夹 ID，留空列出全部" },
        sort_type: { type: "integer", minimum: 0, maximum: 3, description: "0 修改时间（默认）/1 创建时间/2 标题/3 大小" },
        cursor: { type: "string", description: "分页游标，首页传空字符串" },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "每页数量 1-20，默认 20" },
      },
    },
    handler: async (args) => {
      const body = {
        sort_type: optInt(args, "sort_type", 0, 0, 3),
        cursor: strArg(args, "cursor"),
        limit: optInt(args, "limit", 20, 1, 20),
      };
      const folderId = strArg(args, "folder_id");
      if (folderId) body.folder_id = folderId;
      return callIma("openapi/note/v1/list_note", body);
    },
  },
  {
    name: "ima_list_notebooks",
    write: false,
    description: "列出 IMA 笔记本（文件夹）列表。",
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string", description: "分页游标，首页传空字符串" },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "每页数量 1-20，默认 20" },
      },
    },
    handler: async (args) =>
      callIma("openapi/note/v1/list_notebook", {
        cursor: strArg(args, "cursor") || "0",
        limit: optInt(args, "limit", 20, 1, 20),
      }),
  },
  {
    name: "ima_get_note_content",
    write: false,
    description: "读取 IMA 笔记正文内容（纯文本）。",
    inputSchema: {
      type: "object",
      properties: {
        note_id: { type: "string", description: "笔记 ID（必需）" },
        target_content_format: { type: "integer", description: "0 纯文本（默认），2 JSON" },
      },
      required: ["note_id"],
    },
    handler: async (args) => {
      const body = { note_id: strArg(args, "note_id", { required: true }) };
      if (args?.target_content_format !== undefined) {
        body.target_content_format = optInt(args, "target_content_format", 0, 0, 10);
      } else {
        body.target_content_format = 0;
      }
      return callIma("openapi/note/v1/get_doc_content", body);
    },
  },
  {
    name: "ima_create_note",
    write: true,
    description: "【写】新建一篇 IMA 笔记（UTF-8 Markdown）。需要开启写开关。",
    inputSchema: {
      type: "object",
      properties: {
        content: { type: "string", description: "Markdown 正文（必需）" },
        folder_id: { type: "string", description: "可选目标笔记本 ID" },
        folder_name: { type: "string", description: "可选目标笔记本名称" },
      },
      required: ["content"],
    },
    handler: async (args) => {
      const content = strArg(args, "content", { required: true });
      const body = { content_format: 1, content };
      const folderId = strArg(args, "folder_id");
      const folderName = strArg(args, "folder_name");
      if (folderId) body.folder_id = folderId;
      if (folderName) body.folder_name = folderName;
      return callIma("openapi/note/v1/import_doc", body);
    },
  },
  {
    name: "ima_append_note",
    write: true,
    description: "【写】向已有 IMA 笔记末尾追加 UTF-8 Markdown 内容（不可撤销，确认目标笔记 ID 唯一后再调用）。",
    inputSchema: {
      type: "object",
      properties: {
        note_id: { type: "string", description: "目标笔记 ID（必需）" },
        content: { type: "string", description: "要追加的 Markdown 内容（必需）" },
      },
      required: ["note_id", "content"],
    },
    handler: async (args) =>
      callIma("openapi/note/v1/append_doc", {
        note_id: strArg(args, "note_id", { required: true }),
        content_format: 1,
        content: strArg(args, "content", { required: true }),
      }),
  },
  {
    name: "ima_import_urls",
    write: true,
    description: "【写】批量导入网页或微信公众号文章到 IMA 知识库（一次 1-10 个 URL）。需要开启写开关。",
    inputSchema: {
      type: "object",
      properties: {
        knowledge_base_id: { type: "string", description: "知识库 ID（必需）" },
        urls: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10, description: "要导入的 URL 列表" },
        folder_id: { type: "string", description: "可选文件夹 ID" },
      },
      required: ["knowledge_base_id", "urls"],
    },
    handler: async (args) => {
      const body = {
        knowledge_base_id: strArg(args, "knowledge_base_id", { required: true }),
        urls: normalizeUrls(args),
      };
      const folderId = strArg(args, "folder_id");
      if (folderId) body.folder_id = folderId;
      return callIma("openapi/wiki/v1/import_urls", body);
    },
  },
  {
    name: "ima_upload_file",
    write: true,
    description:
      "【写】上传本地文件到 IMA 知识库：预检 → 重名检查 → create_media → COS 直传 → add_knowledge。默认遇到同名文件返回 status=duplicate 而不覆盖；如需保留两份可传 duplicate_policy=keep_both 自动改名。支持 pdf/doc/docx/ppt/pptx/xls/xlsx/csv/md/txt/png/jpg/jpeg/webp/xmind/mp3/m4a/wav/aac/html/epub。",
    inputSchema: {
      type: "object",
      properties: {
        knowledge_base_id: { type: "string", description: "目标知识库 ID（必需）" },
        file_path: { type: "string", description: "本地文件路径（服务器本机可访问的绝对路径，或相对其工作目录的路径）" },
        folder_id: { type: "string", description: "可选目标文件夹 ID（IMA 里通常是 folder_xxx 全格式）" },
        duplicate_policy: {
          type: "string",
          enum: ["error", "keep_both"],
          description: "重名策略：error（默认，遇到同名返回 status=duplicate）/ keep_both（自动加时间戳后上传）",
        },
        media_type: { type: "integer", description: "可选：显式覆盖 IMA 媒体类型（一般不用传）" },
        content_type: { type: "string", description: "可选：显式覆盖 MIME 类型（一般不用传）" },
      },
      required: ["knowledge_base_id", "file_path"],
    },
    handler: async (args) => {
      const knowledgeBaseId = strArg(args, "knowledge_base_id", { required: true });
      const folderId = strArg(args, "folder_id");
      const duplicatePolicy = args?.duplicate_policy === "keep_both" ? "keep_both" : "error";
      const meta = preflightFile(args);

      const repeated = await checkRepeated(knowledgeBaseId, folderId, meta.fileName, meta.mediaType);
      let uploadName = meta.fileName;
      let renamed = false;
      if (repeated) {
        if (duplicatePolicy === "error") {
          return {
            status: "duplicate",
            file_name: meta.fileName,
            knowledge_base_id: knowledgeBaseId,
            folder_id: folderId,
            message:
              "目标知识库中已存在同名文件，未上传。请确认是否保留两份：如要保留，传 duplicate_policy=keep_both 重新上传；如要覆盖/替换，请在 IMA 客户端处理或先确认。",
          };
        }
        let found = false;
        for (let i = 0; i < 5; i++) {
          const candidate = timestampedName(meta.fileName, i);
          // eslint-disable-next-line no-await-in-loop
          if (!(await checkRepeated(knowledgeBaseId, folderId, candidate, meta.mediaType))) {
            uploadName = candidate;
            renamed = true;
            found = true;
            break;
          }
        }
        if (!found) throw new Error("无法生成不重复的文件名，请手动指定文件名后重试");
      }

      const { mediaId, cosKey } = await createMediaAndUpload(meta, knowledgeBaseId, uploadName, meta.ext);
      const addBody = {
        knowledge_base_id: knowledgeBaseId,
        media_type: meta.mediaType,
        title: uploadName,
        media_id: mediaId,
        file_info: {
          cos_key: cosKey,
          file_size: meta.size,
          last_modify_time: meta.mtimeSec,
          file_name: uploadName,
        },
      };
      if (folderId) addBody.folder_id = folderId;
      const added = await callIma("openapi/wiki/v1/add_knowledge", addBody);
      return {
        status: "uploaded",
        media_id: added?.media_id || mediaId,
        file_name: uploadName,
        original_file_name: renamed ? meta.originalName : undefined,
        knowledge_base_id: knowledgeBaseId,
        folder_id: folderId,
        file_size: meta.size,
        media_type: meta.mediaType,
        content_type: meta.contentType,
      };
    },
  },
  {
    name: "ima_add_knowledge",
    write: true,
    description:
      "【写】向知识库添加知识（通用底层接口）。文件入库建议优先用 ima_upload_file；网页用 ima_import_urls；笔记入库用 media_type=11 + note_info={content_id:笔记ID}。",
    inputSchema: {
      type: "object",
      properties: {
        knowledge_base_id: { type: "string", description: "知识库 ID（必需）" },
        media_type: { type: "integer", description: "媒体类型：1 PDF/3 Word/4 PPT/5 Excel/7 Markdown/9 图片/11 笔记/13 TXT/14 XMind/15 音频/20 HTML/21 EPUB 等" },
        title: { type: "string", description: "标题（必需）" },
        media_id: { type: "string", description: "create_media 返回的媒体 ID（文件入库时）" },
        folder_id: { type: "string", description: "可选文件夹 ID" },
        note_info: { type: "object", description: "笔记入库：{content_id: note_id}" },
        web_info: { type: "object", description: "网页入库：{content_id: url}" },
        file_info: { type: "object", description: "文件入库：{cos_key, file_size, file_name, last_modify_time?}" },
      },
      required: ["knowledge_base_id", "media_type", "title"],
    },
    handler: async (args) => {
      const body = {
        knowledge_base_id: strArg(args, "knowledge_base_id", { required: true }),
        media_type: optInt(args, "media_type", 0, 1, 1000),
        title: strArg(args, "title", { required: true }),
      };
      if (body.media_type < 1) throw new Error("media_type 必须是正整数");
      const mediaId = strArg(args, "media_id");
      if (mediaId) body.media_id = mediaId;
      const folderId = strArg(args, "folder_id");
      if (folderId) body.folder_id = folderId;
      for (const key of ["note_info", "web_info", "file_info"]) {
        if (args?.[key] && typeof args[key] === "object") body[key] = args[key];
      }
      return callIma("openapi/wiki/v1/add_knowledge", body);
    },
  },
  {
    name: "ima_raw_call",
    write: true,
    description:
      "【写/高级】直接调用 IMA OpenAPI 的相对路径（必须是 openapi/ 开头），用于未封装接口；可能执行写操作，仅在开启写开关并明确知道要调用什么时使用。",
    inputSchema: {
      type: "object",
      properties: {
        api_path: { type: "string", description: "相对路径，例如 openapi/wiki/v1/get_user_space" },
        body: { type: "object", description: "JSON 请求体，默认 {}" },
      },
      required: ["api_path"],
    },
    handler: async (args) => {
      const apiPath = strArg(args, "api_path", { required: true });
      if (!apiPath.startsWith("openapi/") || apiPath.includes("://") || apiPath.includes("..")) {
        throw new Error("api_path 必须是以 openapi/ 开头的相对路径");
      }
      const body = args?.body && typeof args.body === "object" && !Array.isArray(args.body) ? args.body : {};
      return callIma(apiPath, body);
    },
  },
];

export function listTools() {
  const cfg = loadConfig();
  return TOOLS.filter((t) => !t.write || cfg.enableWrite).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}

export function findTool(name) {
  return TOOLS.find((t) => t.name === name) || null;
}

export async function callTool(name, args) {
  const tool = findTool(name);
  if (!tool) {
    throw new Error(`未知工具：${name}`);
  }
  const cfg = loadConfig();
  if (tool.write && !cfg.enableWrite) {
    throw new Error(
      "该工具会写入/上传 IMA 知识库，但写功能当前未开启。请在 ~/.config/ima/config.json 中设置 \"enable_write\": true，或设置环境变量 IMA_ENABLE_WRITE=1 后重启 MCP 服务。",
    );
  }
  if (args === undefined || args === null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) throw new Error("工具参数必须是 JSON 对象");
  return tool.handler(args);
}

export const TOOL_NAMES = TOOLS.map((t) => t.name);
