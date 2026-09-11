const test = require("node:test");
const assert = require("node:assert/strict");
const {
  firstRealTrainingStep,
  normalizeTrainingStepList
} = require("../training-step-helpers.js");

test("normalizeTrainingStepList accepts the plugin's nested response shapes", () => {
  const steps = normalizeTrainingStepList({
    data: {
      scriptStepList: [
        { id: "end", type: "SCRIPT_END", stepOrder: 3 },
        { stepDetailDTO: { stepId: "real", stepName: "回答客户", stepType: "CARD" }, stepOrder: 2 },
        { id: "start", nodeType: "SCRIPT_START", stepOrder: 1 },
        { id: "real", name: "重复项" }
      ]
    }
  });
  assert.deepEqual(steps.map((step) => step.id), ["start", "real", "end"]);
  assert.equal(steps[1].name, "回答客户");
  assert.equal(firstRealTrainingStep(steps).id, "real");
});

test("normalizeTrainingStepList ignores malformed and duplicate entries", () => {
  const steps = normalizeTrainingStepList({ result: { list: [null, {}, { id: "a" }, { id: "a" }] } });
  assert.deepEqual(steps.map((step) => step.id), ["a"]);
});
