import { NextResponse } from "next/server";
import { inngest } from "@/lib/inngest/client";
import { createServerSupabase } from "@/lib/supabase/server";

// A run this old was cut off, so it no longer blocks a new one.
const RUN_TIMEOUT_MS = 30 * 60 * 1000;

export async function POST() {
  const supabase = createServerSupabase();
  if (!supabase || process.env.NEXT_PUBLIC_DEMO_MODE === "true") {
    return NextResponse.json({
      mode: "demo",
      message: "Simulated sync completed in Demo Mode",
      emailsScanned: 12,
      transactionsCreated: 2,
      duplicatesSkipped: 9,
      needsReview: 1,
    });
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const [{ data: connection }, { data: running }] = await Promise.all([
    supabase.from("gmail_connections").select("sync_status").eq("user_id", user.id).maybeSingle(),
    supabase
      .from("sync_runs")
      .select("id")
      .eq("user_id", user.id)
      .eq("status", "running")
      .gte("started_at", new Date(Date.now() - RUN_TIMEOUT_MS).toISOString())
      .limit(1),
  ]);
  if (!connection || connection.sync_status === "disconnected") {
    return NextResponse.json({ error: "Connect Gmail first." }, { status: 409 });
  }
  if (connection.sync_status === "error") {
    return NextResponse.json(
      { error: "Gmail access has expired. Reconnect Gmail to sync." },
      { status: 409 }
    );
  }
  if (running?.length) {
    return NextResponse.json({ alreadyRunning: true });
  }

  try {
    await inngest.send({
      name: "gmail/sync.requested",
      data: { userId: user.id },
    });
  } catch {
    return NextResponse.json(
      { error: "Couldn't reach Inngest. Check INNGEST_EVENT_KEY in your hosting settings." },
      { status: 502 }
    );
  }

  return NextResponse.json({ queued: true, message: "Background sync queued via Inngest" });
}
