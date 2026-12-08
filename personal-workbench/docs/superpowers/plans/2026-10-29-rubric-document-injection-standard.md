# 评分细则文档 → 作业注入标准 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让文档直注模式按文档原文注入题干与评分项名称，不再被 DOCX 切题逻辑截断或改写成"第N题"。

**Architecture:** 四处独立改动，互不依赖：(1) `applySourceRichStems` 增加 `stemFromRich` 选项，文档直注模式下只追加图片、不覆盖题干文字；(2) 新增 `heading` 命名策略取标题原文；(3) UI 默认内容模式改为 `document-rubric` 并联动命名策略；(4) 导出 Markdown 用同一份题干原文与标题。题干从纯文本按行渲染为 HTML 段落后写入。

**Tech Stack:** Node.js CommonJS，`node:test` 单测，Playwright E2E，无打包器。

**Spec:** `docs/superpowers/specs/2026-10-29-rubric-document-injection-standard-design.md`

## Global Constraints

- **行尾必须保持各文件原样。** `core.js`、`renderer.js`、`index.html` 是 **CRLF**；`rubricDocumentParser.js`、`rubricMarkdown.js`、`docxAssets.js`、`tests/*.js`、`docs/**/*.md` 是 **LF**。每次脚本化编辑前后按字节核对（`python -c "d=open(F,'rb').read(); print(d.count(b'\r\n'), d.count(b'\n'))"`）。
- **中文注释**，变量用有意义的英文名，匹配项目现有风格。
- **手术级变更**：只改任务必需的行，不顺手重构相邻代码，不删除既有死代码。
- **不校验平台单项 100 分上限**（反目标）。工具不拦截、不警告、不改写分值。
- **不改 DOCX / OCR 链路的切题逻辑**，不改 IPC 契约，不新增通道。
- **测试必须用 `mode:'api'`**：`llm-only` 传 `useRich:false`，两个分支都不执行，题干本来就是对的，在那里加用例会一开始就绿。
- **heredoc 会吃掉一层反斜杠转义**（本仓库已两次踩中）。需要写含 `\n`、`\s` 等转义的代码时，用 Write 工具写 `.py` 脚本并用占位符令牌替换，不要用 shell heredoc。
- 每个任务结束前跑 `npm run check`；全部完成后跑 `npm test`。
- **不要运行 E2E 套件**（会弹 Electron 窗口并覆盖用户剪贴板），除非用户明确同意。Task 5 的 e2e 改动只写不跑，交付时说明。

## Review Focus

以下输入类别 spec 蕴含但无任务测试覆盖，按被真实用户踩中的可能性排序。每条的测试已挂到拥有该代码的任务上：

1. **`题目` 字段首行与标题只是部分相同**（如标题 `第一大题：单选题第1至10题`、首行 `单选题第1至10题`）——去重应基于规范化比较而非严格相等，否则重复行照样露出来。→ Task 1
2. **`题目` 字段只有一行且该行就是标题**——去重后题干变空，不应让空题干写进平台。→ Task 1
3. **题干文字含 HTML 元字符**（`<`、`&`，数学文档里 `x < 0`、`a & b` 常见）——按行渲染成 HTML 时必须转义，否则题干在平台上显示残缺或破版。→ Task 1
4. **两个标题重名**（同一文档里两个 `### 计算题（10分）`）——命名应补序号区分，不能产生两个同名评分项。→ Task 2
5. **非文档直注模式传入 `heading` 策略**——该模式下 question 上没有 `rubricDocument`，应回退到 `ordinal` 而不是产出空名称。→ Task 2

---

### Task 1: 文档直注模式下题干不再被富文本块覆盖

**Files:**
- Modify: `integrations/homework-injector/core.js`（`applySourceRichStems` 约 954-983 行、调用点约 1629-1632 行、`module.exports` 约 1833 行）
- Test: `tests/homework-injector-document-rubric.test.js`

