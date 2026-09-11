// polymasClient.js — API 模式：直接调用 Polymas cloudapi 创建/更新题卷 Agent
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { parseCredentials } = require('./credentials');
const { prepareAsset } = require('./docxAssets');

const API_BASE = 'https://cloudapi.polymas.com';
const DESC_TOOL_CODE = 'Y7aQpj1Wvz';
// 与教学中心富文本编辑器一致的固定资源接口。不要接受调用方传入任意上传 URL。
const IMAGE_UPLOAD_PATH = '/basic-resource/file/easy/upload';
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_IMAGE_TOTAL_BYTES = 80 * 1024 * 1024;

/** 从 URL agentCode 推断 call/tool 的 agentType 中文名 */
function inferAgentType(url) {
  const m = url.match(/agentCode=([a-z_]+)/);
  const code = m ? m[1] : '';
  if (code === 'exam_paper') return '题卷';
  if (code === 'thesis_writing') return '论文/报告';
  if (code === 'essay_writing') return '语言写作';
  if (code === 'experiment_report') return '实验报告';
  return '题卷';
}

/**
 * 解析课程页路径。兼容 /agent-course-full/... 以及带前缀的
 * /tch-hike/agent-course-full/{courseId}/resource/paper/create
 * @returns {{courseId:string, pathType:string}}
 */
function parseAgentCoursePath(pathname) {
  const segs = String(pathname || '').split('/').filter(Boolean);
  const idx = segs.findIndex(s => s === 'agent-course-full');
  let courseId = '';
  let after = [];
  if (idx >= 0) {
    after = segs.slice(idx + 1);
    courseId = after[0] || '';
    after = after.slice(1);
  } else {
    const resIdx = segs.indexOf('resource');
    if (resIdx >= 1) {
      courseId = segs[resIdx - 1] || '';
      after = segs.slice(resIdx);
    } else {
      after = segs.slice(1);
    }
  }
  const resourceIdx = after.indexOf('resource');
  const pathType = resourceIdx >= 0 ? (after[resourceIdx + 1] || 'resource') : (after[0] || '');
  return { courseId, pathType };
}

/**
 * 从目标 URL 中提取业务参数。
 * @param {string} url
 * @returns {{courseId:string, agentId:string, libraryId:string, businessId:string}}
 */
function parseUrlParams(url) {
  const u = new URL(url);
  const { courseId } = parseAgentCoursePath(u.pathname);
  return {
    courseId,
    agentId: u.searchParams.get('agentId') || '',
    libraryId: u.searchParams.get('libraryId') || '',
    businessId: u.searchParams.get('businessId') || courseId,
    trainTaskId: u.searchParams.get('trainTaskId') || '',
    agentCode: u.searchParams.get('agentCode') || ''
  };
}

function defaultHeaders(cookieStr) {
  return {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/plain, */*',
    'Cookie': cookieStr,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    'Origin': 'https://hike-teaching-center.polymas.com',
    'Referer': 'https://hike-teaching-center.polymas.com/'
  };
}

async function post(pathname, body, cookieStr) {
  const resp = await fetch(API_BASE + pathname, {
    method: 'POST',
    headers: defaultHeaders(cookieStr),
    body: JSON.stringify(body)
  });
  const text = await resp.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { data = { raw: text }; }
  if (resp.status !== 200 || (data.code && data.code !== 200 && data.success !== true)) {
    throw new Error(`API ${pathname} 失败 (HTTP ${resp.status}): ${text.substring(0, 400)}`);
  }
  return data;
}

function uploadHeaders(cookieStr) {
  return {
    Accept: 'application/json, text/plain, */*',
    Cookie: cookieStr,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    Origin: 'https://hike-teaching-center.polymas.com',
    Referer: 'https://hike-teaching-center.polymas.com/'
  };
}

