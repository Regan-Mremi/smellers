import "dotenv/config";
import cookieParser from "cookie-parser";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { createServerClient } from "@supabase/ssr";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const isProduction = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT ?? 3000);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "32kb" }));
app.use(cookieParser());
app.get("/", (_req, res) => {
  res.redirect(302, "/index.html");
});
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  const requiredEnvironment = ["SUPABASE_URL", "SUPABASE_ANON_KEY", "PUBLIC_APP_URL"];
  const missingEnvironment = requiredEnvironment.filter((name) => !process.env[name]);
  if (missingEnvironment.length) {
    const message = `Missing required environment variables: ${missingEnvironment.join(", ")}`;
    console.error(message);
    return res.status(503).json({ error: message });
  }

  let publicUrl;
  let supabaseUrl;
  try {
    publicUrl = new URL(process.env.PUBLIC_APP_URL);
    supabaseUrl = new URL(process.env.SUPABASE_URL);
  } catch {
    const message = "PUBLIC_APP_URL and SUPABASE_URL must be valid URLs.";
    console.error(message);
    return res.status(503).json({ error: message });
  }
  if (isProduction && publicUrl.protocol !== "https:") {
    const message = "PUBLIC_APP_URL must use HTTPS in production.";
    console.error(message);
    return res.status(503).json({ error: message });
  }
  if (!["http:", "https:"].includes(supabaseUrl.protocol)) {
    const message = "SUPABASE_URL must use HTTP or HTTPS.";
    console.error(message);
    return res.status(503).json({ error: message });
  }

  res.locals.publicOrigin = publicUrl.origin;
  res.locals.supabase = createServerClient(
    supabaseUrl.toString(),
    process.env.SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return Object.entries(req.cookies ?? {}).map(([name, value]) => ({ name, value }));
        },
        setAll(cookiesToSet) {
          for (const { name, value, options } of cookiesToSet) {
            res.cookie(name, value, {
              ...options,
              httpOnly: true,
              secure: isProduction,
              sameSite: "lax",
              path: "/"
            });
          }
        }
      }
    }
  );
  next();
});

const asyncRoute = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);

function requireSameOrigin(req, res, next) {
  if (req.get("origin") !== res.locals.publicOrigin) {
    return res.status(403).json({ error: "Request origin was not accepted." });
  }
  next();
}

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many sign-in attempts. Try again later." }
});

const mfaRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many authenticator attempts. Try again later." }
});

const requireUser = asyncRoute(async (req, res, next) => {
  const { data, error } = await res.locals.supabase.auth.getUser();
  if (error || !data.user) {
    return res.status(401).json({ error: "Sign in to continue." });
  }
  req.user = data.user;
  next();
});

const requireMfa = asyncRoute(async (req, res, next) => {
  const { data, error } = await res.locals.supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (sendSupabaseError(res, error)) return;
  if (data.currentLevel !== "aal2") {
    return res.status(403).json({
      error: "Complete multi-factor verification before accessing company data.",
      mfa_required: true
    });
  }
  next();
});

function requireFields(body, fields) {
  const missing = fields.filter((field) => {
    const value = body?.[field];
    return typeof value !== "string" || value.trim() === "";
  });
  if (missing.length) {
    const error = new Error(`Required fields: ${missing.join(", ")}.`);
    error.status = 400;
    throw error;
  }
}

function sendSupabaseError(res, error) {
  if (error) {
    return res.status(400).json({ error: error.message });
  }
  return null;
}

app.post("/api/auth/signup", requireSameOrigin, authRateLimit, asyncRoute(async (req, res) => {
  requireFields(req.body, ["email", "password"]);
  if (req.body.password.length < 12 || req.body.password.length > 128) {
    return res.status(400).json({ error: "Password must be between 12 and 128 characters." });
  }
  const { data, error } = await res.locals.supabase.auth.signUp({
    email: req.body.email.trim(),
    password: req.body.password
  });
  if (sendSupabaseError(res, error)) return;
  res.status(201).json({
    authenticated: Boolean(data.session),
    message: data.session
      ? "Account created."
      : "Account created. Check your email to confirm it before signing in."
  });
}));

app.get("/api/auth/mfa/status", requireUser, asyncRoute(async (req, res) => {
  const [{ data: factors, error: factorsError }, { data: assurance, error: assuranceError }] = await Promise.all([
    res.locals.supabase.auth.mfa.listFactors(),
    res.locals.supabase.auth.mfa.getAuthenticatorAssuranceLevel()
  ]);
  if (sendSupabaseError(res, factorsError) || sendSupabaseError(res, assuranceError)) return;
  const verifiedTotp = (factors.totp || []).find((factor) => factor.status === "verified");
  res.json({
    current_level: assurance.currentLevel,
    verified_factor: verifiedTotp ? { id: verifiedTotp.id, friendly_name: verifiedTotp.friendly_name } : null
  });
}));

