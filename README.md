# ERPMICROFINANCE

A vanilla HTML/CSS/JavaScript finance workspace with a small Express backend and Supabase Auth/Postgres. This is a working starting point, not a complete or certified ERP.

## Connect to Supabase

1. Create a project at [supabase.com](https://supabase.com) and wait for its database to finish provisioning.
2. In the Supabase dashboard, open **Project Settings → API** and copy the **Project URL** and **anon/public key**. Do not copy or use the `service_role` key.
3. In **SQL Editor**, run `supabase/migrations/202612120001_initial_erp.sql`, followed by `supabase/migrations/202612120002_mfa_enforcement.sql`. Run each complete migration in order; they create the tables, security policies, and functions this app needs.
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
4. On first sign-in, enroll an authenticator app and verify its current code. Then create your organization and first branch.

To confirm the database connection, successful sign-in and organization setup should load the company and branch in the workspace. If setup fails, check that the two migration scripts ran without errors, the project URL/key in `.env` are correct, and the server was restarted after editing `.env`.

Never put a Supabase service-role key in the browser or this application. The server uses only the anon key and the signed-in user's session; PostgreSQL row-level security is the authorization boundary.

## Deploy to Vercel

1. Import the GitHub repository into Vercel and leave the framework preset set to **Other** (or **Express** if detected). The app entry point is `server.js`; frontend assets are in `public/`, and `vercel.json` routes `/` to the static homepage.
2. In **Project Settings → Environment Variables**, add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `PUBLIC_APP_URL`. Set `PUBLIC_APP_URL` to the exact HTTPS origin of your deployed app, such as `https://your-project.vercel.app`. Do not include a trailing path.
3. Apply the Supabase migrations listed above and add your deployed URL to the Supabase Auth site's **Site URL** and **Redirect URLs**.
4. Redeploy after setting environment variables. Vercel does not read your local `.env` file.

## What's included

- Server-mediated Supabase password sign-in with `HttpOnly`, `SameSite=Lax` session cookies; no browser `localStorage` auth tokens.
- Mandatory TOTP authenticator enrollment and challenge flow; app routes and database row-level security require Supabase AAL2 before exposing organization data.
- Organization and branch setup; TZS organization currency.
- Organization membership roles and branch grants enforced by PostgreSQL RLS.
- Organization chart of accounts and balanced journal drafts.
- Posting RPC with a separate approver role and a maker/checker restriction for approvers.
- Database-triggered audit events with no application write policy.
- Same-origin checks on mutations, security headers, and rate-limited sign-in/sign-up.

## Before production

- Deploy only behind HTTPS; set `NODE_ENV=production` and `PUBLIC_APP_URL` to the exact HTTPS origin.
- Configure email confirmation, password/recovery policies, and disable public sign-up when onboarding is controlled. TOTP MFA is required by the app and database migration; verify the Supabase project's MFA settings before launch.
- Configure backups, point-in-time recovery, monitoring, alerting, retention, and a tested incident-recovery process.
- Restrict Supabase project-owner/service-role access. Database owners and service-role credentials can bypass RLS; no application can make those privileged operators technically unable to access or alter data. Use a separate, externally retained audit export for stronger tamper evidence.
- Supabase encrypts managed database storage at rest under its platform controls. This app does not add field-level encryption or customer-managed keys.
- The HttpOnly cookie prevents ordinary browser JavaScript from reading session tokens, but does not protect an unlocked device/browser session from its operator or malware. Use device controls, MFA, short session lifetimes, and re-authentication for sensitive operations.
- Add workflows still needed for a real deployment: email invitations and access revocation, maker-checker configuration, period close, reversals, tax/VAT/withholding rules, invoices, payments, bank reconciliation, payroll, inventory, financial statements, exports, and regulator-specific report validation.
- MFA is required for application data access, but this does not protect an unlocked, actively authenticated device from its operator or malware. Use device controls, short Supabase session limits, and independent re-authentication for high-risk actions before production.
- Tanzania tax requirements and IFRS reporting must be configured and independently reviewed against current TRA requirements and the entity's reporting framework. This foundation intentionally does not invent tax rates or claim regulatory certification.

## Security notes

The migration intentionally omits delete policies for financial records and audit rows. Use reversal/correction workflows rather than deleting posted records. Never use the Supabase service-role key in client-visible code. Browser/device access to an already-unlocked account remains a device-security risk; enforce MFA and secure workstation practices.