function getUploadData(response) {
  const data = response && response.data;
  if (!data || typeof data !== 'object') throw new Error('图片上传响应缺少 data');
  const ossUrl = String(data.ossUrl || data.url || '').trim();
  if (!/^https:\/\//i.test(ossUrl)) throw new Error('图片上传响应缺少有效的 HTTPS 图片地址');
  const fileId = String(data.fileId || data.fid || '').trim();
  return {
    fileId,
    ossUrl,
    fileName: String(data.fileName || data.originFileName || '').trim(),
    suffix: String(data.suffix || '').trim(),
    contentType: String(data.contentType || '').trim()
  };
}

/** 上传一张已转换为浏览器格式的图片；只使用平台固定接口。 */
async function uploadImageAsset(opts) {
  const cookieStr = String(opts.cookieStr || '').trim();
  if (!cookieStr) throw new Error('图片上传缺少 Cookie');
  const prepared = opts.prepared || {};
  const bytes = Buffer.isBuffer(prepared.bytes) ? prepared.bytes : Buffer.from(prepared.bytes || '');
  if (!bytes.length) throw new Error('图片内容为空');
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`图片 ${prepared.fileName || ''} 超过 ${MAX_IMAGE_BYTES / 1024 / 1024}MB 限制`);
  const params = new URLSearchParams();
  if (opts.folderId) params.set('folderId', String(opts.folderId));
  params.set('hidden', '0');
  params.set('syncLibrary', '1');
  const suffix = params.toString() ? `?${params.toString()}` : '';
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: prepared.mime || 'image/png' }), prepared.fileName || 'homework-image.png');
  form.append('showName', prepared.fileName || 'homework-image.png');
  form.append('identifyCode', crypto.randomUUID());
  form.append('size', String(bytes.length));
  if (opts.courseId) form.append('courseId', String(opts.courseId));
  if (opts.term != null) form.append('term', String(opts.term));
  const resp = await fetch(API_BASE + IMAGE_UPLOAD_PATH + suffix, {
    method: 'POST',
    headers: uploadHeaders(cookieStr),
    body: form
  });
  const text = await resp.text();
  let data;
  try { data = JSON.parse(text); } catch (error) { data = null; }
  if (resp.status !== 200 || !data || data.code !== 200 || data.success === false) {
    throw new Error(`图片上传失败 (HTTP ${resp.status}): ${String(text || '').slice(0, 400)}`);
  }
  return getUploadData(data);
}

/** 上传 DOCX 中的全部图片，按内容去重，并返回 id → ossUrl 映射。 */
async function uploadImageAssets(assets, opts = {}) {
  const list = Array.isArray(assets) ? assets : [];
  if (!list.length) return { map: {}, uploaded: 0, total: 0, bytes: 0 };
  const cred = opts.cookieStr ? { cookieStr: opts.cookieStr } : parseCredentials(opts.cookieFile, opts.jwtFile);
  let totalBytes = 0;
  const map = {};
  const byHash = new Map();
  let uploaded = 0;
  for (const asset of list) {
    const prepared = prepareAsset(asset);
    totalBytes += Number(prepared.size || 0);
    if (totalBytes > MAX_IMAGE_TOTAL_BYTES) {
      throw new Error(`文档图片总大小超过 ${MAX_IMAGE_TOTAL_BYTES / 1024 / 1024}MB 限制`);
    }
    const hash = crypto.createHash('sha256').update(prepared.bytes).digest('hex');
    let uploadedData = byHash.get(hash);
    if (!uploadedData) {
      uploadedData = await uploadImageAsset({
        cookieStr: cred.cookieStr,
        prepared,
        folderId: opts.folderId,
        courseId: opts.courseId,
        term: opts.term
      });
      byHash.set(hash, uploadedData);
      uploaded += 1;
    }
    map[asset.id] = {
      ...uploadedData,
      widthPx: asset.widthPx,
      heightPx: asset.heightPx,
      sourceContentType: asset.contentType,
      sourceExt: asset.ext
    };
    if (typeof opts.onProgress === 'function') opts.onProgress(uploaded, list.length, asset);
  }
  return { map, uploaded, total: list.length, bytes: totalBytes };
}

