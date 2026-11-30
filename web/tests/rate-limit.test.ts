import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDemoDailyLimit, checkGlobalDemoCeiling, isDemoAccount } from "@/lib/security/rate-limit";

type QueryResult = { data?: unknown; error?: unknown; count?: number | null };

/**
 * A minimal, chainable stand-in for the Supabase query builder: every
 * filter method returns itself, and the object is directly awaitable
 * (count-style queries) as well as `.maybeSingle()`/`.single()`-able
 * (profile/rpc lookups) -- whichever this module's functions actually
 * call ends up resolving to the one configured result.
 */
function makeBuilder(result: QueryResult) {
  const resolved = { data: result.data ?? null, count: result.count ?? null, error: result.error ?? null };
  const builder = {
    select: () => builder,
    eq: () => builder,
    gte: () => builder,
    maybeSingle: async () => ({ data: resolved.data, error: resolved.error }),
    single: async () => ({ data: resolved.data, error: resolved.error }),
    then: (onFulfilled: (value: typeof resolved) => unknown) => Promise.resolve(resolved).then(onFulfilled),
  };
  return builder;
}

function fakeSupabase(responses: { profiles?: QueryResult; messages?: QueryResult; rpc?: QueryResult }) {
  return {
    from: (table: string) => makeBuilder((responses as Record<string, QueryResult | undefined>)[table] ?? {}),
    rpc: () => makeBuilder(responses.rpc ?? {}),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
}

test("isDemoAccount reads the student's own profile flag", async () => {
  const demo = fakeSupabase({ profiles: { data: { is_demo: true } } });
  const notDemo = fakeSupabase({ profiles: { data: { is_demo: false } } });
  const missing = fakeSupabase({ profiles: { data: null } });
  assert.equal(await isDemoAccount(demo, "s1"), true);
  assert.equal(await isDemoAccount(notDemo, "s1"), false);
  assert.equal(await isDemoAccount(missing, "s1"), false);
});

test("checkDemoDailyLimit is a no-op for a non-demo student regardless of message count", async () => {
  const supabase = fakeSupabase({ profiles: { data: { is_demo: false } }, messages: { count: 999 } });
  const result = await checkDemoDailyLimit(supabase, "s1");
  assert.deepEqual(result, { limited: false });
});

test("checkDemoDailyLimit blocks a demo account at the lowered 10-message cap", async () => {
  const under = fakeSupabase({ profiles: { data: { is_demo: true } }, messages: { count: 9 } });
  const atCap = fakeSupabase({ profiles: { data: { is_demo: true } }, messages: { count: 10 } });
  assert.deepEqual(await checkDemoDailyLimit(under, "s1"), { limited: false });
  assert.deepEqual(await checkDemoDailyLimit(atCap, "s1"), { limited: true, count: 10 });
});

test("checkGlobalDemoCeiling is a no-op for a non-demo student", async () => {
  const supabase = fakeSupabase({ profiles: { data: { is_demo: false } }, rpc: { data: { message_count: 500, voice_ms: 0 } } });
  assert.deepEqual(await checkGlobalDemoCeiling(supabase, "s1"), { limited: false });
});

test("checkGlobalDemoCeiling blocks once the cross-account total reaches the ceiling", async () => {
  const under = fakeSupabase({ profiles: { data: { is_demo: true } }, rpc: { data: { message_count: 99, voice_ms: 0 } } });
  const atCeiling = fakeSupabase({ profiles: { data: { is_demo: true } }, rpc: { data: { message_count: 100, voice_ms: 0 } } });
  assert.deepEqual(await checkGlobalDemoCeiling(under, "s1"), { limited: false });
  assert.deepEqual(await checkGlobalDemoCeiling(atCeiling, "s1"), { limited: true, count: 100 });
});

test("a failed rpc call fails open, same convention as every other guard here", async () => {
  const supabase = fakeSupabase({ profiles: { data: { is_demo: true } }, rpc: { error: { message: "boom" } } });
  assert.deepEqual(await checkGlobalDemoCeiling(supabase, "s1"), { limited: false });
});
