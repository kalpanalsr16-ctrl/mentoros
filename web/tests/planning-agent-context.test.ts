import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPlanningContext } from "@/lib/agents/planning-agent";
import type { LearnerStateProvider } from "@/lib/learner/learner-state-provider";
import type { KnowledgeProvider } from "@/lib/knowledge/knowledge-provider";
import type { ConceptSearchProvider } from "@/lib/knowledge/concept-search-provider";
import type { IntentObject } from "@/lib/agents/intent-object";
import type { Concept } from "@/lib/knowledge/curriculum-types";

const INTENT: IntentObject = {
  primaryIntent: "Learning",
  confidence: 0.9,
  topic: "Addition with regrouping",
  needsClarification: false,
};

const CONCEPT: Concept = {
  id: "c-1",
  name: "Addition with regrouping",
  description: "d",
};

function delayed<T>(value: T, order: string[], label: string, ms: number): Promise<T> {
  order.push(`${label}:start`);
  return new Promise((resolve) =>
    setTimeout(() => {
      order.push(`${label}:end`);
      resolve(value);
    }, ms),
  );
}

test("buildPlanningContext fetches learnerState and resolves the concept concurrently, not sequentially", async () => {
  const order: string[] = [];

  const learnerStateProvider: LearnerStateProvider = {
    getLearnerState: () => delayed({ isKnown: false }, order, "learnerState", 20),
  };
  const conceptSearchProvider: ConceptSearchProvider = {
    findConceptIdByTopic: () => delayed(CONCEPT.id, order, "findConcept", 10),
  };
  const knowledgeProvider: KnowledgeProvider = {
    getConcept: () => delayed(CONCEPT, order, "getConcept", 1),
    getPrerequisites: async () => [],
    getLearningObjectives: async () => [],
    getMisconceptions: async () => [],
    getTeachingStrategies: async () => [],
    getMasteryCriteria: async () => [],
  };

  const context = await buildPlanningContext(
    INTENT,
    "student-1",
    learnerStateProvider,
    knowledgeProvider,
    conceptSearchProvider,
  );

  assert.equal(context.learnerState.isKnown, false);
  assert.equal(context.concept?.id, CONCEPT.id);

  // If these ran sequentially, learnerState (20ms) would fully finish
  // before findConcept (10ms) ever started. Running concurrently, both
  // start before either finishes.
  assert.deepEqual(order.slice(0, 2).sort(), ["findConcept:start", "learnerState:start"]);
});

test("buildPlanningContext never calls getConcept when no concept resolves, and returns empty knowledge arrays", async () => {
  const calls: string[] = [];

  const learnerStateProvider: LearnerStateProvider = {
    getLearnerState: async () => ({ isKnown: false }),
  };
  const conceptSearchProvider: ConceptSearchProvider = {
    findConceptIdByTopic: async () => null,
  };
  const knowledgeProvider: KnowledgeProvider = {
    getConcept: async () => {
      calls.push("getConcept");
      return null;
    },
    getPrerequisites: async () => [],
    getLearningObjectives: async () => [],
    getMisconceptions: async () => [],
    getTeachingStrategies: async () => [],
    getMasteryCriteria: async () => [],
  };

  const context = await buildPlanningContext(
    { ...INTENT, topic: "fractions" },
    "student-1",
    learnerStateProvider,
    knowledgeProvider,
    conceptSearchProvider,
  );

  assert.equal(context.concept, null);
  assert.deepEqual(context.learningObjectives, []);
  assert.deepEqual(context.misconceptions, []);
  assert.deepEqual(context.teachingStrategies, []);
  assert.deepEqual(calls, [], "getConcept must not be called without a resolved concept ID");
});
