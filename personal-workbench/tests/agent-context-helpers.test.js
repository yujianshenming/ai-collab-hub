// P1：对话上下文 token 估算纯逻辑（近似值，spec §4.8）
const assert = require("node:assert/strict");
const test = require("node:test");

const helpers = require("../agent-context-helpers.js");
const { estimateTextTokens, estimateMessagesTokens } = helpers;

test("estimateTextTokens：CJK 按 1，其他字符约 ÷3.5，空串为 0", () => {
  assert.equal(estimateTextTokens(""), 0);
  assert.equal(estimateTextTokens("你好世界"), 4);
  assert.equal(estimateTextTokens("abcdefg"), 2); // ceil(7 / 3.5)
  assert.equal(estimateTextTokens("你好 abcd"), 4); // 2 + ceil(5(含空格)/3.5)=2
});

test("estimateMessagesTokens：逐条累加 + 每条 4 开销", () => {
  const tokens = estimateMessagesTokens([
    { role: "system", content: "系统" },
    { role: "user", content: "你好" }
  ]);
  assert.equal(tokens, 2 + 4 + 2 + 4);
  assert.equal(estimateMessagesTokens([]), 0);
  assert.equal(estimateMessagesTokens(null), 0);
});
