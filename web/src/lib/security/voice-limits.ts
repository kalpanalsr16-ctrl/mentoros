import type { createClient } from "@/lib/supabase/server";
import { createUsageLimiter } from "./usage-limiter";
import { isDemoAccount, type RateLimitResult, type DemoUsageRow } from "./rate-limit";

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

/** Conservative development caps. A normal student asks a question every minute or so. */
export const transcribeLimiter = createUsageLimiter({ perMinute: 10, perDay: 150 });
export const avatarSessionLimiter = createUsageLimiter({ perMinute: 6, perDay: 30 });

// Milestone B: a duration-based cap, separate from avatarSessionLimiter's
// session-count cap above -- "3 minutes of voice," not "N sessions,"
// per visitor. Measured from avatar_session_ended's own durationMs
// (avatar-session-registry.ts's startedAtFor, recorded at DELETE time),
// summed for today -- not an estimate, the same number that was actually
// open.
const DEMO_DAILY_VOICE_MS_LIMIT = 3 * 60 * 1000;

// Cross-account ceiling, same proxy role as checkGlobalDemoCeiling for
// messages -- generously above one visitor's own budget.
const GLOBAL_DEMO_VOICE_MS_CEILING = 30 * 60 * 1000;

/** Per-visitor voice-duration cap for demo accounts (profiles.is_demo). No-op for every other student. */
export async function checkDemoVoiceLimit(
  supabase: SupabaseServerClient,
  studentId: string,
): Promise<RateLimitResult> {
  if (!(await isDemoAccount(supabase, studentId))) {
    return { limited: false };
  }

  const startOfDayUtc = new Date();
  startOfDayUtc.setUTCHours(0, 0, 0, 0);

  const { data, error } = await supabase
    .from("events")
    .select("payload")
    .eq("student_id", studentId)
    .eq("event_name", "avatar_session_ended")
    .gte("created_at", startOfDayUtc.toISOString());

  if (error || !data) {
    return { limited: false };
  }

  const totalMs = data.reduce((sum, row) => {
    const durationMs = (row.payload as Record<string, unknown> | null)?.durationMs;
    return sum + (typeof durationMs === "number" && Number.isFinite(durationMs) ? durationMs : 0);
  }, 0);

  if (totalMs >= DEMO_DAILY_VOICE_MS_LIMIT) {
    return { limited: true, count: Math.round(totalMs) };
  }

  return { limited: false };
}

/** Cross-account voice-duration ceiling for demo accounts, via the same security-definer aggregate as checkGlobalDemoCeiling. */
export async function checkGlobalDemoVoiceCeiling(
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

  const voiceMs = Number(row.voice_ms);
  if (!Number.isFinite(voiceMs)) {
    return { limited: false };
  }

  if (voiceMs >= GLOBAL_DEMO_VOICE_MS_CEILING) {
    return { limited: true, count: Math.round(voiceMs) };
  }

  return { limited: false };
}
