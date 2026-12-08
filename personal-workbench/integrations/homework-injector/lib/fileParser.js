// fileParser.js — 解析常见作业/试卷文档为纯文本
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { extractDocxRich, DOCX_IMAGE_SCHEME, escapeHtml } = require('./docxAssets');

const EXT_TEXT = new Set(['.txt', '.csv', '.log', '.json', '.html', '.htm']);
// Markdown 单独一类：它的 ![alt](path) 图片引用要提取成图片资产，
// 走和 DOCX 相同的「上传平台 → HTTPS 回填题干」链路，不能当纯文本原样注入。
const EXT_MARKDOWN = new Set(['.md', '.markdown']);
const EXT_DOCX = new Set(['.docx']);
const EXT_PDF = new Set(['.pdf']);

function decodeBuffer(buf) {
  // 优先 UTF-8；若含 BOM 直接剥掉；GBK 中文场景常见于 .txt
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.toString('utf8').replace(/^\uFEFF/, '');
  }
  const utf8 = buf.toString('utf8');
  // 简单检测：UTF-8 解码后无替换字符则视为 UTF-8
  if (!utf8.includes('\uFFFD')) return utf8;
  // 尝试 GBK 解码
  try {
    const { TextDecoder } = require('util');
    const gbk = new TextDecoder('gbk');
    return gbk.decode(buf);
  } catch (e) {
    return utf8;
  }
}

async function parseTxt(filePath) {
  const buf = fs.readFileSync(filePath);
  return decodeBuffer(buf);
}

const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const MARKDOWN_IMAGE_EXT = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.bmp', 'image/bmp']
]);

// 解析 Markdown 里一条图片引用的目标路径。
// 只接受指向 md 同目录或其子目录的相对路径：注入链路会把文件内容读出来上传，
// 必须和 safe-paths 的 fail-closed 思路一致，不能让 ../ 或绝对路径读到任意文件。
function resolveMarkdownImagePath(rawTarget, baseDir) {
  const target = String(rawTarget || '').trim().replace(/^<|>$/g, '');
  if (!target) return { ok: false, reason: 'empty' };
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    // data: / http: / https: 等协议引用：本轮不下载外部资源
    return { ok: false, reason: 'remote', target };
  }
  if (path.isAbsolute(target)) return { ok: false, reason: 'outside', target };
  let decoded = target;
  try { decoded = decodeURIComponent(target); } catch (e) { decoded = target; }
  const resolvedBase = path.resolve(baseDir);
  const resolved = path.resolve(resolvedBase, decoded);
  const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;
  if (resolved !== resolvedBase && !resolved.startsWith(prefix)) {
    return { ok: false, reason: 'outside', target: decoded };
  }
  return { ok: true, absPath: resolved, target: decoded };
}

