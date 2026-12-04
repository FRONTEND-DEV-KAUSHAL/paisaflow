import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { extractTransactionFromEmail } from "@/lib/ai/extract-transaction";
import { reconcileTransaction } from "@/lib/pipeline/reconcile";
import { createServerSupabase } from "@/lib/supabase/server";

const BodySchema = z.object({
  sender: z.string().default("alerts@hdfcbank.net"),
  subject: z.string().min(1),
  bodyText: z.string().min(1),
});

export async function POST(request: NextRequest) {
  // Live mode: only signed-in users may spend the Gemini quota.
  const supabase = process.env.NEXT_PUBLIC_DEMO_MODE === "true" ? null : createServerSupabase();
  if (supabase && !(await supabase.auth.getUser()).data.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const json = await request.json();
    const parsed = BodySchema.parse(json);
    const extracted = await extractTransactionFromEmail({
      gmailMessageId: `sandbox_${Date.now()}`,
      sender: parsed.sender,
      subject: parsed.subject,
      bodyText: parsed.bodyText,
      receivedAt: new Date().toISOString(),
      snippet: parsed.bodyText.slice(0, 180),
    });

    if (!extracted.is_financial_transaction || !extracted.amount) {
      return NextResponse.json({ extracted, reconciled: null });
    }

    const reconciled = reconcileTransaction(extracted);
    return NextResponse.json({ extracted, reconciled });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid input" },
      { status: 400 }
    );
  }
}
