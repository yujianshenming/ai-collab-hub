// Markdown 图片注入回归：md 里 ![alt](figures/x.png) 必须被提取为图片资产，
// 走 docx 已有的「上传平台 → HTTPS 地址回填题干」链路，而不是把 Markdown
// 字面量原样注入（原实现 md 走 parseTxt 纯文本分支，图片语法整段留在题干里）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseFile } = require('../integrations/homework-injector/lib/fileParser');
const { DOCX_IMAGE_SCHEME, renderRichBlocks } = require('../integrations/homework-injector/lib/docxAssets');

// 1x1 PNG，用于构造真实可读的图片文件
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64'
);

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-img-'));
  const figures = path.join(root, 'figures');
  fs.mkdirSync(figures);
  fs.writeFileSync(path.join(figures, 'A-choice.png'), PNG_1X1);
  fs.writeFileSync(path.join(figures, 'A-calc1.png'), PNG_1X1);
  return { root, figures };
}

test('md 的相对路径图片被提取为资产，题干不再残留 Markdown 字面量', async () => {
  const { root } = makeFixture();
  const mdPath = path.join(root, '评分细则.md');
  fs.writeFileSync(mdPath, [
    '# 测试卷 · 评分细则',
    '',
    '### 第1题（20分）',
    '',
    '原卷单选题如下。',
    '',
    '![A卷单项选择题](figures/A-choice.png)',
    '',
    '**参考答案**：1 选 C。',
    '',
    '### 第2题（12分）',
    '',
    '![A卷计算第1题](figures/A-calc1.png)',
    '',
    '求解电流。',
    ''
  ].join('\n'), 'utf8');

  const parsed = await parseFile(mdPath);

  // 两张图都成为资产，且带真实字节
  assert.equal(Array.isArray(parsed.assets), true, 'md 解析结果应带 assets');
  assert.equal(parsed.assets.length, 2);
  for (const asset of parsed.assets) {
    assert.ok(asset.id, '资产需要稳定 id');
    assert.ok(Buffer.isBuffer(asset.bytes) && asset.bytes.length > 0, '资产需要真实字节');
    assert.equal(asset.contentType, 'image/png');
  }
  assert.equal(parsed.imageCount, 2);

  // alt 文本被保留，便于题干可读与审计
  const altTexts = parsed.assets.map((asset) => asset.altText);
  assert.ok(altTexts.includes('A卷单项选择题'), `alt 应保留，实际 ${JSON.stringify(altTexts)}`);
  assert.ok(altTexts.includes('A卷计算第1题'), `alt 应保留，实际 ${JSON.stringify(altTexts)}`);

  // 题干文本里不得残留 Markdown 图片字面量（这正是用户看到的问题）
  assert.ok(!/!\[/.test(parsed.text), `题干不应残留 Markdown 图片语法：${parsed.text.slice(0, 200)}`);
  assert.ok(!/figures\//.test(parsed.text), `题干不应残留相对路径：${parsed.text.slice(0, 200)}`);

  // richBlocks 用 docx-image:// 占位，与 docx 链路同形，才能复用上传与回填
  assert.equal(Array.isArray(parsed.richBlocks), true, 'md 应产出 richBlocks');
  const blockHtml = parsed.richBlocks.map((block) => block.html).join('');
  assert.ok(blockHtml.includes(DOCX_IMAGE_SCHEME), 'richBlocks 应以 docx-image:// 引用图片');
  for (const asset of parsed.assets) {
    assert.ok(blockHtml.includes(asset.id), `richBlocks 应引用资产 ${asset.id}`);
  }

  // 上传后的 HTTPS 地址能正确回填（模拟 uploadImageAssets 的返回）
  const assetMap = {};
  for (const asset of parsed.assets) {
    assetMap[asset.id] = { ossUrl: `https://example.com/${asset.id}.png` };
  }
  const rendered = renderRichBlocks(parsed.richBlocks, assetMap, { allowUnresolved: false });
  assert.ok(rendered.includes('https://example.com/'), '回填后应出现平台 HTTPS 地址');
  assert.ok(!rendered.includes(DOCX_IMAGE_SCHEME), '回填后不应残留本地占位协议');

  // 文字内容本身不能丢
  assert.ok(parsed.text.includes('原卷单选题如下'));
  assert.ok(parsed.text.includes('求解电流'));

  fs.rmSync(root, { recursive: true, force: true });
});

test('缺图时报错中止，并在错误里列出缺哪些', async () => {
  const { root } = makeFixture();
  const mdPath = path.join(root, '缺图.md');
  fs.writeFileSync(mdPath, [
    '### 第1题（20分）',
    '',
    '![存在的图](figures/A-choice.png)',
    '',
    '![丢失的图](figures/not-there.png)',
    '',
    '![另一张丢失的](figures/also-missing.png)',
    ''
  ].join('\n'), 'utf8');

  await assert.rejects(
    () => parseFile(mdPath),
    (error) => {
      const message = String(error && error.message || error);
      assert.ok(/not-there\.png/.test(message), `错误应列出缺失文件，实际：${message}`);
      assert.ok(/also-missing\.png/.test(message), `错误应列出全部缺失文件，实际：${message}`);
      assert.ok(!/A-choice\.png/.test(message), `不应把存在的图列为缺失：${message}`);
      return true;
    }
  );

  fs.rmSync(root, { recursive: true, force: true });
});

test('不含图片的 md 行为不变，仍为纯文本解析', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-noimg-'));
  const mdPath = path.join(root, '纯文字.md');
  fs.writeFileSync(mdPath, '### 第1题（10分）\n\n求电压 U。\n', 'utf8');

  const parsed = await parseFile(mdPath);
  assert.ok(parsed.text.includes('求电压 U'));
  assert.equal(parsed.assets === undefined || parsed.assets.length === 0, true, '无图时不应产出资产');

  fs.rmSync(root, { recursive: true, force: true });
});

test('图片路径不得逃出 md 所在目录', async () => {
  const { root } = makeFixture();
  const outside = path.join(os.tmpdir(), `md-outside-${process.pid}.png`);
  fs.writeFileSync(outside, PNG_1X1);
  const mdPath = path.join(root, '越界.md');
  // 用相对路径向上逃逸到 md 目录之外
  fs.writeFileSync(mdPath, `### 第1题（10分）\n\n![越界](../${path.basename(outside)})\n`, 'utf8');

  await assert.rejects(
    () => parseFile(mdPath),
    (error) => {
      const message = String(error && error.message || error);
      assert.ok(/越界|超出|目录/.test(message), `应拒绝目录外引用，实际：${message}`);
      return true;
    }
  );

  fs.rmSync(root, { recursive: true, force: true });
  try { fs.rmSync(outside, { force: true }); } catch {}
});
