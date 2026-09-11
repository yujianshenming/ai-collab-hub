// docxAssets.js — 从 DOCX 提取图片资产与富文本块。
//
// Mammoth 负责把 Word 的布局转换为 HTML；本模块只补充两件事：
// 1. 给每张图片分配稳定的本地 asset id，避免把 data URI 直接塞进提示词/API；
// 2. 从 OOXML 读取图片显示尺寸，并把 EMF/WMF 转成浏览器可显示的 PNG。
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DOCX_IMAGE_SCHEME = 'docx-image://';
const VECTOR_TYPES = new Set(['image/x-emf', 'image/emf', 'image/x-wmf', 'image/wmf']);
const RASTER_TYPES = new Map([
  ['image/png', { ext: 'png', mime: 'image/png' }],
  ['image/jpeg', { ext: 'jpg', mime: 'image/jpeg' }],
  ['image/jpg', { ext: 'jpg', mime: 'image/jpeg' }],
  ['image/gif', { ext: 'gif', mime: 'image/gif' }],
  ['image/webp', { ext: 'webp', mime: 'image/webp' }]
]);

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function hashFileName(filePath) {
  return crypto.createHash('sha1').update(path.resolve(filePath)).digest('hex').slice(0, 10);
}

function parseAttributes(fragment) {
  const attrs = {};
  const re = /([:\w-]+)\s*=\s*["']([^"']*)["']/g;
  let match;
  while ((match = re.exec(fragment || '')) !== null) attrs[match[1]] = decodeXml(match[2]);
  return attrs;
}

function parseRelationships(xml) {
  const map = new Map();
  const re = /<Relationship\b[^>]*>/g;
  let match;
  while ((match = re.exec(String(xml || ''))) !== null) {
    const attrs = parseAttributes(match[0]);
    if (attrs.Id && attrs.Target) {
      const target = attrs.Target.replace(/^\/+/, '');
      map.set(attrs.Id, target.startsWith('word/') ? target : `word/${target}`);
    }
  }
  return map;
}

function parseStyleDimension(style, key) {
  const match = String(style || '').match(new RegExp(`(?:^|;)\\s*${key}\\s*:\\s*([0-9.]+)\\s*(pt|px|in|cm|mm)?`, 'i'));
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = String(match[2] || 'pt').toLowerCase();
  if (unit === 'px') return value;
  if (unit === 'in') return value * 96;
  if (unit === 'cm') return value * 96 / 2.54;
  if (unit === 'mm') return value * 96 / 25.4;
  return value * 96 / 72;
}

function firstDescendant(node, names) {
  const wanted = new Set(names);
  const stack = [node];
  while (stack.length) {
    const current = stack.shift();
    if (!current || !current.childNodes) continue;
    for (let i = 0; i < current.childNodes.length; i += 1) {
      const child = current.childNodes[i];
      if (!child || child.nodeType !== 1) continue;
      if (wanted.has(child.nodeName)) return child;
      stack.push(child);
    }
  }
  return null;
}

function imageLayout(node) {
  // Modern DrawingML stores the size on wp:inline/wp:anchor/wp:extent in EMU.
  let current = node;
  while (current) {
    const extent = firstDescendant(current, ['wp:extent', 'a:ext']);
    if (extent) {
      const cx = Number(extent.getAttribute('cx'));
      const cy = Number(extent.getAttribute('cy'));
      if (cx > 0 && cy > 0) return { widthPx: cx / 9525, heightPx: cy / 9525 };
    }
    const style = current.getAttribute && current.getAttribute('style');
    const widthPx = parseStyleDimension(style, 'width');
    const heightPx = parseStyleDimension(style, 'height');
    if (widthPx && heightPx) return { widthPx, heightPx };
    current = current.parentNode;
  }
  return {};
}

function parseImageLayouts(documentXml, relsXml) {
  // @xmldom/xmldom is already bundled with Mammoth. Keeping this parser local
  // avoids adding a second DOCX dependency to the sidecar.
  let DOMParser;
  try {
    ({ DOMParser } = require('@xmldom/xmldom'));
  } catch (error) {
    return [];
  }
  const rels = parseRelationships(relsXml);
  const doc = new DOMParser({ errorHandler: { warning() {}, error() {}, fatalError() {} } })
    .parseFromString(String(documentXml || ''), 'application/xml');
  const events = [];
  const visit = (node) => {
    if (!node || node.nodeType !== 1) return;
    if (node.nodeName === 'a:blip' || node.nodeName === 'v:imagedata') {
      const relId = node.getAttribute('r:embed') || node.getAttribute('r:id') || node.getAttribute('o:relid');
      if (relId && rels.has(relId)) {
        const layout = imageLayout(node);
        events.push({ relId, mediaPath: rels.get(relId), ...layout });
      }
    }
    if (node.childNodes) {
      for (let i = 0; i < node.childNodes.length; i += 1) visit(node.childNodes[i]);
    }
  };
  visit(doc.documentElement);
  return events;
}

