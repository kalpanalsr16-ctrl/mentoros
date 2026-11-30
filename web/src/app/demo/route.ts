import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Recruiter-facing entry point: `/demo` signs the visitor into the one
 * account configured via DEMO_STUDENT_EMAIL/PASSWORD and drops them
 * straight into `/chat` -- no sign-up, no credentials to hand out on a
 * resume.
 *
 * Milestone B: this route itself never hardcodes which account that is,
 * so pointing `/demo` at a fresh, isolated account -- to give a visitor a
 * clean conversation history instead of one shared across everyone who's
 * ever clicked the link -- is purely an operational change (update the
 * env vars, mark that account's `profiles.is_demo = true` per migration
 * 0033 so the demo-specific caps in rate-limit.ts/voice-limits.ts apply
 * to it), not a code change. Cost is bounded two ways regardless of which
 * account is configured: that account's own daily message/voice caps,
 * and the cross-account ceiling in get_demo_usage_today() if more than
 * one demo-flagged account exists at once.
 */
export async function GET(request: Request) {
  // Milestone B: admin kill-switch. Deliberately the simplest possible
  // version -- one env var, checked first, no dashboard or database
  // round trip required to take every demo link offline at once.
  if (process.env.DEMO_ACCESS_DISABLED === "true") {
    return NextResponse.json({ error: "The demo is not available right now." }, { status: 503 });
  }

  const email = process.env.DEMO_STUDENT_EMAIL;
  const password = process.env.DEMO_STUDENT_PASSWORD;

  if (!email || !password) {
    return NextResponse.json({ error: "Demo is not configured." }, { status: 500 });
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    return NextResponse.json({ error: "Demo is temporarily unavailable." }, { status: 500 });
  }

  return NextResponse.redirect(new URL("/chat", request.url));
}
