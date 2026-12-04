import { NextResponse } from "next/server";
import { inngest } from "@/lib/inngest/client";
import { createServerSupabase } from "@/lib/supabase/server";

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

  await inngest.send({
    name: "gmail/sync.requested",
    data: { userId: user.id },
  });

  return NextResponse.json({ queued: true, message: "Background sync queued via Inngest" });
}