// 去掉 Markdown 的行内标记，保留文字与题号结构
function stripMarkdownInline(md) {
  return String(md || '')
    // 保留一级标题的 # 前缀：core.js 的 extractDocumentTitle 依赖 ^#␠ 识别文档标题，
    // 剥掉会让批阅描述丢掉书名而回退成文件名。其余层级标题的井号照常去掉。
    .replace(/^\s{0,3}#{2,6}\s*/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s{0,3}(?:---+|\*\*\*+|___+)\s*$/gm, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function parseMarkdown(filePath) {
  const text = decodeBuffer(fs.readFileSync(filePath));
  const baseDir = path.dirname(path.resolve(filePath));
  const prefix = path.basename(filePath).replace(/\.[^.]+$/, '').replace(/[^\w一-鿿-]+/g, '-').slice(0, 24) || 'md';
  const assets = [];
  const missing = [];
  const outside = [];
  const remote = [];
  let imageIndex = 0;

  // 先把图片语法替换成 docx-image:// 占位，正文其余部分保持原样
  const replaced = text.replace(MARKDOWN_IMAGE_RE, (match, altRaw, targetRaw) => {
    const located = resolveMarkdownImagePath(targetRaw, baseDir);
    if (!located.ok) {
      if (located.reason === 'outside') outside.push(located.target || String(targetRaw));
      else if (located.reason === 'remote') remote.push(located.target || String(targetRaw));
      return match;
    }
    if (!fs.existsSync(located.absPath) || !fs.statSync(located.absPath).isFile()) {
      missing.push(located.target);
      return match;
    }
    const ext = path.extname(located.absPath).toLowerCase();
    const contentType = MARKDOWN_IMAGE_EXT.get(ext);
    if (!contentType) {
      missing.push(located.target + '（不支持的图片格式 ' + (ext || '无扩展名') + '）');
      return match;
    }
    imageIndex += 1;
    const id = 'md-' + prefix + '-' + imageIndex;
    const altText = String(altRaw || '').trim() || ('文档图片' + imageIndex);
    assets.push({
      id,
      bytes: fs.readFileSync(located.absPath),
      contentType,
      ext: ext.replace(/^\./, ''),
      altText,
      widthPx: null,
      heightPx: null
    });
    return '<img src="' + DOCX_IMAGE_SCHEME + id + '" alt="' + escapeHtml(altText) + '" data-docx-asset="' + id + '" />';
  });

  // 缺图/越界/远程引用都要明确报错中止，不能静默丢图：
  // 注入是一次性写入平台的动作，悄悄少几张图比直接失败更难发现。
  const problems = [];
  if (missing.length) problems.push('找不到图片文件：' + missing.join('、'));
  if (outside.length) problems.push('图片路径超出文档所在目录，已拒绝：' + outside.join('、'));
  if (remote.length) problems.push('暂不支持网络或内嵌图片引用：' + remote.join('、'));
  if (problems.length) {
    throw new Error(path.basename(filePath) + ' 的图片无法全部解析，已中止注入。' + problems.join('；') + '。请确认图片文件与 Markdown 放在同一目录（或其子目录）后重试。');
  }

  // 按空行切块，产出与 DOCX 同形的 richBlocks（html + text + assetIds）
  const richBlocks = [];
  for (const chunk of replaced.split(/\n{2,}/)) {
    const block = chunk.trim();
    if (!block) continue;
    const assetIds = [];
    for (const m of block.matchAll(/data-docx-asset="([^"]+)"/g)) assetIds.push(m[1]);
    const plain = stripMarkdownInline(block.replace(/<img\b[^>]*>/gi, '').trim());
    if (!assetIds.length && !plain) continue;
    richBlocks.push({
      html: assetIds.length && !plain ? block : '<p>' + block.replace(/\n/g, '<br />') + '</p>',
      text: plain,
      assetIds
    });
  }

  // 题干纯文本里不保留图片语法，避免把 Markdown 图片语法注入成可见文字
  const plainText = stripMarkdownInline(replaced.replace(/<img\b[^>]*>/gi, ''));
  return {
    text: normalizeQuestionMarkers(plainText),
    assets,
    imageCount: assets.length,
    mediaCount: assets.length,
    extractor: 'markdown',
    richBlocks,
    richHtml: richBlocks.map((block) => block.html).join('\n'),
    warnings: []
  };
}

function looksNumbered(text) {
  return scanQuestionMarkers(text).length > 0;
}

const QUESTION_MARKER_RE = /^[ \t]*(?:(?:第[ \t]*(\d{1,3}(?:[ \t]*-[ \t]*\d{1,3})?)[ \t]*题)|((?:\d{1,3})[ \t]*-[ \t]*(?:\d{1,3}))|(\d{1,3})\\?[.、．]|([零〇一二三四五六七八九十百千万萬亿]+)、)(?=[ \t]|[：:。．、,，A-Za-z\u4e00-\u9fff（(]|$)/gm;

const CHINESE_NUMBER_MAP = {
  零: 0, 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5,
  六: 6, 七: 7, 八: 8, 九: 9
};

function chineseNumeralToNumber(value) {
  const raw = String(value || '');
  if (!raw) return null;
  const units = { 十: 10, 百: 100, 千: 1000, 万: 10000, 萬: 10000, 亿: 100000000 };
  let total = 0;
  let section = 0;
  let number = 0;
  let seen = false;
  for (const ch of raw) {
    if (CHINESE_NUMBER_MAP[ch] != null) {
      number = CHINESE_NUMBER_MAP[ch];
      seen = true;
      continue;
    }
    const unit = units[ch];
    if (!unit) return null;
    seen = true;
    if (unit >= 10000) {
      section += number;
      total += (section || 1) * unit;
      section = 0;
      number = 0;
    } else {
      section += (number || 1) * unit;
      number = 0;
    }
  }
  return seen ? total + section + number : null;
}

/** 统一识别混排题号，保留原文位置，供候选选择和题目切分共用。 */
function scanQuestionMarkers(text) {
  const src = String(text || '');
  const markers = [];
  const re = new RegExp(QUESTION_MARKER_RE.source, QUESTION_MARKER_RE.flags);
  let m;
  while ((m = re.exec(src)) !== null) {
    const no = m[1] || m[2] || m[3] || chineseNumeralToNumber(m[4]);
    if (no == null) continue;
    markers.push({
      no: String(no).replace(/\s+/g, ''),
      index: m.index,
      end: re.lastIndex,
      raw: m[0],
      style: m[1] ? '第N题' : (m[2] ? 'N-N' : (m[3] ? 'N.punct' : '中文序号'))
    });
  }
  return markers;
}

function chapterNumberParts(no) {
  const match = String(no || '').match(/^(\d+)-(\d+)$/);
  return match ? { prefix: match[1], sub: Number(match[2]) } : null;
}

/**
 * 章节题号很像科学计数法的一部分。只过滤题号后紧跟拉丁字母的情况
 * （例如 OCR 把「10^-9 C」拆成「10-9c」），不限制换行后的正常题干，
 * 因为有些题目的 OCR 首行本身就是「= 100 N/C」或「+q」。
 */
function isLikelyChapterMarker(text, marker) {
  const after = String(text || '').slice(marker.end);
  return !/^[ \t]*[A-Za-z]/.test(after);
}

/** OCR 常把题号只保留在“如题10一9图/题10一9图”的图注引用中。 */
function scanInlineChapterMarkers(text, prefix, presentNos) {
  const source = String(text || '');
  const escapedPrefix = String(prefix || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    `(?:如题|题)[ \\t]*${escapedPrefix}[ \\t]*(?:一|[-‐‑–—·．。•⋅])[ \\t]*(\\d{1,3})(?=[ \\t]*图)`,
    'g'
  );
  const seen = new Set();
  const out = [];
  let match;
  while ((match = re.exec(source)) !== null) {
    const no = `${prefix}-${match[1]}`;
    if (presentNos.has(no) || seen.has(no)) continue;
    seen.add(no);
    // 这类引用通常嵌在题干句子中，而不是独立的题号行。把合成标记
    // 设为当前行的零宽起点，切题时保留“如图所示”之前的题干上下文。
    const lineStart = Math.max(source.lastIndexOf('\n', match.index - 1), source.lastIndexOf('\r', match.index - 1)) + 1;
    out.push({
      no,
      index: lineStart,
      end: lineStart,
      raw: match[0],
      style: 'inline-chapter-ref',
      synthetic: true
    });
  }
  return out;
}

/** 删除同题号重复项，并丢弃章节序列中明显回退的公式/引用伪标记。 */
function pruneChapterMarkers(markers) {
  const ordered = (markers || []).map(marker => chapterNumberParts(marker.no)).filter(Boolean);
  const forward = ordered.slice(1).filter((parts, index) => parts.sub >= ordered[index].sub).length;
  const pruneRegression = ordered.length >= 5 && forward >= (ordered.length - 1) * 0.6;
  const seen = new Set();
  let maxSub = 0;
  return markers.filter((marker) => {
    const parts = chapterNumberParts(marker.no);
    if (!parts) return false;
    if (seen.has(marker.no) || (pruneRegression && parts.sub < maxSub)) return false;
    seen.add(marker.no);
    maxSub = Math.max(maxSub, parts.sub);
    return true;
  });
}

/**
 * OCR 以图片为主的 DOCX 时，Mammoth 富文本块没有题号，无法直接把图片
 * 绑定到题目。Python 侧返回逐图片片段后，在同一份归一化文本中定位题号，
 * 再把每张图片归到当前题目；这样题干最终仍可写入真实图片 URL。
 */
function assignOcrImageRefs(segments, assets) {
  const source = Array.isArray(segments) ? segments : [];
  const list = Array.isArray(assets) ? assets : [];
  if (!source.length || !list.length) return {};

  const sentinel = '\uE000PW_SEG_';
  const endSentinel = '\uE001';
  const decorated = source.map((segment, index) => (
    `${sentinel}${index}${endSentinel}\n${String(segment && segment.text || '')}`
  )).join('\n');
  const normalized = normalizeQuestionMarkers(decorated);
  const markers = selectQuestionMarkers(normalized);
  if (!markers.length) return {};

  const starts = [];
  const startRe = new RegExp(`${sentinel}(\\d+)${endSentinel}`, 'g');
  let startMatch;
  while ((startMatch = startRe.exec(normalized)) !== null) {
    starts.push({ index: startMatch.index, segmentIndex: Number(startMatch[1]) });
  }
  const segmentForIndex = (index) => {
    let lo = 0;
    let hi = starts.length - 1;
    let answer = starts.length ? starts[0].segmentIndex : 0;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (starts[mid].index <= index) {
        answer = starts[mid].segmentIndex;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return answer;
  };
  const markerBySegment = new Map();
  markers.forEach((marker) => {
    const segmentIndex = segmentForIndex(marker.index);
    if (!markerBySegment.has(segmentIndex)) markerBySegment.set(segmentIndex, []);
    markerBySegment.get(segmentIndex).push(marker);
  });
  markerBySegment.forEach(items => items.sort((a, b) => a.index - b.index));

  const refs = {};
  const add = (no, assetId) => {
    if (!no || !assetId) return;
    if (!refs[no]) refs[no] = [];
    if (!refs[no].includes(assetId)) refs[no].push(assetId);
  };
  const pending = [];
  let currentNo = '';
  const flushPending = () => {
    if (!currentNo || !pending.length) return;
    pending.splice(0).forEach(assetId => add(currentNo, assetId));
  };
  let fallbackImageIndex = 0;
  source.forEach((segment, segmentIndex) => {
    (markerBySegment.get(segmentIndex) || []).forEach(marker => {
      currentNo = String(marker.no || '').replace(/\s+/g, '');
      flushPending();
    });
    if (!segment || segment.kind !== 'image') return;
    const rawIndex = Number(segment.imageIndex);
    const assetIndex = Number.isInteger(rawIndex) && rawIndex > 0
      ? rawIndex - 1
      : fallbackImageIndex;
    fallbackImageIndex += 1;
    const asset = list[assetIndex];
    if (!asset || !asset.id) return;
    if (currentNo) add(currentNo, asset.id);
    else pending.push(asset.id);
  });
  // 文档开头的封面/首图可能早于第一张题号图片，归入首题而不丢失。
  if (pending.length) {
    const firstNo = markers[0] && String(markers[0].no || '').replace(/\s+/g, '');
    if (firstNo) pending.splice(0).forEach(assetId => add(firstNo, assetId));
  }
  return refs;
}

/**
 * 章节习题的 OCR 文本里经常会出现公式行（如「16-2」）或解题步骤编号。
 * 当同一章节前缀的题号形成明显主簇时，只把该主簇当作题目候选；
 * 普通的 1. / 第1题 文档不受影响。
 */
function selectQuestionMarkers(text) {
  const source = String(text || '');
  const markers = scanQuestionMarkers(source);
  const chapterMarkers = markers
    .filter(marker => /^\d+-\d+$/.test(String(marker.no)))
    .filter(marker => isLikelyChapterMarker(source, marker));
  if (chapterMarkers.length < 5) return markers;
  const prefixCount = {};
  chapterMarkers.forEach(marker => {
    const prefix = String(marker.no).split('-')[0];
    prefixCount[prefix] = (prefixCount[prefix] || 0) + 1;
  });
  const ranked = Object.entries(prefixCount).sort((a, b) => b[1] - a[1]);
  const best = ranked[0];
  if (!best || best[1] < 5 || best[1] < chapterMarkers.length * 0.4) return markers;
  const selected = pruneChapterMarkers(
    chapterMarkers
      .filter(marker => String(marker.no).startsWith(`${best[0]}-`))
      .sort((a, b) => a.index - b.index || a.end - b.end)
  );
  const presentNos = new Set(selected.map(marker => String(marker.no)));
  // 先补上 OCR 只在“如题…图”中留下的章节题号，再按文档位置去重。
  const inline = scanInlineChapterMarkers(source, best[0], presentNos);
  return pruneChapterMarkers(
    [...selected, ...inline].sort((a, b) => a.index - b.index || a.end - b.end)
  );
}

function normalizeQuestionMarkers(text) {
  let normalized = String(text || '')
    // Mammoth Markdown 会把行首的「1.」转义成「1\\.」，恢复为可识别题号。
    .replace(/^([ \t]*\d{1,3})\\([.、．])/gm, '$1$2');
  // OCR 常把章节题号中的连接符识别成全角点/中点，并在两侧插入空格。
  normalized = normalized
    .replace(/^(\s*)([1-9]\d?|20)[ \t]*[·．。•⋅][ \t]*([1-9]|[1-3]\d)(?!\d)/gm, '$1$2-$3')
    .replace(/题[ \t]*([1-9]\d?|20)[ \t]*[·．。•⋅][ \t]*([1-9]|[1-3]\d)(?!\d)/g, '题$1-$2')
    // 图片 OCR 可能把题号粘在上一句末尾（如“均匀10 · 20带电细线”）。
    // 仅对点/中点分隔的章节号补行首，且避开“如题10 · 20图”引用。
    .replace(/(?<!题)([1-9]\d?|20)[ \t]*[·．。•⋅][ \t]*([1-9]|[1-3]\d)(?=[\u4e00-\u9fff]|[ \t]*\r?\n)/g, '\n$1-$2')
    // Windows OCR 会把「-5」误识为「巧」；只在题号行/题号短语中修复，避免改动科学计数法。
    .replace(/^(\s*)([1-9]\d?|20)[ \t]*巧(?![ \t]*[A-Za-z\d])/gm, '$1$2-5')
    .replace(/题[ \t]*([1-9]\d?|20)[ \t]*巧(?![ \t]*[A-Za-z\d])/g, '题$1-5');
  return normalized;
}

function stripMdKeepLists(md) {
  return String(md || '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/(?<!\d)\*(.*?)\*/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt) => `\n[文档图片${alt ? `：${alt}` : ''}]\n`)
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeHtmlEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** 把 Word HTML 列表转成 "1. xxx"，避免自动编号在纯文本里丢失 */
function htmlToNumberedText(html) {
  let s = String(html || '');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<img\b[^>]*>/gi, (tag) => {
    const alt = (tag.match(/\balt=["']([^"']*)["']/i) || [])[1] || '';
    return `\n[文档图片${alt ? `：${alt}` : ''}]\n`;
  });
  const counters = [];
  let out = '';
  const re = /<\/?(?:ol|ul|li|br|p|div|h[1-6]|tr|table)[^>]*>/gi;
  let last = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    out += s.slice(last, m.index);
    last = re.lastIndex;
    const tag = m[0].toLowerCase();
    if (tag.startsWith('<ol')) { counters.push(0); out += '\n'; }
    else if (tag.startsWith('</ol')) { counters.pop(); out += '\n'; }
    else if (tag.startsWith('<ul') || tag.startsWith('</ul')) out += '\n';
    else if (tag.startsWith('<li')) {
      if (counters.length) {
        counters[counters.length - 1] += 1;
        out += `\n${counters[counters.length - 1]}. `;
      } else out += '\n- ';
    } else {
      out += '\n';
    }
  }
  out += s.slice(last);
  out = out.replace(/<[^>]+>/g, '');
  return normalizeQuestionMarkers(decodeHtmlEntities(out).replace(/\n{3,}/g, '\n\n').trim());
}

async function parseDocx(filePath) {
  const mammoth = require('mammoth');
  let mdText = '';
  let htmlText = '';
  let rawText = '';
  let richHtml = '';
  let richBlocks = [];
  let assets = [];
  const messages = [];
  try {
    const md = await mammoth.convertToMarkdown({ path: filePath });
    mdText = stripMdKeepLists(md.value || '');
    messages.push(...(md.messages || []));
  } catch (e) { /* 部分版本无 markdown */ }
  try {
    const rich = await extractDocxRich(filePath);
    richHtml = rich.html || '';
    richBlocks = Array.isArray(rich.blocks) ? rich.blocks : [];
    assets = Array.isArray(rich.assets) ? rich.assets : [];
    htmlText = htmlToNumberedText(richHtml);
    messages.push(...(rich.messages || []));
  } catch (e) {
    // 非 DOCX/旧 Mammoth 版本回退为普通 HTML 提取；不会阻断题号解析。
    try {
      const html = await mammoth.convertToHtml({ path: filePath });
      htmlText = htmlToNumberedText(html.value || '');
      messages.push(...(html.messages || []));
    } catch (inner) { /* ignore */ }
  }
  const raw = await mammoth.extractRawText({ path: filePath });
  rawText = normalizeQuestionMarkers((raw.value || '').trim());
  messages.push(...(raw.messages || []));

  const candidates = [
    { kind: 'html', text: htmlText },
    { kind: 'raw', text: rawText },
    { kind: 'markdown', text: normalizeQuestionMarkers(mdText) }
  ].filter(c => c.text);
  const scoreCandidate = (candidate) => {
    const markers = scanQuestionMarkers(candidate.text);
    const unique = new Set(markers.map(m => m.no));
    let continuity = 0;
    const numeric = [...unique].map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    for (let i = 1; i < numeric.length; i += 1) {
      if (numeric[i] === numeric[i - 1] + 1) continuity += 1;
    }
    // 题号覆盖优先；同分优先 HTML（能恢复自动编号和图片占位），再是 raw、Markdown。
    const kindBonus = candidate.kind === 'html' ? 3 : (candidate.kind === 'raw' ? 2 : 1);
    return markers.length * 100 + unique.size * 10 + continuity + kindBonus;
  };
  const selected = candidates.sort((a, b) => scoreCandidate(b) - scoreCandidate(a))[0] || { kind: 'none', text: '' };
  const mammothBest = selected.text.trim();
  const mediaCount = await countDocxMedia(filePath);
  const plainLen = mammothBest.replace(/解：/g, '').replace(/\s+/g, '').length;
  const imageCount = assets.length || Math.max(
    (mdText.match(/\[文档图片/g) || []).length,
    (htmlText.match(/\[文档图片/g) || []).length
  );
  const warningTexts = [...new Set(messages.map(m => String(m.message || '').trim()).filter(Boolean))];
  if (mediaCount >= 5 && (plainLen < 400 || !looksNumbered(mammothBest))) {
    try {
      console.log(`▶ 文档含 ${mediaCount} 张图片且可提取文字很少（${plainLen} 字），开始对图片 OCR…`);
      const ocrResult = await ocrDocxWithPython(filePath);
      const ocrText = typeof ocrResult === 'string' ? ocrResult : String(ocrResult && ocrResult.text || '');
      if (ocrText && ocrText.length > mammothBest.length) {
        console.log(`▶ OCR 完成，文本 ${ocrText.length} 字`);
        return {
          text: normalizeQuestionMarkers(ocrText),
          warnings: warningTexts,
          mediaCount,
          imageCount,
          extractor: 'ocr',
          richHtml,
          richBlocks,
          assets,
          ocrImageRefsByQuestion: assignOcrImageRefs(
            ocrResult && typeof ocrResult === 'object' ? ocrResult.segments : [],
            assets
          )
        };
      }
    } catch (e) {
      console.log('▶ OCR 失败，回退 Word 纯文本:', e.message);
    }
  }
  return {
    text: mammothBest,
    warnings: warningTexts,
    mediaCount,
    imageCount,
    extractor: selected.kind,
    richHtml,
    richBlocks,
    assets
  };
}

async function countDocxMedia(filePath) {
  try {
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(fs.readFileSync(filePath));
    return Object.keys(zip.files).filter(name => /^word\/media\/[^/]+$/i.test(name)).length;
  } catch (e) {
    return 0;
  }
}

function ocrDocxWithPython(filePath) {
  return new Promise((resolve, reject) => {
    const script = path.join(__dirname, 'ocrDocx.py');
    const pyCommand = String(
      process.env.PERSONAL_WORKBENCH_INJECTOR_PYTHON
      || process.env.PERSONAL_WORKBENCH_PYTHON
      || 'python'
    ).trim() || 'python';
    const pyEnv = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' };
    delete pyEnv.PYTHONHOME;
    delete pyEnv.PYTHONPATH;
    const py = spawn(pyCommand, ['-u', script, filePath, '--segments'], {
      windowsHide: true,
      env: pyEnv
    });
    let out = '';
    let err = '';
    py.stdout.on('data', d => { out += d.toString('utf8'); });
    py.stderr.on('data', d => {
      const s = d.toString('utf8');
      err += s;
      process.stderr.write(s);
    });
    const timer = setTimeout(() => {
      py.kill();
      reject(new Error('OCR 超时（超过 15 分钟）'));
    }, 15 * 60 * 1000);
    py.on('error', e => {
      clearTimeout(timer);
      reject(e);
    });
    py.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error((err || 'OCR 失败').slice(-400)));
      else {
        const output = (out || '').trim();
        try {
          const parsed = JSON.parse(output);
          resolve({
            text: String(parsed && parsed.text || '').trim(),
            segments: Array.isArray(parsed && parsed.segments) ? parsed.segments : []
          });
        } catch (e) {
          // 兼容旧 sidecar/缓存输出：文本解析仍可继续，只是无法做图片归属。
          resolve({ text: output, segments: [] });
        }
      }
    });
  });
}

/**
 * pdfjs 在 Node 中也会初始化 DOMMatrix/ImageData/Path2D。pdf-parse 会尝试从
 * @napi-rs/canvas 补齐这些对象，但可选的 Windows 原生包若未安装完整，它只
 * 打印 warning 后继续加载，最终留下难以理解的 “DOMMatrix is not defined”。
 * 在加载 pdf-parse 前主动验证并补齐运行时，使残缺安装得到可操作的错误提示。
 */
function ensurePdfRuntime() {
  let canvas;
  try {
    canvas = require('@napi-rs/canvas');
  } catch (error) {
    const wrapped = new Error(
      'PDF 解析组件安装不完整（缺少 Windows Canvas 运行库）。请在项目根目录执行 npm install --prefix integrations/homework-injector 补齐依赖。'
    );
    wrapped.code = 'PDF_RUNTIME_MISSING';
    wrapped.cause = error;
    throw wrapped;
  }

  const requiredGlobals = ['DOMMatrix', 'ImageData', 'Path2D'];
  requiredGlobals.forEach((name) => {
    if (typeof globalThis[name] === 'undefined' && typeof canvas[name] !== 'undefined') {
      globalThis[name] = canvas[name];
    }
  });
  const missing = requiredGlobals.filter(name => typeof globalThis[name] === 'undefined');
  if (missing.length) {
    const error = new Error(`PDF 解析组件不兼容，缺少运行时对象：${missing.join(', ')}`);
    error.code = 'PDF_RUNTIME_INCOMPATIBLE';
    throw error;
  }
}

async function parsePdf(filePath) {
  ensurePdfRuntime();
  const pdfParse = require('pdf-parse');
  const buf = fs.readFileSync(filePath);
  // pdf-parse v2（类 API）或 v1（函数 API）兼容
  if (typeof pdfParse === 'function') {
    const data = await pdfParse(buf);
    return (data.text || '').trim();
  }
  if (pdfParse.PDFParse) {
    const parser = new pdfParse.PDFParse({ data: new Uint8Array(buf) });
    try {
      const result = await parser.getText();
      return (result.text || '').trim();
    } finally {
      await parser.destroy();
    }
  }
  throw new Error('pdf-parse 版本不受支持');
}

function normalizeDisplayName(value, fallback) {
  const raw = String(value || '').replace(/[\u0000]/gu, '').trim();
  if (!raw) return fallback;
  // 显示名只允许作为标签流转，不参与文件访问；剥离路径和残留临时前缀。
  return path.basename(raw) || fallback;
}

/**
 * 解析文件为纯文本。支持 txt/md/docx/pdf。
 * @param {string} filePath
 * @param {{displayName?: string}} [options]
 * @returns {Promise<{text: string, ext: string, name: string}>}
 */
async function parseFile(filePath, options = {}) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) throw new Error(`文件不存在: ${abs}`);
  const ext = path.extname(abs).toLowerCase();
  const name = normalizeDisplayName(options.displayName, path.basename(abs));
  let text;
  let metadata = {};
  if (EXT_MARKDOWN.has(ext)) {
    const parsed = await parseMarkdown(abs);
    text = parsed.text;
    metadata = parsed;
  } else if (EXT_TEXT.has(ext)) {
    text = await parseTxt(abs);
  } else if (EXT_DOCX.has(ext)) {
    const parsed = await parseDocx(abs);
    text = parsed.text;
    metadata = parsed;
  } else if (EXT_PDF.has(ext)) {
    text = await parsePdf(abs);
  } else {
    throw new Error(`暂不支持的文件格式: ${ext}（支持 txt/md/docx/pdf）`);
  }
  if (!text || !text.trim()) throw new Error('文件内容为空，无法解析出文本');
  return { text: text.trim(), ext, name, ...metadata };
}

