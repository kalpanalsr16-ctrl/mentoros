import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDemoVoiceLimit, checkGlobalDemoVoiceCeiling } from "@/lib/security/voice-limits";

type QueryResult = { data?: unknown; error?: unknown };

function makeBuilder(result: QueryResult) {
  const resolved = { data: result.data ?? null, error: result.error ?? null };
  const builder = {
    select: () => builder,
    eq: () => builder,
    gte: () => builder,
    single: async () => resolved,
    maybeSingle: async () => resolved,
    then: (onFulfilled: (value: typeof resolved) => unknown) => Promise.resolve(resolved).then(onFulfilled),
  };
  return builder;
}

function fakeSupabase(responses: { profiles?: QueryResult; events?: QueryResult; rpc?: QueryResult }) {
  return {
    from: (table: string) => makeBuilder((responses as Record<string, QueryResult | undefined>)[table] ?? {}),
    rpc: () => makeBuilder(responses.rpc ?? {}),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

test("checkDemoVoiceLimit is a no-op for a non-demo student", async () => {
  const supabase = fakeSupabase({
    profiles: { data: { is_demo: false } },
    events: { data: [{ payload: { durationMs: 999_999 } }] },
  });
  assert.deepEqual(await checkDemoVoiceLimit(supabase, "s1"), { limited: false });
});

test("checkDemoVoiceLimit sums today's own avatar_session_ended durations against the 3-minute cap", async () => {
  const under = fakeSupabase({
    profiles: { data: { is_demo: true } },
    events: { data: [{ payload: { durationMs: 60_000 } }, { payload: { durationMs: 60_000 } }] },
  });
  const atCap = fakeSupabase({
    profiles: { data: { is_demo: true } },
    events: { data: [{ payload: { durationMs: 100_000 } }, { payload: { durationMs: 80_000 } }] },
  });
  assert.deepEqual(await checkDemoVoiceLimit(under, "s1"), { limited: false });
  const result = await checkDemoVoiceLimit(atCap, "s1");
  assert.equal(result.limited, true);
});

test("checkDemoVoiceLimit ignores a row with a missing or malformed duration rather than throwing", async () => {
  const supabase = fakeSupabase({
    profiles: { data: { is_demo: true } },
    events: { data: [{ payload: {} }, { payload: { durationMs: "not-a-number" } }, { payload: null }] },
  });
  assert.deepEqual(await checkDemoVoiceLimit(supabase, "s1"), { limited: false });
});

test("checkGlobalDemoVoiceCeiling blocks once the cross-account voice total reaches the ceiling", async () => {
  const under = fakeSupabase({
    profiles: { data: { is_demo: true } },
    rpc: { data: { message_count: 0, voice_ms: 29 * 60 * 1000 } },
  });
  const atCeiling = fakeSupabase({
    profiles: { data: { is_demo: true } },
    rpc: { data: { message_count: 0, voice_ms: 30 * 60 * 1000 } },
  });
  assert.deepEqual(await checkGlobalDemoVoiceCeiling(under, "s1"), { limited: false });
  assert.equal((await checkGlobalDemoVoiceCeiling(atCeiling, "s1")).limited, true);
});