function imageTagAssetId(tag) {
  const match = String(tag || '').match(/\b(?:data-docx-asset|src)\s*=\s*["'](?:docx-image:\/\/)?([^"']+)["']/i);
  return match ? decodeXml(match[1]) : '';
}

function htmlEntities(value) {
  return String(value || '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function htmlFragmentText(fragment) {
  let value = String(fragment || '');
  value = value.replace(/<br\s*\/?>/gi, '\n');
  value = value.replace(/<img\b[^>]*>/gi, (tag) => {
    const id = imageTagAssetId(tag);
    return id ? `[文档图片：${id}]` : '[文档图片]';
  });
  value = value.replace(/<[^>]+>/g, '');
  return htmlEntities(value).replace(/\u00a0/g, ' ').replace(/\r/g, '');
}

function collectAssetIds(html) {
  const ids = [];
  const re = /<img\b[^>]*>/gi;
  let match;
  while ((match = re.exec(String(html || ''))) !== null) {
    const id = imageTagAssetId(match[0]);
    if (id) ids.push(id);
  }
  return ids;
}

// Word sometimes exposes the source file path as an image alt value. Never
// copy that local path into the platform payload; keep only a short label.
function normalizeAltText(value, fallback = '文档图片') {
  const text = htmlEntities(String(value || '')).trim();
  if (!text || text.length > 80 || /[\\/]/.test(text) || /^[A-Za-z]:/.test(text)) {
    return fallback;
  }
  return text;
}

/** 把 Mammoth HTML 分割为保留原始标签的段落块。 */
function htmlToRichBlocks(html) {
  const source = String(html || '');
  const blocks = [];
  const blockRe = /<(p|h[1-6]|li|div|tr|table)\b[^>]*>[\s\S]*?<\/\1>/gi;
  let last = 0;
  let match;
  const push = (fragment) => {
    const raw = String(fragment || '').trim();
    if (!raw || !/<img\b/i.test(raw) && !htmlFragmentText(raw).trim()) return;
    blocks.push({ html: raw, text: htmlFragmentText(raw), assetIds: collectAssetIds(raw) });
  };
  while ((match = blockRe.exec(source)) !== null) {
    push(source.slice(last, match.index));
    push(match[0]);
    last = blockRe.lastIndex;
  }
  push(source.slice(last));
  return blocks;
}

function richBlocksToText(blocks) {
  return (blocks || []).map(block => String(block.text || '').trim()).filter(Boolean).join('\n');
}

function normalizeImageMime(contentType, ext) {
  const type = String(contentType || '').toLowerCase();
  if (RASTER_TYPES.has(type)) return RASTER_TYPES.get(type);
  const cleanExt = String(ext || '').toLowerCase().replace(/^\./, '');
  if (cleanExt === 'jpg' || cleanExt === 'jpeg') return { ext: 'jpg', mime: 'image/jpeg' };
  if (cleanExt === 'png') return { ext: 'png', mime: 'image/png' };
  if (cleanExt === 'gif') return { ext: 'gif', mime: 'image/gif' };
  if (cleanExt === 'webp') return { ext: 'webp', mime: 'image/webp' };
  return { ext: cleanExt || 'bin', mime: type || 'application/octet-stream' };
}

function runVectorRenderer(inputPath, outputPath) {
  const script = path.join(__dirname, 'render-vector.ps1');
  if (!fs.existsSync(script)) throw new Error('缺少 EMF/WMF 栅格化脚本');
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-InputPath', inputPath, '-OutputPath', outputPath
  ], { windowsHide: true, encoding: 'utf8', timeout: 120000, maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0 || !fs.existsSync(outputPath)) {
    const detail = String(result.stderr || result.stdout || '').trim().slice(-500);
    throw new Error(`矢量图片转 PNG 失败${detail ? `：${detail}` : ''}`);
  }
}

function rasterizeVector(buffer, ext) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homework-injector-vector-'));
  const inputPath = path.join(tempDir, `source.${ext}`);
  const outputPath = path.join(tempDir, 'image.png');
  try {
    fs.writeFileSync(inputPath, buffer);
    runVectorRenderer(inputPath, outputPath);
    return fs.readFileSync(outputPath);
  } finally {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (error) { /* best effort */ }
  }
}

