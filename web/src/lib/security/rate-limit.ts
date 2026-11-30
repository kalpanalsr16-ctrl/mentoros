import type { createClient } from "@/lib/supabase/server";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

const MAX_MESSAGES_PER_WINDOW = 10;
const WINDOW_SECONDS = 60;

export type RateLimitResult =
  | { limited: false }
  | { limited: true; count: number };

/**
 * A basic per-student rate limit for /api/chat: caps how many user
 * messages a student can send within a rolling window. Every message now
 * costs a real Claude API call (M1-04), so this exists to stop a runaway
 * client loop or scripted abuse from running up cost, not to police
 * normal interactive use -- 10 messages/minute is generous for a real
 * student, tight enough to catch a loop quickly.
 *
 * Counts against the `messages` table, not `events`, specifically because
 * `messages` already has a SELECT RLS policy scoped to the student's own
 * conversations (see supabase/migrations/0001_init.sql). `events`
 * deliberately has no SELECT policy (M0-03) -- counting against it would
 * require either a new RLS policy or a service-role client, neither of
 * which this minimal guard needs.
 */
export async function checkRateLimit(
  supabase: SupabaseServerClient,
): Promise<RateLimitResult> {
  const cutoff = new Date(Date.now() - WINDOW_SECONDS * 1000).toISOString();

  const { count, error } = await supabase
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("role", "user")
    .gte("created_at", cutoff);

  // Fails open: a rate-limit check that can't run must never block a
  // legitimate student's message over a transient DB issue. This is a
  // basic cost guard, not a hard security boundary -- availability wins
  // here, same trade-off logEvent() already makes for observability.
  if (error || count === null) {
    return { limited: false };
  }

  if (count >= MAX_MESSAGES_PER_WINDOW) {
    return { limited: true, count };
  }

  return { limited: false };
}

// Milestone B (portfolio-scale demo): lowered from the original single-
// shared-account figure of 30 now that each visitor gets their own
// isolated pre-provisioned account (profiles.is_demo) rather than sharing
// one identity -- the per-visitor budget no longer has to also cover every
// other visitor on the same day.
const DEMO_DAILY_MESSAGE_LIMIT = 10;

// A separate, larger ceiling across every is_demo account combined, for
// the same UTC day -- a cost proxy against several visitors landing on the
// same day, not a precise monetary cap (get_demo_usage_today's own
// migration comment states this). Deliberately well above one visitor's
// own 10-message budget.
const GLOBAL_DEMO_MESSAGE_CEILING = 100;

/**
 * Reads this student's own profile (self-read, 0001_init.sql) to decide
 * whether the demo-specific caps below apply at all -- a no-op for every
 * ordinary student account. Exported so voice-limits.ts's duration-based
 * caps can reuse the exact same check rather than a second copy of it.
 */
export async function isDemoAccount(supabase: SupabaseServerClient, studentId: string): Promise<boolean> {
  const { data, error } = await supabase.from("profiles").select("is_demo").eq("id", studentId).maybeSingle();
  if (error || !data) return false;
  return data.is_demo === true;
}

/**
 * A second, separate cap for public demo accounts (profiles.is_demo) --
 * unlike the per-minute guard above, this bounds one visitor's total cost
 * for the day regardless of how many messages they send within any single
 * minute. No-op for every non-demo student.
 */
export async function checkDemoDailyLimit(
  supabase: SupabaseServerClient,
  studentId: string,
): Promise<RateLimitResult> {
  if (!(await isDemoAccount(supabase, studentId))) {
    return { limited: false };
  }

  const startOfDayUtc = new Date();
  startOfDayUtc.setUTCHours(0, 0, 0, 0);

  const { count, error } = await supabase
    .from("messages")
    .select("id", { count: "exact", head: true })
    .eq("role", "user")
    .gte("created_at", startOfDayUtc.toISOString());

  if (error || count === null) {
    return { limited: false };
  }

  if (count >= DEMO_DAILY_MESSAGE_LIMIT) {
    return { limited: true, count };
  }

  return { limited: false };
}

/**
 * get_demo_usage_today() (0033) isn't in the generated Supabase types
 * (generating those requires a live DB connection this environment
 * doesn't have) -- this is the shape its SQL actually returns, asserted
 * at each call site rather than left as `{}`. Exported so voice-limits.ts
 * can assert the same shape for its own call to the same function.
 */
export type DemoUsageRow = { message_count: number; voice_ms: number };

/**
 * The cross-account ceiling, checked alongside checkDemoDailyLimit (same
 * no-op for a non-demo student). Uses get_demo_usage_today() (0033), the
 * one `security definer` exception to every demo account's own
 * self-read-only RLS scoping -- it returns a same-day aggregate count
 * across all demo accounts, never another account's rows.
 */
export async function checkGlobalDemoCeiling(
  supabase: SupabaseServerClient,
  studentId: string,
): Promise<RateLimitResult> {
  if (!(await isDemoAccount(supabase, studentId))) {
    return { limited: false };
  }

  const { data, error } = await supabase.rpc("get_demo_usage_today").single();
  const row = data as DemoUsageRow | null;
  if (error || !row) {
    return { limited: false };
  }

  const count = Number(row.message_count);
  if (!Number.isFinite(count)) {
    return { limited: false };
  }

  if (count >= GLOBAL_DEMO_MESSAGE_CEILING) {
    return { limited: true, count };
  }

  return { limited: false };
}
