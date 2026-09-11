(function exposeTrainingStepHelpers(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.trainingStepHelpers = api;
})(typeof window !== "undefined" ? window : globalThis, () => {
  function asObject(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  }

  function firstArray(value) {
    if (Array.isArray(value)) return value;
    const object = asObject(value);
    if (!object) return null;
    const directKeys = ["steps", "list", "scriptStepList", "scriptSteps", "data"];
    for (const key of directKeys) {
      if (Array.isArray(object[key])) return object[key];
    }
    for (const key of directKeys) {
      const nested = firstArray(object[key]);
      if (nested) return nested;
    }
    if (object.result) return firstArray(object.result);
    return null;
  }

  function stepId(step) {
    const object = asObject(step) || {};
    return String(
      object.stepId
      || object.scriptStepId
      || object.id
      || object.stepDetailDTO?.stepId
      || object.stepDetailDTO?.id
      || ""
    ).trim();
  }

  function stepType(step) {
    const object = asObject(step) || {};
    return String(
      object.type
      || object.nodeType
      || object.stepType
      || object.stepDetailDTO?.nodeType
      || object.stepDetailDTO?.stepType
      || ""
    ).trim();
  }

  function stepName(step) {
    const object = asObject(step) || {};
    return String(
      object.stepName
      || object.name
      || object.stepDetailDTO?.stepName
      || object.stepDetailDTO?.name
      || stepType(step)
      || "未命名步骤"
    ).trim();
  }

  function stepOrder(step, fallback) {
    const object = asObject(step) || {};
    const value = object.stepOrder ?? object.order ?? object.stepDetailDTO?.stepOrder;
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
  }

  function normalizeTrainingStepList(data) {
    const source = firstArray(data) || [];
    const seen = new Set();
    return source
      .map((step, index) => ({
        id: stepId(step),
        name: stepName(step),
        type: stepType(step),
        order: stepOrder(step, index),
        raw: step
      }))
      .filter((step) => {
        if (!step.id || seen.has(step.id)) return false;
        seen.add(step.id);
        return true;
      })
      .sort((left, right) => left.order - right.order);
  }

  function firstRealTrainingStep(steps) {
    return (Array.isArray(steps) ? steps : []).find((step) => !["SCRIPT_START", "SCRIPT_END"].includes(step.type)) || null;
  }

  return { firstArray, stepId, stepType, stepName, normalizeTrainingStepList, firstRealTrainingStep };
});