function prepareAsset(asset) {
  if (asset.prepared) return asset.prepared;
  const originalMime = String(asset.contentType || '').toLowerCase();
  const originalExt = String(asset.ext || '').toLowerCase().replace(/^\./, '');
  const vector = VECTOR_TYPES.has(originalMime) || originalExt === 'emf' || originalExt === 'wmf' || originalExt === 'x-emf' || originalExt === 'x-wmf';
  let bytes = Buffer.isBuffer(asset.bytes) ? asset.bytes : Buffer.from(asset.bytes || '');
  let format = normalizeImageMime(originalMime, originalExt);
  if (vector) {
    bytes = rasterizeVector(bytes, originalExt.replace(/^x-/, '') || 'emf');
    format = { ext: 'png', mime: 'image/png' };
  }
  const fileName = `${asset.id}.${format.ext}`;
  asset.prepared = { ...format, fileName, bytes, size: bytes.length };
  return asset.prepared;
}

function imageTagIdAndAttrs(tag) {
  const source = String(tag || '');
  const idMatch = source.match(/\bdata-docx-asset\s*=\s*["']([^"']+)["']/i)
    || source.match(/\bsrc\s*=\s*["'](?:docx-image:\/\/)?([^"']+)["']/i);
  const altMatch = source.match(/\balt\s*=\s*["']([^"']*)["']/i);
  return { id: idMatch ? decodeXml(idMatch[1]) : '', alt: altMatch ? decodeXml(altMatch[1]) : '' };
}

/** 将图片占位 src 替换为平台返回的 HTTPS URL，并保留 DOCX 显示尺寸。 */
function renderRichBlocks(blocks, assetMap, options = {}) {
  const unresolved = options.allowUnresolved === true;
  return (blocks || []).map(block => {
    let html = String(block.html || '');
    html = html.replace(/<img\b[^>]*>/gi, (tag) => {
      const { id, alt } = imageTagIdAndAttrs(tag);
      const asset = (assetMap && assetMap[id]) || {};
      const url = asset.ossUrl || asset.url || (unresolved ? `${DOCX_IMAGE_SCHEME}${id}` : '');
      if (!url) return '';
      const width = Number(asset.widthPx);
      const height = Number(asset.heightPx);
      const sizeAttrs = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0
        ? ` width="${Math.round(width)}" height="${Math.round(height)}" style="max-width:100%;height:auto;vertical-align:middle;"`
        : ' style="max-width:100%;height:auto;vertical-align:middle;"';
      return `<img src="${escapeHtml(url)}" alt="${escapeHtml(normalizeAltText(alt))}"${sizeAttrs} />`;
    });
    return html;
  }).join('');
}

/**
 * 提取 DOCX 的富文本 HTML、块与图片二进制。
 * @param {string} filePath
 * @returns {Promise<{html:string,blocks:Array,assets:Array,messages:Array}>}
 */
async function extractDocxRich(filePath) {
  const mammoth = require('mammoth');
  const JSZip = require('jszip');
  const zip = await JSZip.loadAsync(fs.readFileSync(filePath));
  const documentXml = zip.file('word/document.xml') ? await zip.file('word/document.xml').async('string') : '';
  const relsXml = zip.file('word/_rels/document.xml.rels') ? await zip.file('word/_rels/document.xml.rels').async('string') : '';
  const layouts = parseImageLayouts(documentXml, relsXml);
  const prefix = hashFileName(filePath);
  const assets = [];
  let imageIndex = 0;
  const result = await mammoth.convertToHtml({ path: filePath }, {
    convertImage: mammoth.images.imgElement(async (image) => {
      imageIndex += 1;
      const id = `docx-${prefix}-${imageIndex}`;
      const bytes = await image.read('base64').then(value => Buffer.from(value, 'base64'));
      const layout = layouts[imageIndex - 1] || {};
      const ext = String(image.contentType || '').split('/').pop() || 'bin';
      const altText = normalizeAltText(image.altText, `文档图片${imageIndex}`);
      assets.push({
        id,
        bytes,
        contentType: image.contentType || '',
        ext,
        altText,
        widthPx: Number.isFinite(layout.widthPx) ? layout.widthPx : null,
        heightPx: Number.isFinite(layout.heightPx) ? layout.heightPx : null
      });
      return {
        src: `${DOCX_IMAGE_SCHEME}${id}`,
        alt: altText,
        'data-docx-asset': id
      };
    })
  });
  const html = result.value || '';
  const blocks = htmlToRichBlocks(html);
  return { html, blocks, assets, messages: result.messages || [] };
}

function removeLeadingQuestionMarker(html, marker) {
  const source = String(html || '');
  const token = String(marker || '').trim().replace(/\\([.、．])/g, '$1');
  if (!token) return source;
  const leadingTags = source.match(/^(?:\s*<[^>]+>\s*)*/)?.[0] || '';
  const rest = source.slice(leadingTags.length);
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return leadingTags + rest.replace(new RegExp(`^\\s*${escaped}\\s*[：:]?`), '');
}

module.exports = {
  DOCX_IMAGE_SCHEME,
  VECTOR_TYPES,
  htmlToRichBlocks,
  richBlocksToText,
  extractDocxRich,
  prepareAsset,
  renderRichBlocks,
  removeLeadingQuestionMarker,
  escapeHtml
};