**Interfaces:**
- Produces: `applySourceRichStems(scoreItems, questions, assetMap, options)` 新增 `options.stemFromRich`（布尔，默认 `true`）。为 `false` 时不用 `renderRichBlocks(q.richBlocks)` 覆盖 `item.questionStem`，改为：把 `item.questionStem` 的纯文本按行渲染成 HTML 段落，再把 `q.imageRefs` 的图片 HTML 追加到末尾。
- Produces: `applySourceRichStems` 加入 `module.exports`。
- Consumes: `renderRichBlocks(blocks, assetMap, options)`（`lib/docxAssets.js:281`）、`escapeHtml(value)`（同文件 `:22`，当前未导出，需一并导出或在 core.js 内联等价实现）。

- [ ] **Step 1: 写失败测试**

在 `tests/homework-injector-document-rubric.test.js` 末尾新增。用 `mode:'api'` + `createAgent` mock 捕获写入平台的 `scoreItems`。固定值取自 spec：题干须含全部小题，不是只含第 1 题。

```javascript
const MULTI_SUB_DOCUMENT = `# 测试评分细则

全卷 100 分

### 第一大题：单选题第1至3题（100分）

**题目**：单选题第1至3题

1. 【单选题】甲是（  ）. A. 对  B. 错
2. 【单选题】乙是（  ）. A. 对  B. 错
3. 【单选题】丙是（  ）. A. 对  B. 错

**参考答案**：1 选 A。2 选 B。3 选 A。

**得分点**：
- 第 1 小题选 A（40分）
- 第 2 小题选 B（30分）
- 第 3 小题选 A（30分）
`;

test('文档直注模式题干保留全部小题，不被富文本块切短', async () => {
  // 建临时目录写入 MULTI_SUB_DOCUMENT，runInject with mode:'api', type:'paper',
  // contentMode:'document-rubric', createAgent mock 捕获 options
  // 断言写入平台的第一个 scoreItem 的 questionStem：
  assert.match(stem, /甲是/);
  assert.match(stem, /乙是/);
  assert.match(stem, /丙是/);   // ← 修复前这条红
});

test('文档直注模式题干去掉与标题重复的首行', async () => {
  assert.doesNotMatch(stem, /^\s*(?:<p>)?单选题第1至3题/);
});

test('文档直注模式题干按行渲染为 HTML 段落并转义元字符', async () => {
  // 文档题干含 `设 x < 0 且 a & b`
  assert.match(stem, /<p>/);
  assert.match(stem, /x &lt; 0/);
  assert.match(stem, /a &amp; b/);
  assert.doesNotMatch(stem, /x < 0/);
});

test('题目字段只有标题一行时题干为空而非写入标题', async () => {
  // 文档 `**题目**：单选题` 后直接接 **参考答案**
  assert.equal(String(stem || '').trim(), '');
});

test('文档直注模式图片仍追加到题干末尾', async () => {
  // richBlocks 带 assetIds，uploadImageAssets mock 返回 {map:{'img-a':{ossUrl:'https://cdn/a.png'}}}
  assert.match(stem, /<img[^>]+https:\/\/cdn\/a\.png/);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/homework-injector-document-rubric.test.js`
Expected: 上述新用例中至少"保留全部小题""去掉重复首行""按行渲染"三条 FAIL。

- [ ] **Step 3: 实现**

在 `core.js` 的 `applySourceRichStems` 内：读 `options.stemFromRich !== false`。为 `false` 时跳过 `renderRichBlocks(q.richBlocks)` 覆盖分支，改走：按 `/\n/` 切行 → 丢弃空行 → 每行 `escapeHtml` 后包 `<p>…</p>` → 拼接；再按既有 `q.imageRefs` 分支（`:973-983`）追加图片 HTML。

去重首行：取 `q.rubricDocument && q.rubricDocument.name`，与题干首行做规范化比较（去空白、去 `**`、去首尾标点）后相同则丢弃该行。注意 Review Focus #1——标题 `第一大题：单选题第1至3题` 与首行 `单选题第1至3题` 只是部分相同，比较时须允许标题含冒号前缀。