/**
 * 解析多个文件并拼接。每个文件用标题分隔，便于大模型区分题目与答案。
 * @param {string|string[]} filePaths
 * @param {{displayNames?: string[]}} [options]
 * @returns {Promise<{text:string, name:string, ext:string, files:Array<{text:string, ext:string, name:string}>}>}
 */
async function parseFiles(filePaths, options = {}) {
  const paths = (Array.isArray(filePaths) ? filePaths : [filePaths])
    .map(p => String(p || '').trim())
    .filter(Boolean);
  if (!paths.length) throw new Error('缺少文件');
  const files = [];
  const displayNames = Array.isArray(options.displayNames) ? options.displayNames : [];
  for (let i = 0; i < paths.length; i += 1) {
    files.push(await parseFile(paths[i], { displayName: displayNames[i] }));
  }
  if (files.length === 1) {
    return { text: files[0].text, name: files[0].name, ext: files[0].ext, files };
  }
  const text = files.map((f, i) => `===== 文档${i + 1}《${f.name}》 =====\n${f.text}`).join('\n\n');
  const name = files.map(f => f.name.replace(/\.[^.]+$/, '')).join(' + ') + path.extname(files[0].name);
  return { text, name, ext: files.map(f => f.ext).join(','), files };
}

module.exports = {
  parseFile, parseFiles, htmlToNumberedText, parseMarkdown, resolveMarkdownImagePath,
  scanQuestionMarkers, selectQuestionMarkers, normalizeQuestionMarkers,
  assignOcrImageRefs, ensurePdfRuntime
};
