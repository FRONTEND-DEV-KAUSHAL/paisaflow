<div align="center">

# PaisaFlow

**Your bank already emails you every transaction. PaisaFlow reads those emails and keeps the ledger for you.**

A self-hosted personal expense tracker for India: it reads bank, UPI and card alerts from Gmail every night, extracts each transaction with Gemini, removes duplicates, and shows where your money went. No manual entry, no CSV imports, no bank passwords.

[![Next.js](https://img.shields.io/badge/Next.js-14-000?logo=nextdotjs)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%2B%20Auth-3FCF8E?logo=supabase&logoColor=white)](https://supabase.com)
[![Gemini](https://img.shields.io/badge/Gemini-Flash%20Lite-4285F4?logo=googlegemini&logoColor=white)](https://ai.google.dev)
[![Inngest](https://img.shields.io/badge/Inngest-nightly%20jobs-111)](https://www.inngest.com)
[![Cost](https://img.shields.io/badge/running%20cost-%E2%82%B90%2Fmonth-success)](#what-it-costs)

<img src="docs/dashboard.png" alt="PaisaFlow dashboard: net spend this month, 6-month cashflow, spending by category, daily spend, budgets and recurring payments" width="900">

</div>

## Why

Every UPI payment, card swipe, salary credit and SIP debit already lands in your inbox as an alert. PaisaFlow turns that pile of emails into a clean, categorized ledger, automatically, and it runs entirely on free tiers.

## Features

- **Hands-off sync.** Reads only bank and payment alerts from Gmail (read-only access) every night at 10 PM IST, plus a "Sync Gmail" button for right now.
- **AI extraction with guard rails.** Gemini Flash Lite turns each email into a typed transaction, checked against a strict Zod schema. OTPs, promos and declined payments are ignored.
- **No double counting.** Three layers of deduplication: Gmail message ID, bank reference number (UTR/RRN), and a SHA-256 fingerprint of amount, merchant and time.
- **Five clean buckets.** Expense, income, refund, investment and transfer are kept apart, so a SIP or a self-transfer never inflates your spending.
- **Review queue.** Low-confidence extractions are flagged for a one-click approve or edit.
- **Merchant rules that learn from you.** Fix a transaction once, tick "Always use this", and that merchant is right from then on. Also editable in the Budgets & Rules tab.
- **Budgets and alerts.** Set monthly limits and see what is near or over them, charges much larger than usual, and new recurring payments.
- **CSV export** of whatever the table is showing, and an **Ignore** button for rows that should not count.
- **Resumable sync.** Emails are read one at a time under Gemini's per-minute limit. If a run is cut off, the next one starts at the first email it missed.
- **Dashboard.** Net spend for any month, 6-month cashflow, spending by category, the last 7 days, budgets and recurring payments. Works on phones too.
- **Friends.** See what you lent each person, what came back and what you gave for good. Pick someone you already pay by UPI and their past payments move over; new ones follow.
- **Cash wallet.** Withdrawals add to it, cash spending reduces it. Count your cash now and then, and any gap is logged as untracked cash.
- **Telegram bot (optional).** Send `chai 20`, `gave raj 1000`, `count 1400` or a photo of a bill. It also reminds you to count cash on Sundays, and warns you about budgets and expired Gmail access.
- **Demo mode.** Run it with zero accounts or keys to try the whole UI on sample data.

<div align="center">
<img src="docs/mobile.png" alt="PaisaFlow on a phone" width="260">
</div>

## How it works

```mermaid
flowchart LR
  A[Gmail<br/>read-only] -->|nightly via Inngest| B[Filter bank,<br/>UPI and card alerts]
  B --> C[Parse MIME<br/>body and headers]
  C --> D[Gemini Flash Lite<br/>+ Zod schema]
  D --> E[Deduplicate<br/>msg ID, UTR, hash]
  E --> F[Merchant rules<br/>and classification]
  F --> G[(Supabase Postgres<br/>with row-level security)]
  G --> H[Dashboard]
```

| Stage | Where |
| --- | --- |
| Gmail OAuth (read-only), tokens encrypted with AES-256-GCM | `src/app/api/gmail/*`, `src/lib/crypto.ts` |
| Financial-email filter and MIME parser | `src/lib/gmail/parser.ts` |
| AI extraction (Gemini, model fallback, Zod schema) | `src/lib/ai/extract-transaction.ts` |
| Deduplication | `src/lib/pipeline/dedupe.ts` |
| Merchant rules and classification | `src/lib/pipeline/reconcile.ts` |
| Nightly job | `src/lib/inngest/functions.ts` |
| Pacing, retries and resuming | `src/lib/sync/*` |
| Friends and cash maths | `src/lib/ledger/*` |
| Telegram bot | `src/lib/telegram/*`, `src/app/api/telegram/*` |
| Database schema and RLS policies | `supabase/migrations/*` |

## Tech stack

| Layer | Choice |
| --- | --- |
| App | Next.js 14 (App Router), React 18, TypeScript |
| UI | Tailwind CSS, shadcn/ui primitives, TanStack Table, React Hook Form |
| Data and auth | Supabase Postgres, email magic-link sign-in, row-level security |
| AI | Vercel AI SDK with Gemini Flash Lite |
| Background jobs | Inngest (cron and event triggered) |
| Mail | Gmail API, `gmail.readonly` scope only |
| Hosting | Vercel |

## Try it in 2 minutes (demo mode)

No accounts or API keys needed:

```bash
git clone https://github.com/<you>/paisaflow.git
cd paisaflow
npm install
cp .env.example .env.local      # NEXT_PUBLIC_DEMO_MODE=true is already set
npm run dev                     # http://localhost:3000
```

Run the tests (the pipeline on 8 sample bank emails, then the sync logic):

```bash
npm test
```

## Run it for real

You need free accounts on Supabase, Google Cloud, Google AI Studio, Inngest and Vercel.

1. **Supabase.** Create a project, then run the files in `supabase/migrations` in order in the SQL Editor. Under Authentication, URL Configuration, set the Site URL to your domain and add `https://your-domain/**` as a redirect URL.
2. **Google Cloud.** Enable the Gmail API. Configure the OAuth consent screen (External) with the scopes `gmail.readonly` and `userinfo.email`, and add yourself as a test user. Create a Web OAuth client with the redirect URI `https://your-domain/api/gmail/callback`.
3. **Google AI Studio.** Create an API key for Gemini.
4. **Vercel.** Import the repo, add the environment variables below, deploy, and attach your domain.
5. **Inngest.** Install the Inngest integration on Vercel (or add the two keys yourself), then sync the app at `https://your-domain/api/inngest`.
6. Open your domain, sign in with the emailed link, and click **Connect Gmail** on the pipeline tab.

### Telegram bot (optional)

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot` and follow the steps.
2. Add the token it gives you as `TELEGRAM_BOT_TOKEN` and redeploy. Anyone with the token controls the bot, so keep it secret.
3. In the app, open Friends & Cash, choose **Connect Telegram**, and press Start in the chat that opens.

The bot only answers the chat you connect. Telegram bot chats are not end-to-end encrypted, so never send card numbers, PINs or OTPs.

### Environment variables

| Variable | What it is |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | Your deployed URL, e.g. `https://expenses.example.com` |
| `NEXT_PUBLIC_DEMO_MODE` | `true` for sample data, `false` for live mode |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon key (safe in the browser; RLS protects the data) |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service role key, server only |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth web client |
| `GOOGLE_REDIRECT_URI` | `https://your-domain/api/gmail/callback` |
| `TOKEN_ENCRYPTION_KEY` | 64 hex characters, from `openssl rand -hex 32` |
| `GOOGLE_GENERATIVE_AI_API_KEY` | Gemini API key from Google AI Studio |
| `GEMINI_SECONDS_BETWEEN_CALLS` | Optional, default `5`. Lower it if your Gemini plan allows more than 15 requests a minute |
| `INNGEST_EVENT_KEY` / `INNGEST_SIGNING_KEY` | From your Inngest app |
| `TELEGRAM_BOT_TOKEN` | Optional, from [@BotFather](https://t.me/BotFather) |
| `NEXT_PUBLIC_SENTRY_DSN` | Optional, for error tracking |

## Privacy and security

- **Read-only Gmail.** The app can never send, delete or change your mail, and it only fetches messages that match a bank-alert search.
- **Encrypted tokens.** Gmail access and refresh tokens are encrypted with AES-256-GCM before they reach the database.
- **Row-level security.** Every table is locked to its owner with Postgres RLS policies.
- **Session-bound connect.** Gmail is attached to the signed-in Supabase user, never to an ID passed in a URL.
- **Self-hosted.** Your transactions live in your own Supabase project. Nothing is shared with anyone else.

## What it costs

| Service | Free tier used for |
| --- | --- |
| Vercel Hobby | Hosting and API routes |
| Supabase Free | Postgres and auth |
| Gemini API (free tier) | A nightly run is typically 5 to 30 emails |
| Inngest Free | One cron job a night, plus manual syncs |

## Known limits

- While the Google OAuth app is in **Testing** mode, Google expires refresh tokens after 7 days. Publish the app (an unverified app is fine for personal use, up to 100 users) to keep Gmail connected. When access does expire, the app shows a Reconnect button.
- One sync runs at a time for the whole app, because every user shares the same Gemini quota.
- The email filter and prompts are tuned for Indian banks, UPI and INR.

## Roadmap

- [x] Budget and merchant-rule editor in the app
- [x] Learn merchant rules from your manual corrections
- [x] In-app alerts for budgets, new subscriptions and unusual charges
- [x] Send budget alerts by Telegram
- [ ] Ask questions about your spending in plain language
- [x] Receipt photo capture for cash expenses, through the Telegram bot
