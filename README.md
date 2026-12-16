# ERPMICROFINANCE

A vanilla HTML/CSS/JavaScript finance workspace with a small Express backend and Supabase Auth/Postgres. This is a working starting point, not a complete or certified ERP.

## Connect to Supabase

1. Create a project at [supabase.com](https://supabase.com) and wait for its database to finish provisioning.
2. In the Supabase dashboard, open **Project Settings → API** and copy the **Project URL** and **anon/public key**. Do not copy or use the `service_role` key.
3. In **SQL Editor**, run these migrations in order: `supabase/migrations/202612120001_initial_erp.sql`, `supabase/migrations/202612120002_mfa_enforcement.sql`, then `supabase/migrations/202612160001_remove_mfa_requirement.sql`. If you already ran the first two, run only the final migration. It removes the app's authenticator-app requirement.
4. To inspect the resulting records in Supabase, open **Table Editor** and select a table such as `organizations`, `branches`, or `journal_entries`.
5. In the project root, copy `.env.example` to `.env` and set:
   ```env
   SUPABASE_URL=https://YOUR_PROJECT.supabase.co
   SUPABASE_ANON_KEY=YOUR_SUPABASE_ANON_KEY
   PUBLIC_APP_URL=http://localhost:3000
   PORT=3000
   NODE_ENV=development
   ```
   The Express server connects to Supabase using these values and the signed-in user's session.

## Run locally

1. Use Node.js 20 LTS or later.
2. Install dependencies with `npm install`, then start the app with `npm start`.
3. Open `http://localhost:3000`, create an account, confirm the email if your Supabase Auth settings require it, and sign in.
4. After confirming your email and signing in, create your organization and first branch. No phone authenticator app is required.

To confirm the database connection, successful sign-in and organization setup should load the company and branch in the workspace. If setup fails, check that the migrations ran without errors, the project URL/key in `.env` are correct, and the server was restarted after editing `.env`.

Never put a Supabase service-role key in the browser or this application. The server uses only the anon key and the signed-in user's session; PostgreSQL row-level security is the authorization boundary.

## Deploy to Vercel

1. Import the GitHub repository into Vercel and leave the framework preset set to **Other** (or **Express** if detected). The app entry point is `server.js`; frontend assets are in `public/`, and `vercel.json` routes `/` to the static homepage.
2. In **Project Settings → Environment Variables**, add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `PUBLIC_APP_URL`. Set `PUBLIC_APP_URL` to the exact HTTPS origin of your deployed app, such as `https://your-project.vercel.app`. Do not include a trailing path.
3. In Supabase **Authentication → URL Configuration**, set **Site URL** to your deployed app origin and add that same origin to **Redirect URLs**. For local testing, also add `http://localhost:3000`. Verification emails redirect to the origin configured by `PUBLIC_APP_URL`.
4. Redeploy after setting environment variables. Vercel does not read your local `.env` file.

## What's included

- Server-mediated Supabase password sign-in with `HttpOnly`, `SameSite=Lax` session cookies; no browser `localStorage` auth tokens.
- Email confirmation and password sign-in; authenticator-app MFA is not required by the app.
- Organization and branch setup; TZS organization currency.
- Organization membership roles and branch grants enforced by PostgreSQL RLS.
- Organization chart of accounts and balanced journal drafts.
- Posting RPC with a separate approver role and a maker/checker restriction for approvers.
- Database-triggered audit events with no application write policy.
- Same-origin checks on mutations, security headers, and rate-limited sign-in/sign-up.

## Before production

- Deploy only behind HTTPS; set `NODE_ENV=production` and `PUBLIC_APP_URL` to the exact HTTPS origin.
- Configure email confirmation, password/recovery policies, and disable public sign-up when onboarding is controlled. This app does not require authenticator-app MFA.
- Configure backups, point-in-time recovery, monitoring, alerting, retention, and a tested incident-recovery process.
- Restrict Supabase project-owner/service-role access. Database owners and service-role credentials can bypass RLS; no application can make those privileged operators technically unable to access or alter data. Use a separate, externally retained audit export for stronger tamper evidence.
- Supabase encrypts managed database storage at rest under its platform controls. This app does not add field-level encryption or customer-managed keys.
- The HttpOnly cookie prevents ordinary browser JavaScript from reading session tokens, but does not protect an unlocked device/browser session from its operator or malware. Use device controls, short session lifetimes, and re-authentication for sensitive operations.
- Add workflows still needed for a real deployment: email invitations and access revocation, maker-checker configuration, period close, reversals, tax/VAT/withholding rules, invoices, payments, bank reconciliation, payroll, inventory, financial statements, exports, and regulator-specific report validation.
- MFA is not required for application data access. If you enable MFA in Supabase, ensure its enforcement policy matches your desired sign-in flow.
- Tanzania tax requirements and IFRS reporting must be configured and independently reviewed against current TRA requirements and the entity's reporting framework. This foundation intentionally does not invent tax rates or claim regulatory certification.

## Security notes

The migrations intentionally omit delete policies for financial records and audit rows. Use reversal/correction workflows rather than deleting posted records. Never use the Supabase service-role key in client-visible code. Browser/device access to an already-unlocked account remains a device-security risk; use secure workstation practices.
