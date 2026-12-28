import { serve } from "inngest/next";
import { inngest } from "@/lib/inngest/client";
import { syncGmailTransactions } from "@/lib/inngest/functions";

// The longest a single step may take on Vercel's free plan.
export const maxDuration = 60;

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [syncGmailTransactions],
});