app.post("/api/auth/mfa/enroll", requireSameOrigin, mfaRateLimit, requireUser, asyncRoute(async (req, res) => {
  const { data: factors, error: factorsError } = await res.locals.supabase.auth.mfa.listFactors();
  if (sendSupabaseError(res, factorsError)) return;
  if ((factors.totp || []).some((factor) => factor.status === "verified")) {
    return res.status(409).json({ error: "A verified authenticator is already enrolled." });
  }

  for (const factor of (factors.totp || []).filter((item) => item.status === "unverified")) {
    const { error } = await res.locals.supabase.auth.mfa.unenroll({ factorId: factor.id });
    if (sendSupabaseError(res, error)) return;
  }

  const { data, error } = await res.locals.supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: "ERPMICROFINANCE"
  });
  if (sendSupabaseError(res, error)) return;
  res.status(201).json({
    factor_id: data.id,
    qr_code: data.totp.qr_code,
    secret: data.totp.secret
  });
}));

app.post("/api/auth/mfa/verify", requireSameOrigin, mfaRateLimit, requireUser, asyncRoute(async (req, res) => {
  const { factor_id, code } = req.body ?? {};
  if (typeof factor_id !== "string" || typeof code !== "string" || !/^\d{6,8}$/.test(code)) {
    return res.status(400).json({ error: "Enter the current code from your authenticator app." });
  }
  const { error } = await res.locals.supabase.auth.mfa.challengeAndVerify({
    factorId: factor_id,
    code
  });
  if (sendSupabaseError(res, error)) return;
  res.json({ verified: true });
}));

app.post("/api/auth/login", requireSameOrigin, authRateLimit, asyncRoute(async (req, res) => {
  requireFields(req.body, ["email", "password"]);
  const { data, error } = await res.locals.supabase.auth.signInWithPassword({
    email: req.body.email.trim(),
    password: req.body.password
  });
  if (sendSupabaseError(res, error)) return;
  res.json({ user: { id: data.user.id, email: data.user.email } });
}));

app.post("/api/auth/logout", requireSameOrigin, asyncRoute(async (req, res) => {
  const { error } = await res.locals.supabase.auth.signOut();
  if (sendSupabaseError(res, error)) return;
  res.status(204).end();
}));

app.get("/api/me", requireUser, requireMfa, asyncRoute(async (req, res) => {
  const { data, error } = await res.locals.supabase
    .from("organization_memberships")
    .select("organization_id, role, organizations(id, name, currency_code)")
    .eq("user_id", req.user.id)
    .eq("active", true);
  if (sendSupabaseError(res, error)) return;
  res.json({ user: { id: req.user.id, email: req.user.email }, memberships: data });
}));

app.get("/api/branches", requireUser, requireMfa, asyncRoute(async (req, res) => {
  requireFields(req.query, ["organization_id"]);
  const { data, error } = await res.locals.supabase
    .from("branches")
    .select("id, name, code, active")
    .eq("organization_id", req.query.organization_id)
    .eq("active", true)
    .order("name");
  if (sendSupabaseError(res, error)) return;
  res.json({ branches: data });
}));

app.post("/api/organizations", requireSameOrigin, requireUser, requireMfa, asyncRoute(async (req, res) => {
  requireFields(req.body, ["name"]);
  const { data, error } = await res.locals.supabase.rpc("create_organization", {
    p_name: req.body.name.trim(),
    p_tin: req.body.tin?.trim() || null
  });
  if (sendSupabaseError(res, error)) return;
  res.status(201).json({ organization_id: data });
}));

app.post("/api/branches", requireSameOrigin, requireUser, requireMfa, asyncRoute(async (req, res) => {
  requireFields(req.body, ["organization_id", "name", "code"]);
  const { data, error } = await res.locals.supabase
    .from("branches")
    .insert({
      organization_id: req.body.organization_id,
      name: req.body.name.trim(),
      code: req.body.code.trim().toUpperCase()
    })
    .select("id, name, code")
    .single();
  if (sendSupabaseError(res, error)) return;
  res.status(201).json({ branch: data });
}));

