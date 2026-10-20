(function exposeBlueRoleReplaceState(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.BlueRoleReplaceState = api;
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  const PHASES = Object.freeze({
    IDLE: "idle",
    ROLE_READY: "role-ready",
    PREPARED: "prepared",
    RECHECKED: "rechecked",
    WAITING: "waiting-for-user-paste",
    PENDING: "pending-verification",
    VERIFIED: "verified",
    FAILED: "failed",
    CANCELLED: "cancelled"
  });

  const ALLOWED = new Map([
    [PHASES.IDLE, new Set([PHASES.ROLE_READY])],
    [PHASES.ROLE_READY, new Set([PHASES.PREPARED, PHASES.CANCELLED])],
    [PHASES.PREPARED, new Set([PHASES.RECHECKED, PHASES.FAILED, PHASES.CANCELLED])],
    [PHASES.RECHECKED, new Set([PHASES.WAITING, PHASES.FAILED, PHASES.CANCELLED])],
    [PHASES.WAITING, new Set([PHASES.PENDING, PHASES.FAILED, PHASES.CANCELLED])],
    [PHASES.PENDING, new Set([PHASES.VERIFIED, PHASES.FAILED, PHASES.CANCELLED])],
    [PHASES.VERIFIED, new Set([PHASES.PREPARED, PHASES.CANCELLED])],
    [PHASES.FAILED, new Set([PHASES.CANCELLED])],
    [PHASES.CANCELLED, new Set()]
  ]);

  function safeString(value, max) {
    return String(value == null ? "" : value).slice(0, max || 256);
  }

  function createReplaceStateMachine(options) {
    const config = options && typeof options === "object" ? options : {};
    const events = [];
    const state = {
      phase: PHASES.IDLE,
      operationId: safeString(config.operationId, 96),
      mode: config.mode === "batch" ? "batch" : "single",
      queryHash: safeString(config.queryHash, 96),
      roleFingerprint: safeString(config.roleFingerprint, 96),
      attemptNumber: 0,
      attemptId: "",
      verifiedCount: 0,
      pasteObserved: 0,
      trustedPasteObserved: 0,
      acceptedPasteAt: 0,
      lastError: null,
      plan: null
    };

    function record(type, detail) {
      events.push({
        type: safeString(type, 64),
        at: Date.now(),
        detail: detail && typeof detail === "object" ? { ...detail } : {}
      });
      while (events.length > 100) events.shift();
    }

    function result(ok, code, extra) {
      return {
        ok: Boolean(ok),
        phase: state.phase,
        code: code || (ok ? "ok" : "invalid-state"),
        state: snapshot(),
        ...(extra && typeof extra === "object" ? extra : {})
      };
    }

    function transition(next, code, detail) {
      const allowed = ALLOWED.get(state.phase);
      if (!allowed || !allowed.has(next)) return result(false, code || "invalid-transition");
      const previous = state.phase;
      state.phase = next;
      record("phase", { from: previous, to: next, code: code || "" });
      if (detail && typeof detail === "object") record(code || "transition", detail);
      return result(true, code || "ok");
    }

    function snapshot() {
      const plan = state.plan ? {
        attemptId: safeString(state.plan.attemptId, 128),
        editorKey: safeString(state.plan.editorKey, 128),
        query: safeString(state.plan.query, 1000),
        matchFingerprint: safeString(state.plan.matchFingerprint, 128),
        locationFingerprint: safeString(state.plan.locationFingerprint, 256),
        contextFingerprint: safeString(state.plan.contextFingerprint, 256),
        start: Number(state.plan.start || 0),
        end: Number(state.plan.end || 0)
      } : null;
      return {
        phase: state.phase,
        operationId: state.operationId,
        mode: state.mode,
        queryHash: state.queryHash,
        roleFingerprint: state.roleFingerprint,
        attemptNumber: state.attemptNumber,
        attemptId: state.attemptId,
        verifiedCount: state.verifiedCount,
        pasteObserved: state.pasteObserved,
        trustedPasteObserved: state.trustedPasteObserved,
        acceptedPasteAt: state.acceptedPasteAt,
        lastError: state.lastError ? { ...state.lastError } : null,
        plan
      };
    }

    function start(payload) {
      if (state.phase !== PHASES.IDLE) return result(false, "already-started");
      const data = payload && typeof payload === "object" ? payload : {};
      if (data.roleFingerprint) state.roleFingerprint = safeString(data.roleFingerprint, 96);
      if (data.queryHash) state.queryHash = safeString(data.queryHash, 96);
      if (data.mode === "batch") state.mode = "batch";
      return transition(PHASES.ROLE_READY, "role-ready");
    }

    function prepare(plan) {
      if (![PHASES.ROLE_READY, PHASES.VERIFIED].includes(state.phase)) {
        return result(false, "prepare-not-allowed");
      }
      const nextPlan = plan && typeof plan === "object" ? plan : {};
      if (!nextPlan.editorKey || !nextPlan.matchFingerprint || !nextPlan.query) {
        return result(false, "invalid-plan");
      }
      state.attemptNumber += 1;
      state.attemptId = safeString(
        nextPlan.attemptId || (state.operationId + ":" + state.attemptNumber),
        128
      );
      state.plan = { ...nextPlan, attemptId: state.attemptId };
      state.pasteObserved = 0;
      state.trustedPasteObserved = 0;
      state.acceptedPasteAt = 0;
      state.lastError = null;
      return transition(PHASES.PREPARED, "prepared", { attemptId: state.attemptId });
    }

    function recheck(ok, detail) {
      if (state.phase !== PHASES.PREPARED) return result(false, "recheck-not-allowed");
      if (!ok) return fail("selection-drift", detail);
      return transition(PHASES.RECHECKED, "rechecked");
    }

    function waitForPaste() {
      if (state.phase !== PHASES.RECHECKED) return result(false, "wait-not-allowed");
      return transition(PHASES.WAITING, "waiting-for-user-paste");
    }

    function observePaste(isTrusted, detail) {
      if (state.phase !== PHASES.WAITING) {
        if (state.phase === PHASES.PENDING) return result(false, "duplicate-paste-attempt");
        return result(false, "paste-not-expected");
      }
      state.pasteObserved = Math.min(10000, state.pasteObserved + 1);
      if (!isTrusted) {
        record("untrusted-paste", detail);
        return result(false, "untrusted-paste");
      }
      state.trustedPasteObserved = Math.min(10000, state.trustedPasteObserved + 1);
      state.acceptedPasteAt = Date.now();
      record("trusted-paste", detail);
      return transition(PHASES.PENDING, "paste-accepted");
    }

    function verify(outcome) {
      if (state.phase !== PHASES.PENDING) return result(false, "verify-not-allowed");
      const data = outcome && typeof outcome === "object" ? outcome : {};
      if (!data.ok) return fail(data.code || "verification-failed", data);
      state.verifiedCount += 1;
      state.lastError = null;
      return transition(PHASES.VERIFIED, "verified", {
        attemptId: state.attemptId,
        verifiedCount: state.verifiedCount
      });
    }

    function fail(code, detail) {
      if (![PHASES.PREPARED, PHASES.RECHECKED, PHASES.WAITING, PHASES.PENDING].includes(state.phase)) {
        return result(false, "fail-not-allowed");
      }
      state.lastError = {
        code: safeString(code || "failed", 96),
        ...(detail && typeof detail === "object" ? detail : {})
      };
      const next = transition(PHASES.FAILED, state.lastError.code);
      next.error = { ...state.lastError };
      return next;
    }

    function cancel(reason) {
      if (state.phase === PHASES.CANCELLED) return result(true, "already-cancelled");
      const allowed = ALLOWED.get(state.phase);
      if (!allowed || !allowed.has(PHASES.CANCELLED)) return result(false, "cancel-not-allowed");
      state.lastError = reason ? { code: safeString(reason, 96) } : null;
      return transition(PHASES.CANCELLED, reason || "cancelled");
    }

    function canPrepareNext() {
      return state.phase === PHASES.VERIFIED && state.mode === "batch";
    }

    function dispose() {
      events.length = 0;
      state.plan = null;
      state.lastError = null;
    }

    return {
      PHASES,
      cancel,
      canPrepareNext,
      dispose,
      fail,
      get events() { return events.slice(); },
      observePaste,
      prepare,
      recheck,
      snapshot,
      start,
      verify,
      waitForPaste
    };
  }

  return { PHASES, createReplaceStateMachine };
});