/**
 * 创建题卷批阅 Agent 实例（草稿，不发布）。
 * @param {object} opts
 * @param {string} opts.url 目标页面 URL
 * @param {string} opts.cookieFile cookie 文件
 * @param {string} [opts.jwtFile] jwt 文件
 * @param {string} opts.instanceName 批阅名称
 * @param {string} opts.desc 批阅描述（aiDesc 为 true 时优先使用平台 AI；平台返回空/过短内容时作为本地保底）
 * @param {boolean} [opts.aiDesc] 是否调用平台 AI 生成批阅描述（等效点击页面"AI生成"按钮，默认 true）
 * @param {object} [opts.businessConfig] 模块配置（默认使用 businessConfigDefault.json）
 * @param {number} [opts.term] 学期（默认 20271）
 * @returns {Promise<{instanceNid:string, calls:object[]}>}
 */
async function createAgent(opts) {
  const cred = parseCredentials(opts.cookieFile, opts.jwtFile);
  const p = parseUrlParams(opts.url);
  if (!p.agentId || !p.courseId) throw new Error('URL 中缺少 agentId/courseId 参数');
  if (!cred.userNid) throw new Error('无法从 Cookie/JWT 解析 userNid，请检查凭据');
  if (!cred.schoolId) throw new Error('无法从 AI-POLY-UINFO 解析 schoolId');

  const term = opts.term || 20271;
  const aiDesc = opts.aiDesc !== false;
  const businessConfig = opts.businessConfig || JSON.parse(fs.readFileSync(path.join(__dirname, 'businessConfigDefault.json'), 'utf8'));
  const avatar = opts.avatar || cred.avatar || 'https://prod-polymas.oss-cn-hangzhou.aliyuncs.com/polymas-basic-resource/YkX3ld/UugXaA_RoEV0G/687f6069e4b0dfaaab9bbbaf.png';

  const calls = [];
  // 1. 创建 agent 实例
  const createBody = {
    businessType: 'SMART_AGENT_COURSE',
    agentRefNid: p.agentId,
    userId: cred.userNid,
    schoolId: cred.schoolId,
    businessConfig: JSON.stringify(businessConfig),
    avatar,
    instanceName: opts.instanceName,
    desc: '',
    courseId: p.courseId,
    term
  };
  const createResp = await post('/agents/v1/create/agent', createBody, cred.cookieStr);
  calls.push({ api: 'agents/v1/create/agent', body: createBody, resp: createResp });
  const instanceNid = createResp.data;
  if (!instanceNid) throw new Error('create/agent 未返回 instanceNid: ' + JSON.stringify(createResp).substring(0, 300));

  // 2. 创建课程关联
  const refBody = {
    courseId: p.courseId,
    agentId: p.agentId,
    agentInstanceId: instanceNid,
    businessType: 'course',
    businessId: p.businessId,
    agentType: 'agent_mark',
    term
  };
  const refResp = await post('/basic-course/courseAgent/createRef', refBody, cred.cookieStr);
  calls.push({ api: 'basic-course/courseAgent/createRef', body: refBody, resp: refResp });

  // 3. 生成批阅描述（等效页面"AI生成"按钮）：call/tool 按名称生成
  let desc = aiDesc ? '' : (opts.desc || '');
  if (aiDesc) {
    try {
      const toolBody = {
        userNid: cred.userNid,
        toolCode: DESC_TOOL_CODE,
        flowData: { agentInstanceName: opts.instanceName, agentType: inferAgentType(opts.url), text: '' },
        fileList: [],
        courseId: p.courseId,
        term
      };
      const toolResp = await post('/agents/v1/call/tool', toolBody, cred.cookieStr);
      calls.push({ api: 'agents/v1/call/tool', body: toolBody, resp: toolResp });
      const generatedDesc = String((toolResp.data && toolResp.data.text) || '').trim();
      // 平台偶尔会返回空字符串或只有“请填写…”的短壳；不要把本地可用说明覆盖掉。
      desc = generatedDesc.length > 20 ? generatedDesc : String(opts.desc || '').trim();
    } catch (e) {
      calls.push({ api: 'agents/v1/call/tool (生成失败)', error: e.message });
      desc = opts.desc || '';
    }
  }

  // 4. 更新名称与描述
  const updBody = {
    agentInstanceNid: instanceNid,
    ignoreNull: true,
    avatar,
    instanceName: opts.instanceName,
    desc,
    businessConfig: null,
    courseId: p.courseId,
    term
  };
  const updResp = await post('/agents/v1/update/agent', updBody, cred.cookieStr);
  calls.push({ api: 'agents/v1/update/agent', body: updBody, resp: updResp });

  // 5. 更新课程关联（草稿 isPublish=0）
  const updRefBody = {
    courseId: p.courseId,
    agentId: p.agentId,
    agentInstanceId: instanceNid,
    version: 1,
    createUser: '1',
    libraryFolderId: p.libraryId,
    isPublish: 0,
    businessType: 'course',
    businessId: p.businessId,
    agentType: 'agent_mark',
    term
  };
  const updRefResp = await post('/basic-course/courseAgent/updateRef', updRefBody, cred.cookieStr);
  calls.push({ api: 'basic-course/courseAgent/updateRef', body: updRefBody, resp: updRefResp });

  return { instanceNid, desc, calls };
}