调用点（`:1629`）传 `stemFromRich: !documentRubric`。

把 `applySourceRichStems` 加进 `module.exports`。`escapeHtml` 若选择复用 `docxAssets.js` 的实现，需在该文件 `module.exports` 中加上它。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/homework-injector-document-rubric.test.js`
Expected: 全部 PASS。

- [ ] **Step 5: 变异验证**

把 `stemFromRich: !documentRubric` 改回恒为 `true`，重跑：Expected "保留全部小题"转红。恢复。
再把去重首行那几行注释掉，重跑：Expected 只有"去掉重复首行"转红。恢复。

- [ ] **Step 6: `npm run check` + 行尾核对 + 提交**

```bash
npm run check
python -c "d=open('integrations/homework-injector/core.js','rb').read(); assert d.count(b'\r\n')==d.count(b'\n'), 'CRLF 被破坏'"
git add integrations/homework-injector/core.js integrations/homework-injector/lib/docxAssets.js tests/homework-injector-document-rubric.test.js
git commit -m "fix(injector): 文档直注模式题干按原文注入，不再被富文本块切短"
```

---

### Task 2: 标题原文命名策略

**Files:**
- Modify: `integrations/homework-injector/core.js`（`normalizeQuestionNamePolicy` 约 68-71 行、`assignScoreItemNames` 约 143-167 行、调用点约 1633 行、结果摘要约 1740 行）
- Test: `tests/homework-injector-document-rubric.test.js`

**Interfaces:**
- Consumes: Task 1 的改动（同文件，无接口依赖）。
- Produces: `normalizeQuestionNamePolicy(value)` 新增返回值 `'heading'`，别名 `['heading','title','doc-heading','标题','标题原文']`。
- Produces: `assignScoreItemNames(scoreItems, questions, policy)` 支持 `policy === 'heading'`：取 `q.rubricDocument.name` 作为 `item.scoreItemName`；重名时第二个及之后补序号（`单选题`、`单选题2`）；`rubricDocument` 缺失时回退 `第${no}题`。

- [ ] **Step 1: 写失败测试**

```javascript
test('标题原文命名策略使用文档标题而非第N题', async () => {
  // 复用 Task 1 的文档，namePolicy:'heading'
  assert.equal(platformItems[0].scoreItemName, '第一大题：单选题第1至3题');
});

test('标题重名时补序号区分', async () => {
  // 文档含两个 `### 计算题（50分）`
  assert.deepEqual(names, ['计算题', '计算题2']);
});

test('非文档直注模式传 heading 策略时回退为第N题', async () => {
  // contentMode:'full'（question 上无 rubricDocument），namePolicy:'heading'
  assert.equal(platformItems[0].scoreItemName, '第1题');
});