app.get("/api/memberships", requireUser, requireMfa, asyncRoute(async (req, res) => {
  requireFields(req.query, ["organization_id"]);
  const { data, error } = await res.locals.supabase
    .from("organization_memberships")
    .select("user_id, role, active, branch_access(branch_id)")
    .eq("organization_id", req.query.organization_id)
    .eq("active", true);
  if (sendSupabaseError(res, error)) return;
  res.json({ memberships: data });
}));

app.post("/api/memberships", requireSameOrigin, requireUser, requireMfa, asyncRoute(async (req, res) => {
  const { organization_id, user_id, role, branch_id } = req.body ?? {};
  if (!organization_id || !user_id || !role) {
    return res.status(400).json({ error: "Organization, existing user ID, and role are required." });
  }
  const { error } = await res.locals.supabase.rpc("grant_organization_access", {
    p_organization_id: organization_id,
    p_user_id: user_id,
    p_role: role,
    p_branch_id: branch_id || null
  });
  if (sendSupabaseError(res, error)) return;
  res.status(204).end();
}));

app.get("/api/accounts", requireUser, requireMfa, asyncRoute(async (req, res) => {
  requireFields(req.query, ["organization_id"]);
  const { data, error } = await res.locals.supabase
    .from("accounts")
    .select("id, code, name, account_type, active")
    .eq("organization_id", req.query.organization_id)
    .eq("active", true)
    .order("code");
  if (sendSupabaseError(res, error)) return;
  res.json({ accounts: data });
}));

app.post("/api/accounts", requireSameOrigin, requireUser, requireMfa, asyncRoute(async (req, res) => {
  requireFields(req.body, ["organization_id", "code", "name", "account_type"]);
  const { data, error } = await res.locals.supabase
    .from("accounts")
    .insert({
      organization_id: req.body.organization_id,
      code: req.body.code.trim(),
      name: req.body.name.trim(),
      account_type: req.body.account_type
    })
    .select("id, code, name, account_type")
    .single();
  if (sendSupabaseError(res, error)) return;
  res.status(201).json({ account: data });
}));

app.get("/api/journals", requireUser, requireMfa, asyncRoute(async (req, res) => {
  requireFields(req.query, ["organization_id", "branch_id"]);
  const { data, error } = await res.locals.supabase
    .from("journal_entries")
    .select("id, reference, entry_date, description, status, created_at, journal_lines(debit, credit, accounts(code, name))")
    .eq("organization_id", req.query.organization_id)
    .eq("branch_id", req.query.branch_id)
    .order("created_at", { ascending: false })
    .limit(50);
  if (sendSupabaseError(res, error)) return;
  res.json({ journals: data });
}));

app.post("/api/journals", requireSameOrigin, requireUser, requireMfa, asyncRoute(async (req, res) => {
  const { organization_id, branch_id, reference, entry_date, description, lines } = req.body ?? {};
  if (!organization_id || !branch_id || !entry_date || !description || !Array.isArray(lines)) {
    return res.status(400).json({ error: "Organization, branch, date, description, and journal lines are required." });
  }
  const { data, error } = await res.locals.supabase.rpc("save_journal_draft", {
    p_organization_id: organization_id,
    p_branch_id: branch_id,
    p_reference: reference?.trim() || null,
    p_entry_date: entry_date,
    p_description: description.trim(),
    p_lines: lines
  });
  if (sendSupabaseError(res, error)) return;
  res.status(201).json({ journal_id: data });
}));

app.post("/api/journals/:id/post", requireSameOrigin, requireUser, requireMfa, asyncRoute(async (req, res) => {
  const { data, error } = await res.locals.supabase.rpc("post_journal_entry", {
    p_entry_id: req.params.id
  });
  if (sendSupabaseError(res, error)) return;
  res.json({ journal_id: data, status: "posted" });
}));

app.get("/api/audit", requireUser, requireMfa, asyncRoute(async (req, res) => {
  requireFields(req.query, ["organization_id"]);
  const { data, error } = await res.locals.supabase
    .from("audit_events")
    .select("id, actor_id, entity, operation, branch_id, created_at")
    .eq("organization_id", req.query.organization_id)
    .order("created_at", { ascending: false })
    .limit(30);
  if (sendSupabaseError(res, error)) return;
  res.json({ events: data });
}));

const publicDirectory = path.join(__dirname, "public");
app.use(express.static(publicDirectory, { index: "index.html" }));

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err.status) ? err.status : 500;
  if (status >= 500) console.error("Request failed:", err.message);
  res.status(status).json({
    error: status >= 500 ? "The request could not be completed." : err.message
  });
});

if (!process.env.VERCEL) {
  app.listen(port, () => {
    console.log(`ERPMICROFINANCE listening on port ${port}`);
  });
}

export default app;
