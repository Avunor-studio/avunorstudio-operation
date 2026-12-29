# Avunor Ops

Internal operations console for **Avunor Studio** — built on **Vercel** (**Vite SPA** + **Vercel Functions** running **Hono**), **React 19**, **Neon Postgres** (Drizzle ORM), **Private Vercel Blob**, **Vercel Cron**, **Clerk**, and **Google Gemini (OAuth 2.0)**.

## Architecture Overview

- **Frontend (`src/client/`)**: React 19 + Vite + Tailwind CSS v4 SPA output to `dist/` and served via Vercel CDN.
- **Backend (`api/index.ts` → `src/server/`)**: Hono REST & SSE API deployed as a Vercel Web Standard Function (`maxDuration: 60`, region `sin1`) with daily Vercel Cron (`/api/cron/daily-alerts`, `30 3 * * *` UTC / 09:00 IST).
- **Database (`src/server/db/schema.ts`)**: 21 Postgres tables on Neon (serverless HTTP driver) managed with Drizzle Kit migrations under `drizzle/`.
- **Storage (`STUDIO_FILES` via `src/server/lib/storage.ts`)**: Private Vercel Blob store for expense receipts, generated invoice/quote PDFs, and signed contract certificates, with an automatic in-memory fallback when `BLOB_READ_WRITE_TOKEN` is unset (local dev/tests).
- **RBAC (`src/shared/permissions.ts`)**: Discord-style hierarchical roles with explicit Allow/Deny overrides (Deny always wins over Allow, Owner bypasses all checks).
- **Public Client Links**: Tokenized, unauthenticated views for invoices (with scannable inline SVG/PDF UPI QR codes) at `/invoice/:token` and e-signable contracts at `/contract/:token`.

## Local Development

```bash
npm install
cp .dev.vars.example .dev.vars   # Fill in local secrets (or use .env.local)
npm run db:migrate               # Apply SQL migrations to Neon
npm run dev                      # Start Vite SPA + local Hono /api middleware
```

## Verification Commands

```bash
npm run typecheck
npm run test
npm run build
```

## Setup Guide

### 1. Neon Postgres
1. Create a Neon project and copy its pooled connection string (`DATABASE_URL`).
2. Generate or apply schema migrations:
   ```bash
   npm run db:generate   # Only when modifying src/server/db/schema.ts
   npm run db:migrate
   ```
3. Add `DATABASE_URL` in your Vercel project Environment Variables.

### 2. Clerk (Invite-Only Auth)
1. Create a Clerk application and **disable public sign-ups** (invite-only mode).
2. Add `VITE_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and `OWNER_BOOTSTRAP_EMAIL` in Vercel Environment Variables.
3. The first sign-in matching `OWNER_BOOTSTRAP_EMAIL` is automatically provisioned as `Owner` and linked to the seeded system roles. All other members must be invited first via **Roles & Access → Invite Member**.
4. For local UI testing without Clerk, set `DEV_BYPASS_AUTH=true` in `.dev.vars` or `.env.local` (never enable in production).

### 3. Google Cloud OAuth 2.0 (AI Ops Agent — Option A)
No static Gemini API key is used. The AI assistant authenticates via official **Google Cloud OAuth 2.0 + PKCE (S256)** with AES-256-GCM encrypted tokens stored in `oauth_connections`.
1. In Google Cloud Console, enable the **Generative Language API**.
2. Create an **OAuth 2.0 Client ID** (Web application).
3. Add authorized redirect URIs:
   - Local: `http://localhost:5173/api/oauth/google/callback`
   - Production: `https://<your-domain>/api/oauth/google/callback`
4. Generate a 32-byte encryption key (`openssl rand -base64 32`) and set these Vercel Environment Variables:
   - `GOOGLE_OAUTH_CLIENT_ID`
   - `GOOGLE_OAUTH_CLIENT_SECRET`
   - `GOOGLE_OAUTH_REDIRECT_URI`
   - `OAUTH_ENCRYPTION_KEY`
   - `GEMINI_MODEL` (optional, defaults to `gemini-2.5-flash`)
5. Connect your Google account under **Settings → AI Agent (OAuth)**.

### 4. Resend (Email Alerts)
1. Verify your sending domain in Resend and create an API key.
2. Add `RESEND_API_KEY` and `EMAIL_FROM` in Vercel Environment Variables.
3. Configure recipient and reminder day offsets under **Settings → Email & WhatsApp Alerts** and verify with **Send Test Alert**.

### 5. Meta WhatsApp Cloud API (v22.0)
1. Create a Meta app with the **WhatsApp** product enabled.
2. Copy your **Phone Number ID** and generate a permanent **System User Access Token**.
3. Add `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, and optionally `WHATSAPP_TEMPLATE_NAME` (falls back to text messages) in Vercel Environment Variables.

### 6. Private Vercel Blob Store
1. In the Vercel dashboard, create a **Private** Blob store connected to the project.
2. Vercel automatically injects `BLOB_READ_WRITE_TOKEN` into your deployment environment.
3. Locally, omitting `BLOB_READ_WRITE_TOKEN` falls back to an in-memory map for dev and tests.

### 7. Vercel Cron Security
Add `CRON_SECRET` to your Vercel Environment Variables. Vercel automatically sends `Authorization: Bearer <CRON_SECRET>` when invoking `/api/cron/daily-alerts` daily at `30 3 * * *` (09:00 IST).

### 8. Production Deployment
Configure `APP_URL` if using a custom domain (otherwise `vercel-env.ts` derives it from `VERCEL_PROJECT_PRODUCTION_URL` / `VERCEL_URL`). Deploy via:
```bash
npm run deploy
```
Push to `main` triggers `.github/workflows/ci-deploy.yml`, which runs `typecheck`, `test`, `build`, applies Neon migrations, and deploys prebuilt output via Vercel CLI. Configure these GitHub repository secrets:
- `DATABASE_URL`
- `VERCEL_TOKEN`
- `VERCEL_ORG_ID`
- `VERCEL_PROJECT_ID`