/**
 * 更新已有 Agent 实例（编辑模式：URL 带 instanceNid 时使用，不创建新草稿）。
 * @param {object} opts
 * @param {string} opts.cookieFile
 * @param {string} [opts.jwtFile]
 * @param {string} opts.instanceNid 实例 ID
 * @param {string} opts.instanceName 批阅名称
 * @param {string} [opts.desc] 批阅描述（留空保留原值）
 * @param {object} [opts.businessConfig] 评分配置（scoreItems/dimensions 等）
 * @param {string} opts.courseId
 * @param {number} [opts.term]
 * @returns {Promise<{instanceNid:string, calls:object[]}>}
 */
async function updateAgent(opts) {
  const cred = parseCredentials(opts.cookieFile, opts.jwtFile);
  if (!cred.userNid) throw new Error('无法从 Cookie/JWT 解析 userNid，请检查凭据');

  const term = opts.term || 20271;
  const avatar = opts.avatar || cred.avatar || 'https://prod-polymas.oss-cn-hangzhou.aliyuncs.com/polymas-basic-resource/YkX3ld/UugXaA_RoEV0G/687f6069e4b0dfaaab9bbbaf.png';

  const calls = [];
  const updBody = {
    agentInstanceNid: opts.instanceNid,
    ignoreNull: true,
    avatar,
    instanceName: opts.instanceName,
    businessConfig: opts.businessConfig ? JSON.stringify(opts.businessConfig) : null,
    courseId: opts.courseId,
    term
  };
  // ignoreNull 只有在字段缺省/null 时才会保留旧值；不能用空字符串覆盖已有批阅描述。
  if (opts.desc != null && String(opts.desc).trim()) updBody.desc = String(opts.desc).trim();
  const updResp = await post('/agents/v1/update/agent', updBody, cred.cookieStr);
  calls.push({ api: 'agents/v1/update/agent', body: updBody, resp: updResp });

  return { instanceNid: opts.instanceNid, desc: opts.desc || '', calls };
}

module.exports = {
  createAgent,
  updateAgent,
  uploadImageAsset,
  uploadImageAssets,
  parseUrlParams,
  parseAgentCoursePath,
  API_BASE,
  IMAGE_UPLOAD_PATH,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_TOTAL_BYTES
};