test('normalizeQuestionNamePolicy 接受标题原文别名', () => {
  assert.equal(normalizeQuestionNamePolicy('heading'), 'heading');
  assert.equal(normalizeQuestionNamePolicy('标题原文'), 'heading');
  assert.equal(normalizeQuestionNamePolicy('ordinal'), 'ordinal');
  assert.equal(normalizeQuestionNamePolicy(''), 'ordinal');
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/homework-injector-document-rubric.test.js`
Expected: 四条新用例 FAIL。

- [ ] **Step 3: 实现**

`normalizeQuestionNamePolicy` 加 `heading` 分支（全局默认仍是 `ordinal`）。

`assignScoreItemNames` 加 `heading` 分支：`display = q.rubricDocument && q.rubricDocument.name`，为空则回退 `第${no}题`。用一个 Map 记已用名称，重复时追加序号。注意**不要**改动 `item.sourceNo = no` 这行——下游 `renderRubricMarkdown` 的 `itemByNo` 和分值匹配都依赖它。

调用点（`:1633`）：`documentRubric` 为真且调用方未显式指定 `namePolicy` 时，默认用 `'heading'`。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/homework-injector-document-rubric.test.js`
Expected: 全部 PASS。

- [ ] **Step 5: 变异验证**

把 `heading` 分支的 `display` 改成恒为 `第${no}题`，重跑：Expected "标题原文命名""重名补序号"转红，"非文档直注回退"仍绿。恢复。

- [ ] **Step 6: `npm run check` + 提交**

```bash
npm run check
git add integrations/homework-injector/core.js tests/homework-injector-document-rubric.test.js
git commit -m "feat(injector): 文档直注模式默认用标题原文命名评分项"
```

---

### Task 3: 导出 Markdown 用同一份题干与标题

**Files:**
- Modify: `integrations/homework-injector/lib/rubricMarkdown.js`（`getQuestionStem` 约 116-119 行、`renderQuestion` 约 127-143 行）
- Test: `tests/homework-injector-document-rubric.test.js`

**Interfaces:**
- Consumes: Task 2 的 `item.sourceNo`（`renderRubricMarkdown` 的 `itemByNo` 依赖，不得破坏）。
- Produces: `getQuestionStem(question, item)` 在 `question.rubricDocument` 存在时优先取 `rubricDocument.stem`；`renderQuestion` 的题目标题行在同样条件下用 `rubricDocument.name` 替代写死的 `第${no}题`。

- [ ] **Step 1: 写失败测试**

```javascript
test('导出 Markdown 题干含全部小题', async () => {
  // runInject 返回的 rubricMarkdown
  assert.match(md, /丙是/);     // ← 修复前这条红
});

test('导出 Markdown 标题用标题原文', async () => {
  assert.match(md, /### 第一大题：单选题第1至3题（100分）/);
  assert.doesNotMatch(md, /### 第1题（100分）/);
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test tests/homework-injector-document-rubric.test.js`
Expected: 两条 FAIL。

- [ ] **Step 3: 实现**

`getQuestionStem`：`question?.rubricDocument?.stem` 提到 `question?.richStemText` 之前。

`renderQuestion` 的 `### 第${no}题（${mark}分）`：`rubricDocument.name` 存在时用它替代 `第${no}题`，分值部分不变。

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test tests/homework-injector-document-rubric.test.js`
Expected: 全部 PASS。

- [ ] **Step 5: 变异验证**

把 `getQuestionStem` 的优先级改回原样，重跑：Expected "题干含全部小题"转红。恢复。

- [ ] **Step 6: `npm run check` + 行尾核对 + 提交**

```bash
npm run check
python -c "d=open('integrations/homework-injector/lib/rubricMarkdown.js','rb').read(); assert d.count(b'\r\n')==0, 'LF 被破坏'"
git add integrations/homework-injector/lib/rubricMarkdown.js tests/homework-injector-document-rubric.test.js
git commit -m "fix(injector): 导出 Markdown 用文档原文题干与标题，使往返闭环"
```

---

### Task 4: 真实样本回归验证

**Files:**
- Create: `scripts/verify-rubric-samples.tmp.js`（验证后删除，不提交）

**Interfaces:**
- Consumes: Task 1-3 的全部改动。

- [ ] **Step 1: 写验证脚本**

对七份真实样本逐一跑 `runInject`（`mode:'api'` + mock `createAgent`/`uploadImageAssets`），打印每题：评分项名称、题干字数、题干是否含末题关键词、图片数。三卷电路原理**分三次独立运行**（`mergeRubricDocuments` 跨文件题号重复会抛错）。

样本路径见 spec 附录。

- [ ] **Step 2: 跑并核对**

Run: `node scripts/verify-rubric-samples.tmp.js`

Expected：
- 高等数学 B 四份：名称为标题原文（如 `第一大题：单选题第1至10题`）；第一章测验四项题干分别约 1223/993/333/49 字且含各自末题；题干首行不重复标题
- 电路原理 A/B/C 卷：各 8 项，每项 1 张图，图片 HTML 在题干末尾
- 导出 md：题干字数与平台题干一致，标题为标题原文

- [ ] **Step 3: 删除临时脚本**

```bash
rm -f scripts/verify-rubric-samples.tmp.js
```

把实测数字记下来，Task 6 写进手册。

---

### Task 5: UI 默认内容模式与命名策略联动

**Files:**
- Modify: `index.html`（`#contentMode` 约 884-889 行、`#namePolicy` 约 892-896 行）
- Modify: `renderer.js`（`homeworkInjectorToggleContentMode` 约 3723 行、结果摘要文案 3927 行）
- Modify: `tests/homework-injector-layout.e2e.js`（约 410 行场景）

**Interfaces:**
- Consumes: Task 2 的 `heading` 策略值。

- [ ] **Step 1: 改 HTML**

`#contentMode` 的 `document-rubric` 选项加 `selected`（移到首位或加属性，二选一，以 diff 小为准）。
`#namePolicy` 新增 `<option value="heading">标题原文</option>`。

- [ ] **Step 2: 改 renderer 联动**

`homeworkInjectorToggleContentMode()`：`document-rubric` 分支下把 `#namePolicy` 默认置为 `heading`；切换到其他内容模式时回到 `ordinal`。

`renderer.js:3927` 的名称策略文案改成三分支（`heading` → `"标题原文"`）。**这条不会让任何测试转红，容易漏。**

- [ ] **Step 3: 修 e2e 既有用例**

`tests/homework-injector-layout.e2e.js` 约 `:410` 的「手选模型后刷新模型列表保留选择」场景，在开头补：

```javascript
await page.locator("#contentMode").selectOption("full");
```

理由：该场景在 bootstrap 后没有任何代码碰过 `#contentMode`，走 HTML 默认值；默认改成 `document-rubric` 后 init 的 `homeworkInjectorToggleContentMode()` 会禁用 `#model`，而 Playwright 的 `selectOption` 带可操作性检查会超时。`:505` 是 thesis 场景、被代码强制置 `full`，不受影响。

- [ ] **Step 4: `npm run check` + 行尾核对**

```bash
npm run check
node tests/reconcile-dom-ipc.js
python -c "
for f in ['index.html','renderer.js']:
    d=open(f,'rb').read(); assert d.count(b'\r\n')==d.count(b'\n'), f+' CRLF 被破坏'"
```

**不跑 E2E 套件**（会弹窗口、覆盖剪贴板）。交付时说明 e2e 改动未经运行验证。

- [ ] **Step 5: 提交**

```bash
git add index.html renderer.js tests/homework-injector-layout.e2e.js
git commit -m "feat(injector): 默认按文档直接注入，命名策略新增标题原文"
```

---

### Task 6: 全量回归与手册

**Files:**
- Modify: `docs/PROJECT_HANDBOOK.md`（变更记录表头部插入一行）

- [ ] **Step 1: 全量测试**

```bash
npm run check
npm test
```
Expected: `npm run check` 74 文件通过；`npm test` 0 失败（已知 `agent-tool-executor.test.js` kill-tree 项为既有问题，若出现需对照 HEAD 确认与本次无关）。

- [ ] **Step 2: 写手册变更记录**

按现有表格格式，日期 `2026-10-29`，类型 `feat/fix/test`。内容须含：四处改动各自的根因与修法、Task 4 的真实样本实测数字、变异验证结果、"测试必须用 api 模式（llm-only 测不出）"这条坑、e2e 改动未经运行验证的说明。用 Write 工具写 Python 脚本插入（**不要用 heredoc**），注意该文件是 LF。

- [ ] **Step 3: 行尾核对 + 提交**

```bash
python -c "d=open('docs/PROJECT_HANDBOOK.md','rb').read(); assert d.count(b'\r\n')==0, 'LF 被破坏'"
git add docs/PROJECT_HANDBOOK.md
git commit -m "docs: 记录评分细则文档注入标准的四处改动"
```

- [ ] **Step 4: 交付说明**

向用户汇报：改了什么、真实样本实测结果、哪些验证做了哪些没做（E2E 未运行及原因）。
