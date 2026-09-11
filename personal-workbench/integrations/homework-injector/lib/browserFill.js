// browserFill.js — 用 Playwright 打开目标网页并按格式填写表单
// 支持：批阅名称 + （批阅描述 | 逐项评分 scoreItems）
const fs = require('fs');
const path = require('path');

function loadChromium() {
  try {
    return require('playwright-core').chromium;
  } catch (error) {
    throw new Error('浏览器注入模式需要安装 playwright-core。请执行 npm install playwright-core，或改用 API 模式。');
  }
}

function readCookies(cookieFile) {
  const cookieStr = fs.readFileSync(cookieFile, 'utf8').trim();
  return cookieStr.split(';').map(part => {
    const [name, ...rest] = part.trim().split('=');
    return { name: name.trim(), value: rest.join('=').trim(), domain: '.polymas.com', path: '/' };
  }).filter(c => c.name && c.value);
}

/** 向 ProseMirror 编辑器插入纯文本或 HTML（先点击聚焦目标编辑器）。 */
async function insertIntoEditor(page, editorLocator, value, options = {}) {
  if (!value) return;
  await editorLocator.click();
  if (options.html) {
    const html = String(value);
    const text = String(options.text || html.replace(/<[^>]+>/g, ' '));
    await page.evaluate(({ html: htmlValue, text: textValue }) => {
      const el = document.activeElement;
      if (!el || !el.isContentEditable) return;
      // Tiptap/ProseMirror 会正常消费 paste 事件，保留 img 节点及其 URL。
      const transfer = new DataTransfer();
      transfer.setData('text/html', htmlValue);
      transfer.setData('text/plain', textValue);
      el.dispatchEvent(new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: transfer
      }));
      if (!el.querySelector('img')) {
        document.execCommand('insertHTML', false, htmlValue);
      }
    }, { html: html, text });
  } else {
    await page.evaluate((t) => {
    const el = document.activeElement;
    if (!el || !el.isContentEditable) return;
    const ok = document.execCommand('insertText', false, t);
    if (!ok) {
      el.textContent = t;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: t }));
    }
    }, String(value));
  }
  await page.waitForTimeout(400);
}

/**
 * 浏览器模式：打开页面并填写。
 * @param {object} opts
 * @param {string} opts.url
 * @param {string} opts.cookieFile
 * @param {{name:string, description?:string, scoreItems?:Array}} opts.fill
 * @param {string} [opts.attachFile]
 * @param {string[]} [opts.actions]
 * @param {boolean} [opts.clickSave]
 * @param {object} [opts.browserCfg]
 */
