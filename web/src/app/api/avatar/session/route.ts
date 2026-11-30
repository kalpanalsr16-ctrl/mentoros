import { createClient } from "@/lib/supabase/server";
import { generateTraceId, logEvent } from "@/lib/observability/trace";
import { createTavusConversation, endTavusConversation } from "@/lib/avatar/tavus-client";
import { avatarSessionRegistry } from "@/lib/avatar/avatar-session-registry";
import { avatarSessionLimiter, checkDemoVoiceLimit, checkGlobalDemoVoiceCeiling } from "@/lib/security/voice-limits";

/** Opens one Dr. Paws Echo conversation for the signed-in student. */
export async function POST() {
  const traceId = generateTraceId();
  const supabase = await createClient();

  const { data: claimsData } = await supabase.auth.getClaims();
  if (!claimsData?.claims) {
    return Response.json({ error: "Not signed in." }, { status: 401 });
  }
  const studentId = claimsData.claims.sub as string;

  const limit = avatarSessionLimiter.check(studentId);
  if (limit.limited) {
    return Response.json({ error: "Dr. Paws is resting for a moment. Your text answers still work." }, { status: 429 });
  }

  // Milestone B: duration-based demo caps, checked before any Tavus spend.
  // No-op for a non-demo student (isDemoAccount inside each check).
  const demoVoiceLimit = await checkDemoVoiceLimit(supabase, studentId);
  if (demoVoiceLimit.limited) {
    await logEvent(supabase, {
      traceId,
      eventName: "rate_limited",
      studentId,
      payload: { count: demoVoiceLimit.count, reason: "demo_daily_voice_limit" },
    });
    return Response.json(
      { error: "This demo has used up its voice time for today. Text answers still work." },
      { status: 429 },
    );
  }

  const globalDemoVoiceLimit = await checkGlobalDemoVoiceCeiling(supabase, studentId);
  if (globalDemoVoiceLimit.limited) {
    await logEvent(supabase, {
      traceId,
      eventName: "rate_limited",
      studentId,
      payload: { count: globalDemoVoiceLimit.count, reason: "global_demo_voice_ceiling" },
    });
    return Response.json(
      { error: "Dr. Paws is in high demand across demo visitors right now. Text answers still work." },
      { status: 429 },
    );
  }

  // Tavus's free tier allows one concurrent conversation, so a session the
  // student left open (e.g. after a crash) must not block the new one.
  await Promise.all(
    avatarSessionRegistry.takeAllFor(studentId).map((staleConversationId) =>
      endTavusConversation({ apiKey: process.env.TAVUS_API_KEY, conversationId: staleConversationId }),
    ),
  );

  const createStartedAt = Date.now();
  const result = await createTavusConversation({
    apiKey: process.env.TAVUS_API_KEY,
    conversationName: `MentorOS voice session ${new Date().toISOString()}`,
  });
  const createLatencyMs = Date.now() - createStartedAt;

  if (!result.ok) {
    await logEvent(supabase, {
      traceId,
      eventName: "avatar_failed",
      studentId,
      payload: { stage: "create", reason: result.reason, createLatencyMs },
    });
    return Response.json({ error: "Dr. Paws isn't available right now. Your text answers still work." }, { status: 502 });
  }

  avatarSessionRegistry.register(result.conversationId, studentId);
  await logEvent(supabase, {
    traceId,
    eventName: "avatar_session_started",
    studentId,
    payload: { conversationId: result.conversationId, createLatencyMs },
  });

  return Response.json({ conversationId: result.conversationId, conversationUrl: result.conversationUrl });
}

/** Ends a conversation this student owns. Unknown or foreign IDs are rejected. */
export async function DELETE(request: Request) {
  const traceId = generateTraceId();
  const supabase = await createClient();

  const { data: claimsData } = await supabase.auth.getClaims();
  if (!claimsData?.claims) {
    return Response.json({ error: "Not signed in." }, { status: 401 });
  }
  const studentId = claimsData.claims.sub as string;

  const body = await request.json().catch(() => null);
  const conversationId = typeof body?.conversationId === "string" ? body.conversationId : "";
  if (!conversationId || !avatarSessionRegistry.isOwnedBy(conversationId, studentId)) {
    return Response.json({ error: "Session not found." }, { status: 404 });
  }

  // Read before remove() -- startedAtFor returns null once the session is
  // gone from the registry.
  const startedAt = avatarSessionRegistry.startedAtFor(conversationId);
  const durationMs = startedAt !== null ? Date.now() - startedAt : null;

  const result = await endTavusConversation({
    apiKey: process.env.TAVUS_API_KEY,
    conversationId,
  });
  avatarSessionRegistry.remove(conversationId);

  await logEvent(supabase, {
    traceId,
    eventName: result.ok ? "avatar_session_ended" : "avatar_failed",
    studentId,
    payload: result.ok
      ? { conversationId, ...(durationMs !== null ? { durationMs } : {}) }
      : { stage: "end", conversationId },
  });

  return Response.json({ ok: result.ok });
}
