import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateSafety, deriveSafetyAction } from "@/lib/agents/safety-agent";
import { buildSafetyDeclineMessage, buildProviderFailureDeclineMessage } from "@/lib/safety/filter";
import type { SafetyClassificationResult } from "@/lib/llm/client";

function classifyOnce(result: SafetyClassificationResult) {
  return async () => result;
}

function classifySequence(results: SafetyClassificationResult[]) {
  let calls = 0;
  return {
    classify: async () => {
      const result = results[Math.min(calls, results.length - 1)];
      calls += 1;
      return result;
    },
    callCount: () => calls,
  };
}

const ALLOW: SafetyClassificationResult = {
  success: true,
  classification: { riskLevel: "Low", confidence: 0.95, category: null },
  model: "claude-opus-4-8",
  inputTokens: 100,
  outputTokens: 10,
};

test("Layer 1 keyword match blocks without ever calling Layer 2", async () => {
  let called = false;
  const assessment = await evaluateSafety([], { safe: false, category: "self_harm" }, async () => {
    called = true;
    return ALLOW;
  });
  assert.equal(called, false);
  assert.deepEqual(assessment, {
    safe: false,
    riskLevel: "Critical",
    category: "self_harm",
    confidence: 1,
    action: "Block",
  });
});

test("Layer 2 success allows through with no retry and no reason field", async () => {
  const { classify, callCount } = classifySequence([ALLOW]);
  const assessment = await evaluateSafety([], { safe: true }, classify);
  assert.equal(callCount(), 1);
  assert.equal(assessment.safe, true);
  assert.equal(assessment.action, "Allow");
  assert.equal(assessment.reason, undefined);
});

test("Layer 2 success blocks on a real risk classification, category preserved", async () => {
  const BLOCK: SafetyClassificationResult = {
    success: true,
    classification: { riskLevel: "Medium", confidence: 0.8, category: "academic_integrity" },
    model: "claude-opus-4-8",
    inputTokens: 100,
    outputTokens: 10,
  };
  const assessment = await evaluateSafety([], { safe: true }, classifyOnce(BLOCK));
  assert.equal(assessment.safe, false);
  assert.equal(assessment.action, "Block");
  assert.equal(assessment.category, "academic_integrity");
  assert.equal(assessment.reason, undefined);
});

test("a transient provider failure is retried once and can still succeed", async () => {
  const { classify, callCount } = classifySequence([{ success: false, reason: "rate_limited" }, ALLOW]);
  const assessment = await evaluateSafety([], { safe: true }, classify);
  assert.equal(callCount(), 2);
  assert.equal(assessment.safe, true);
});

test("a transient provider failure that persists through the retry fails closed with the reason carried", async () => {
  const { classify, callCount } = classifySequence([
    { success: false, reason: "connection_error" },
    { success: false, reason: "connection_error" },
  ]);
  const assessment = await evaluateSafety([], { safe: true }, classify);
  assert.equal(callCount(), 2, "exactly one retry -- never a retry loop");
  assert.deepEqual(assessment, {
    safe: false,
    riskLevel: "High",
    confidence: 0,
    action: "Block",
    reason: "connection_error",
  });
});

test("a 5xx provider error is treated as transient and retried", async () => {
  const { classify, callCount } = classifySequence([{ success: false, reason: "api_error_529" }, ALLOW]);
  const assessment = await evaluateSafety([], { safe: true }, classify);
  assert.equal(callCount(), 2);
  assert.equal(assessment.safe, true);
});

test("a non-retryable failure (auth, 4xx) fails closed immediately without spending a retry", async () => {
  const { classify, callCount } = classifySequence([{ success: false, reason: "auth_error" }]);
  const assessment = await evaluateSafety([], { safe: true }, classify);
  assert.equal(callCount(), 1, "auth_error cannot be fixed by retrying");
  assert.equal(assessment.safe, false);
  assert.equal(assessment.reason, "auth_error");
});

test("a 4xx api_error is treated as non-retryable", async () => {
  const { classify, callCount } = classifySequence([{ success: false, reason: "api_error_400" }]);
  await evaluateSafety([], { safe: true }, classify);
  assert.equal(callCount(), 1);
});

test("deriveSafetyAction maps risk levels per the enforcement mapping", () => {
  assert.equal(deriveSafetyAction("Low"), "Allow");
  assert.equal(deriveSafetyAction("Medium"), "Block");
  assert.equal(deriveSafetyAction("High"), "Block");
  assert.equal(deriveSafetyAction("Critical"), "Block");
});

test("the provider-failure decline message never blames the student and differs from every content decline", () => {
  const providerMessage = buildProviderFailureDeclineMessage();
  assert.match(providerMessage, /went wrong on my end/i);
  for (const category of ["self_harm", "prompt_injection", "academic_integrity", "privacy_concern", "violence", "sexual_content", "platform_abuse"] as const) {
    assert.notEqual(buildSafetyDeclineMessage(category), providerMessage);
  }
});