async function fillForm(opts) {
  const { url, cookieFile, fill, attachFile, actions = [], clickSave = true, browserCfg } = opts;
  const browser = await loadChromium().launch({
    executablePath: browserCfg.chromePath,
    headless: browserCfg.headless !== false,
    args: ['--no-sandbox', '--disable-blink-features=AutomationControlled']
  });
  try {
    const context = await browser.newContext({
      viewport: browserCfg.viewport || { width: 1440, height: 900 },
      locale: 'zh-CN'
    });
    await context.addCookies(readCookies(cookieFile));
    const page = await context.newPage();

    const apiLog = [];
    page.on('request', req => {
      if ((req.resourceType() === 'xhr' || req.resourceType() === 'fetch') && req.url().includes('cloudapi') && req.method() === 'POST') {
        const u = req.url().replace('https://cloudapi.polymas.com', '');
        const body = req.postData() || '';
        const isAgentApi = /agents\/v1\/(create|update)\/agent/.test(u);
        apiLog.push({ url: u, body: isAgentApi ? body : body.substring(0, 200) });
      }
    });

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(e => console.warn('goto 警告:', e.message));
    await page.waitForTimeout(browserCfg.waitAfterLoadMs || 12000);

    const inputs = [];

    // 1. 填批阅名称
    const nameInput = page.locator('input[placeholder*="名称"]').first();
    await nameInput.waitFor({ state: 'visible', timeout: 45000 }).catch(() => {});
    if (await nameInput.count()) {
      await nameInput.fill(fill.name || '');
      inputs.push({ field: '批阅名称', value: await nameInput.inputValue() });
    } else {
      throw new Error('未找到"批阅名称"输入框');
    }

    let aiDescriptionText = '';
    // 1.5 点击「AI生成」：平台根据批阅名称自动生成批阅描述
    if (opts.aiGenerate !== false) {
      console.log('[browser] 点击 AI生成（按名称生成批阅描述）...');
      // 等名称输入同步到 Vue model 后再点
      await page.waitForTimeout(1200);
      const aiBtn = page.getByText('AI生成', { exact: true }).first();
      try {
        // 用 DOM click 兜底（防止按钮被遮挡）
        await aiBtn.click({ timeout: 8000 }).catch(async () => {
          await page.evaluate(() => {
            const els = [...document.querySelectorAll('span,button,div')].filter(el => (el.textContent || '').trim() === 'AI生成' && el.getBoundingClientRect().width > 0);
            if (els.length) els[els.length - 1].click();
          });
        });
        inputs.push({ action: '点击 AI生成' });
        // 等待平台生成描述（流式，最长约 60 秒），轮询批阅描述编辑器出现内容
        const editor = page.locator('.ProseMirror[contenteditable="true"]').first();
        let descText = '';
        for (let i = 0; i < 30; i++) {
          await page.waitForTimeout(2000);
          descText = await editor.evaluate(el => (el.textContent || el.innerText || '').trim()).catch(() => '');
          if (descText.length > 20) break;
        }
        aiDescriptionText = descText;
        inputs.push({ action: 'AI生成 描述', chars: descText.length, preview: descText.substring(0, 80) });
      } catch (e) {
        inputs.push({ action: `点击 AI生成 失败: ${e.message.split('\n')[0]}` });
      }
    }

    // 没有启用平台 AI，或 AI 生成失败/只返回了空壳时，写入本地确定性描述。
    // 使用 fill 而不是追加，避免平台已经写入的残留文字与保底描述拼接。
    const fallbackDescription = String(fill.description || '').trim();
    if (fallbackDescription && (opts.aiGenerate === false || aiDescriptionText.length <= 20)) {
      const editor = page.locator('.ProseMirror[contenteditable="true"]').first();
      await editor.waitFor({ state: 'visible', timeout: 45000 }).catch(() => {});
      if (await editor.count()) {
        await editor.fill(fallbackDescription).catch(async () => {
          await insertIntoEditor(page, editor, fallbackDescription);
        });
        const descText = await editor.evaluate(el => (el.textContent || el.innerText || '').trim()).catch(() => fallbackDescription);
        inputs.push({ field: '批阅描述', chars: descText.length, source: '本地默认' });
      }
    }

    const scoreItems = fill.scoreItems && fill.scoreItems.length ? fill.scoreItems : null;
    const dimensions = fill.dimensions && fill.dimensions.length ? fill.dimensions : null;
    if (fill.gradedScores && fill.gradedScores.length) {
      throw new Error('梯度评分暂不支持浏览器模式填写（分档 UI 较复杂），请改用 API 模式：--mode api');
    }
    if (scoreItems || dimensions) {
      // ===== 逐项评分 / 维度评分 填充（共用逻辑）=====
      const isDim = !!dimensions;
      const items = dimensions || scoreItems;
      const addBtnText = isDim ? '添加评分维度' : '添加评分标准';
      const rowLabel = isDim ? '维度' : '评分项';

      // 2. 进入批阅配置 tab
      console.log('[browser] 点击 批阅配置 tab');
      await page.getByText('批阅配置', { exact: true }).first().click({ timeout: 8000 }).catch(e => { throw new Error('无法点击"批阅配置"tab: ' + e.message.split('\n')[0]); });
      await page.waitForTimeout(2500);

      // 3. 确认模块已展开（.scores-wrapper 存在）
      const scoresWrapper = page.locator('.module-config .scores-wrapper').first();
      await scoresWrapper.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
      console.log('[browser] scores-wrapper 就绪');

      // 4. 补足行数（注意：页面有行数上限，实测约 10 行）
      const want = items.length;
      if (want > 10) {
        throw new Error(`${rowLabel}数量 ${want} 超过页面上限（约 10 行）。请改用 API 模式：--mode api（不受此限制）。`);
      }
      let rowCount = await page.locator('.module-config .score-item-wrapper').count().catch(() => 0);
      let safety = 0;
      while (rowCount < want && safety < want * 2) {
        // 按钮是嵌套结构且可能被遮挡，直接派发 DOM click 事件
        await page.evaluate((btnText) => {
          const spans = [...document.querySelectorAll('span')].filter(el => (el.textContent || '').trim() === btnText);
          if (spans.length) spans[spans.length - 1].click();
        }, addBtnText);
        await page.waitForTimeout(700);
        rowCount = await page.locator('.module-config .score-item-wrapper').count().catch(() => rowCount);
        safety++;
      }
      console.log(`[browser] ${rowLabel}行数: ${rowCount}（目标 ${want}）`);
      inputs.push({ field: `${rowLabel}行数`, value: `${rowCount}（目标 ${want}）` });

      // 5. 逐行填写
      const rows = page.locator('.module-config .score-item-wrapper');
      const n = Math.min(rowCount, want);
      for (let i = 0; i < n; i++) {
        const row = rows.nth(i);
        const item = items[i];
        // 名称 / 维度名
        const nameInp = row.locator('input[placeholder*="名称"]').first();
        await nameInp.fill(String(isDim ? item.evaluationDimension : item.scoreItemName || '')).catch(() => {});
        // 分值
        const scoreInp = row.locator('input[type="number"]').first();
        const mark = isDim ? item.dimensionFullMark : item.scoreItemFullMark;
        if (mark != null) {
          await scoreInp.fill(String(mark)).catch(() => {});
        }
        // 展开行（hidden-wrapper 需要展开才能编辑描述/题干）
        const isExpanded = await row.locator('.hidden-wrapper.is-expand').count().catch(() => 0) > 0;
        if (!isExpanded) {
          await row.locator('.expand-wrapper').first().click({ timeout: 3000 }).catch(() => {});
          await page.waitForTimeout(500);
        }
        // 编辑器：维度只有 1 个（维度描述）；评分项有 2 个（题干 + 细则）
        const editors = row.locator('.ProseMirror[contenteditable="true"]');
        if (isDim) {
          if (await editors.count() > 0) {
            await insertIntoEditor(page, editors.nth(0), String(item.evaluationDescription || ''));
          }
        } else {
          if (await editors.count() > 0) {
            const stem = String(item.questionStem || '');
            await insertIntoEditor(page, editors.nth(0), stem, {
              html: /<img\b/i.test(stem) || /<(?:p|em|strong|sub|sup|br)\b/i.test(stem),
              text: stem.replace(/<[^>]+>/g, ' ')
            });
          }
          if (await editors.count() > 1) {
            await insertIntoEditor(page, editors.nth(1), String(item.evaluationDescription || ''));
          }
        }
        if ((i + 1) % 5 === 0 || i === n - 1) console.log(`[browser] 已填 ${i + 1}/${n} 行`);
        inputs.push({
          row: i + 1,
          name: await nameInp.inputValue().catch(() => ''),
          score: mark,
          descChars: isDim ? (item.evaluationDescription || '').length : (item.evaluationDescription || '').length
        });
      }
      inputs.push({ field: isDim ? '维度评分' : '逐项评分', value: `已填写 ${n} 个${rowLabel}` });
    }

    // 6. 附件上传
    if (attachFile && fs.existsSync(attachFile)) {
      const fileInput = page.locator('input[type="file"]').first();
      if (await fileInput.count()) {
        await fileInput.setInputFiles(attachFile);
        inputs.push({ field: '附件上传', value: path.basename(attachFile) });
      }
    }

    // 7. 点击"保存"持久化（页面在名称填完时会自动创建草稿，此时数据未写入，必须显式保存）
    const wantSave = clickSave !== false && !actions.includes('保存');
    if (wantSave) {
      const saveBtn = page.getByText('保存', { exact: true }).first();
      try {
        await saveBtn.click({ timeout: 8000 });
        inputs.push({ action: '点击 保存' });
        await page.waitForTimeout(6000);
      } catch (e) {
        inputs.push({ action: `点击 保存 失败: ${e.message.split('\n')[0]}` });
      }
    }

    // 8. 其他操作按钮
    for (const act of actions) {
      const btn = page.getByText(act, { exact: true }).first();
      try {
        await btn.click({ timeout: 5000 });
        inputs.push({ action: `点击 ${act}` });
        await page.waitForTimeout(3000);
      } catch (e) {
        inputs.push({ action: `点击 ${act} 失败: ${e.message.split('\n')[0]}` });
      }
    }

    const shot = path.join(__dirname, '..', 'inject_result.png');
    await page.screenshot({ path: shot, fullPage: true }).catch(() => {});

    const text = await page.evaluate(() => document.body.innerText).catch(() => '');
    return {
      ok: true,
      url: page.url(),
      inputs,
      text: (text || '').substring(0, 3000),
      screenshot: shot,
      apiCalls: apiLog.slice(0, 40)
    };
  } finally {
    await browser.close().catch(() => {});
  }
}

module.exports = { fillForm };
