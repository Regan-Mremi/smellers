const state = {
  authMode: "login",
  mfaFactorId: null,
  user: null,
  memberships: [],
  teamMembers: [],
  activeRole: null,
  organization: null,
  branch: null,
  branches: [],
  accounts: [],
  journals: [],
  auditEvents: [],
  view: "overview"
};

const $ = (selector) => document.querySelector(selector);
const authScreen = $("#auth-screen");
const appScreen = $("#app-screen");
const mfaScreen = $("#mfa-screen");
const authMessage = $("#auth-message");
const globalMessage = $("#global-message");

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...options.headers },
    ...options
  });
  if (response.status !== 204 && !response.headers.get("content-type")?.includes("application/json")) {
    throw new Error("The application server returned an unexpected response. Start it with npm start and try again.");
  }
  const body = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(body?.error || "The request could not be completed.");
  return body;
}

function showMessage(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle("error", isError);
}

function money(value) {
  return new Intl.NumberFormat("en-TZ", { style: "currency", currency: "TZS", minimumFractionDigits: 2 }).format(Number(value || 0));
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isSignup = mode === "signup";
  document.querySelectorAll(".auth-tab").forEach((tab) => {
    const active = tab.dataset.authMode === mode;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  $("#auth-eyebrow").textContent = isSignup ? "GET STARTED" : "WELCOME BACK";
  $("#auth-title").innerHTML = isSignup ? "A clearer start<br>for your business." : "Your books,<br>in better focus.";
  $("#auth-description").textContent = isSignup
    ? "Create your account to set up a workspace or join your finance team."
    : "Sign in to pick up where your finance team left off.";
  $("#auth-email-label").textContent = isSignup ? "Work email" : "Email address";
  $("#auth-email").placeholder = isSignup ? "you@company.co.tz" : "Enter your email address";
  $("#auth-submit").innerHTML = isSignup ? 'Create account <span aria-hidden="true">→</span>' : 'Sign in securely <span aria-hidden="true">→</span>';
  $("#password-confirm-label").hidden = !isSignup;
  $("#auth-password-confirm").hidden = !isSignup;
  $("#auth-password-confirm").required = isSignup;
  $("#password-guidance").hidden = !isSignup;
  $("#auth-footnote").textContent = isSignup
    ? "If email confirmation is enabled, we’ll send you a link to verify your address."
    : "";
  $("#auth-footnote").hidden = !isSignup;
  $("#aside-kicker").textContent = isSignup ? "A BETTER WAY TO GET STARTED" : "MADE FOR TANZANIAN TEAMS";
  $("#aside-title").innerHTML = isSignup ? "Start with clarity.<br>Grow with confidence." : "Every branch.<br>One clear picture.";
  $("#aside-description").textContent = isSignup
    ? "Start with a secure workspace for your organization's accounts, branches, and approvals."
    : "Bring your accounting work together in a calmer, more connected workspace.";
  $("#auth-password").autocomplete = mode === "login" ? "current-password" : "new-password";
  $("#auth-password").minLength = mode === "login" ? 1 : 12;
  $("#auth-password").placeholder = isSignup ? "At least 12 characters" : "Enter your password";
  $("#auth-password-confirm").value = "";
  $("#auth-password").value = "";
  $("#password-visibility").textContent = "Show";
  $("#password-visibility").setAttribute("aria-label", "Show password");
  $("#password-visibility").setAttribute("aria-pressed", "false");
  $("#auth-password").type = "password";
  $("#auth-form").setAttribute("aria-labelledby", isSignup ? "signup-tab" : "login-tab");
  showMessage(authMessage, "");
}

async function loadWorkspace() {
  const data = await api("/api/me");
  state.user = data.user;
  state.memberships = data.memberships;
  state.organization = state.memberships[0]?.organizations ?? null;
  state.activeRole = state.memberships[0]?.role ?? null;
  authScreen.hidden = true;
  appScreen.hidden = false;
  $("#user-avatar").textContent = (state.user.email || "U").slice(0, 1).toUpperCase();
  $("#current-user-id").textContent = state.user.id;
  $("#today-date").textContent = new Intl.DateTimeFormat("en-TZ", {
    weekday: "short", day: "numeric", month: "short", year: "numeric"
  }).format(new Date());
  renderOrganizations();
  await refreshWorkspace();
}

async function continueAfterAuthentication() {
  const status = await api("/api/auth/mfa/status");
  if (status.current_level === "aal2") {
    mfaScreen.hidden = true;
    await loadWorkspace();
    return;
  }

  authScreen.hidden = true;
  appScreen.hidden = true;
  mfaScreen.hidden = false;
  $("#mfa-code").value = "";

  if (status.verified_factor) {
    state.mfaFactorId = status.verified_factor.id;
    $("#mfa-title").textContent = "Verify your sign-in";
    $("#mfa-description").textContent = "Enter a current code from your authenticator app to continue.";
    $("#mfa-enrollment-details").hidden = true;
    $("#mfa-verify-button").textContent = "Verify and continue";
    $("#mfa-code").focus();
    return;
  }

  const enrollment = await api("/api/auth/mfa/enroll", { method: "POST" });
  state.mfaFactorId = enrollment.factor_id;
  $("#mfa-title").textContent = "Set up multi-factor security";
  $("#mfa-description").textContent = "Add this account to an authenticator app, then enter the code it generates.";
  $("#mfa-enrollment-details").hidden = false;
  $("#mfa-qr-code").src = enrollment.qr_code;
  $("#mfa-secret").textContent = enrollment.secret;
  $("#mfa-verify-button").textContent = "Verify and secure account";
  $("#mfa-code").focus();
}

function renderOrganizations() {
  const select = $("#organization-select");
  if (!state.memberships.length) {
    select.innerHTML = '<option value="">No company yet</option>';
    $("#setup-panel").hidden = false;
    $("#branch-setup-panel").hidden = true;
    $("#overview-view").hidden = true;
    return;
  }
  $("#setup-panel").hidden = true;
  select.innerHTML = state.memberships.map(({ organizations }) =>
    `<option value="${escapeHtml(organizations.id)}">${escapeHtml(organizations.name)}</option>`
  ).join("");
  select.value = state.organization.id;
  $(".currency-chip").innerHTML = `${escapeHtml(state.organization.currency_code || "TZS")} <span>•</span> Tanzania`;
}

async function refreshWorkspace() {
  if (!state.organization) return;
  const { branches } = await api(`/api/branches?organization_id=${encodeURIComponent(state.organization.id)}`);
  state.branches = branches;
  const branchSelect = $("#branch-select");
  if (!branches.length) {
    branchSelect.innerHTML = '<option value="">No branch yet</option>';
    state.branch = null;
    $("#branch-setup-panel").hidden = false;
    $("#overview-view").hidden = true;
    return;
  }
  $("#branch-setup-panel").hidden = true;
  const selectedId = state.branch?.id;
  state.branch = branches.find((branch) => branch.id === selectedId) || branches[0];
  branchSelect.innerHTML = branches.map((branch) =>
    `<option value="${escapeHtml(branch.id)}">${escapeHtml(branch.name)}</option>`
  ).join("");
  branchSelect.value = state.branch.id;
  renderBranchChoices();
  $("#overview-view").hidden = false;
  await Promise.all([loadAccounts(), loadJournals(), loadAudit(), loadMemberships()]);
  setView(state.view);
}

async function loadAccounts() {
  const result = await api(`/api/accounts?organization_id=${encodeURIComponent(state.organization.id)}`);
  state.accounts = result.accounts;
  $("#account-count").textContent = String(state.accounts.length);
  renderAccounts();
}

async function loadJournals() {
  const result = await api(`/api/journals?organization_id=${encodeURIComponent(state.organization.id)}&branch_id=${encodeURIComponent(state.branch.id)}`);
  state.journals = result.journals;
  $("#posted-count").textContent = String(state.journals.filter((entry) => entry.status === "posted").length);
  $("#draft-count").textContent = String(state.journals.filter((entry) => entry.status === "draft").length);
  renderJournals();
}

async function loadAudit() {
  const result = await api(`/api/audit?organization_id=${encodeURIComponent(state.organization.id)}`);
  state.auditEvents = result.events;
  renderAudit();
}

async function loadMemberships() {
  const result = await api(`/api/memberships?organization_id=${encodeURIComponent(state.organization.id)}`);
  state.teamMembers = result.memberships;
  renderMemberships();
  const canManage = ["owner", "admin"].includes(state.activeRole);
  $("#member-form").querySelectorAll("input, select, button").forEach((control) => { control.disabled = !canManage; });
  $("#member-form-message").textContent = canManage
    ? ""
    : "Only organization owners and admins can grant access.";
}

function renderBranchChoices() {
  $("#member-form [name=branch_id]").innerHTML = state.branches.map((branch) =>
    `<option value="${escapeHtml(branch.id)}">${escapeHtml(branch.name)}</option>`
  ).join("");
}

function statusBadge(status) {
  const label = status === "posted" ? "Posted" : "Draft";
  return `<span class="status-badge ${status === "posted" ? "status-posted" : "status-draft"}"><span></span>${label}</span>`;
}

function journalRows(entries) {
  if (!entries.length) return '<div class="empty-state"><span class="empty-icon">⇄</span><strong>No journal entries yet</strong><span>Record your first transaction to see it here.</span></div>';
  return `<table><thead><tr><th>REFERENCE</th><th>DESCRIPTION</th><th>DATE</th><th>AMOUNT</th><th>STATUS</th><th></th></tr></thead><tbody>${entries.map((entry) => {
    const total = (entry.journal_lines || []).reduce((sum, line) => sum + Number(line.debit || 0), 0);
    const canPost = ["owner", "admin", "approver"].includes(state.activeRole) && entry.status === "draft";
    const postButton = canPost ? `<button class="text-button post-journal" type="button" data-entry-id="${escapeHtml(entry.id)}">Post</button>` : "";
    return `<tr><td class="reference-cell">${escapeHtml(entry.reference)}</td><td>${escapeHtml(entry.description)}</td><td>${escapeHtml(entry.entry_date)}</td><td class="amount-cell">${money(total)}</td><td>${statusBadge(entry.status)}</td><td>${postButton}</td></tr>`;
  }).join("")}</tbody></table>`;
}

function renderJournals() {
  $("#recent-journals").innerHTML = journalRows(state.journals.slice(0, 5));
  $("#all-journals").innerHTML = journalRows(state.journals);
  document.querySelectorAll(".post-journal").forEach((button) => {
    button.addEventListener("click", async () => {
      button.disabled = true;
      try {
        await api(`/api/journals/${encodeURIComponent(button.dataset.entryId)}/post`, { method: "POST" });
        await Promise.all([loadJournals(), loadAudit()]);
        showMessage(globalMessage, "Journal posted.");
      } catch (error) {
        showMessage(globalMessage, error.message, true);
        button.disabled = false;
      }
    });
  });
}

function renderAccounts() {
  const container = $("#accounts-table");
  if (!state.accounts.length) {
    container.innerHTML = '<div class="empty-state"><span class="empty-icon">▤</span><strong>Your chart is ready to build</strong><span>Add accounts using the structure approved for your organization.</span></div>';
    return;
  }
  container.innerHTML = `<table><thead><tr><th>CODE</th><th>ACCOUNT NAME</th><th>TYPE</th><th>STATUS</th></tr></thead><tbody>${state.accounts.map((account) =>
    `<tr><td class="reference-cell">${escapeHtml(account.code)}</td><td>${escapeHtml(account.name)}</td><td><span class="type-chip">${escapeHtml(account.account_type)}</span></td><td><span class="status-badge status-posted"><span></span>Active</span></td></tr>`
  ).join("")}</tbody></table>`;
}

function renderAudit() {
  const container = $("#audit-table");
  if (!state.auditEvents.length) {
    container.innerHTML = '<div class="empty-state"><span class="empty-icon">◷</span><strong>No activity recorded yet</strong><span>Database-recorded changes will appear here.</span></div>';
    return;
  }
  container.innerHTML = `<table><thead><tr><th>ACTIVITY</th><th>RECORD</th><th>BRANCH</th><th>WHEN</th></tr></thead><tbody>${state.auditEvents.map((event) =>
    `<tr><td><span class="audit-operation">${escapeHtml(event.operation)}</span></td><td>${escapeHtml(event.entity)}</td><td>${event.branch_id ? "Branch activity" : "Organization"}</td><td>${escapeHtml(new Date(event.created_at).toLocaleString("en-TZ"))}</td></tr>`
  ).join("")}</tbody></table>`;
}

function renderMemberships() {
  const container = $("#members-table");
  if (!state.teamMembers.length) {
    container.innerHTML = '<div class="empty-state"><strong>No member details available</strong><span>Only organization owners and admins can view the full team.</span></div>';
    return;
  }
  container.innerHTML = `<table><thead><tr><th>USER ID</th><th>ROLE</th><th>BRANCH ACCESS</th><th>STATUS</th></tr></thead><tbody>${state.teamMembers.map((member) => {
    const branchNames = (member.branch_access || []).map((grant) => state.branches.find((branch) => branch.id === grant.branch_id)?.name).filter(Boolean);
    const access = ["owner", "admin"].includes(member.role) ? "All branches" : branchNames.join(", ") || "No branch assigned";
    return `<tr><td class="reference-cell">${escapeHtml(member.user_id)}</td><td><span class="type-chip">${escapeHtml(member.role)}</span></td><td>${escapeHtml(access)}</td><td>${member.active ? "Active" : "Inactive"}</td></tr>`;
  }).join("")}</tbody></table>`;
}

function setView(view) {
  state.view = view;
  document.querySelectorAll(".view-panel").forEach((panel) => { panel.hidden = panel.id !== `${view}-view`; });
  document.querySelectorAll(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  const titles = { overview: "Overview", journals: "Journals", accounts: "Chart of accounts", team: "Team access", audit: "Audit trail" };
  const title = titles[view] || "Overview";
  $("#view-breadcrumb").textContent = title;
  $("#page-title").textContent = view === "overview" ? "Good morning." : title;
}

function addJournalLine() {
  const line = document.createElement("div");
  line.className = "journal-line";
  const options = state.accounts.map((account) =>
    `<option value="${escapeHtml(account.id)}">${escapeHtml(account.code)} · ${escapeHtml(account.name)}</option>`
  ).join("");
  line.innerHTML = `<select class="line-account" required aria-label="Account"><option value="">Select account</option>${options}</select><input class="line-debit" type="number" min="0" step="0.01" value="0" inputmode="decimal" aria-label="Debit amount"><input class="line-credit" type="number" min="0" step="0.01" value="0" inputmode="decimal" aria-label="Credit amount"><button class="remove-line" type="button" aria-label="Remove line">×</button>`;
  line.querySelectorAll("input").forEach((input) => input.addEventListener("input", updateJournalTotals));
  line.querySelector(".remove-line").addEventListener("click", () => { line.remove(); updateJournalTotals(); });
  $("#journal-lines").append(line);
}

function updateJournalTotals() {
  const debits = [...document.querySelectorAll(".line-debit")].reduce((sum, input) => sum + Number(input.value || 0), 0);
  const credits = [...document.querySelectorAll(".line-credit")].reduce((sum, input) => sum + Number(input.value || 0), 0);
  $("#journal-debits").textContent = money(debits);
  $("#journal-credits").textContent = money(credits);
  $("#journal-difference").textContent = money(Math.abs(debits - credits));
  $("#journal-difference").classList.toggle("balance-error", Math.abs(debits - credits) > 0.009);
}

function showJournalForm() {
  if (!state.accounts.length) {
    showMessage(globalMessage, "Add at least two accounts before creating a journal.", true);
    setView("accounts");
    return;
  }
  setView("journals");
  $("#journal-form-panel").hidden = false;
  $("#journal-lines").replaceChildren();
  addJournalLine();
  addJournalLine();
  const dateParts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Dar_es_Salaam",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date()).map(({ type, value }) => [type, value]));
  $("#journal-form").elements.entry_date.value = `${dateParts.year}-${dateParts.month}-${dateParts.day}`;
  updateJournalTotals();
}

$("#auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (state.authMode === "signup" && $("#auth-password").value !== $("#auth-password-confirm").value) {
    showMessage(authMessage, "Those passwords do not match.", true);
    $("#auth-password-confirm").focus();
    return;
  }
  const submit = $("#auth-submit");
  submit.disabled = true;
  showMessage(authMessage, "Please wait…");
  try {
    const result = await api(`/api/auth/${state.authMode}`, {
      method: "POST",
      body: JSON.stringify({ email: $("#auth-email").value, password: $("#auth-password").value })
    });
    if (state.authMode === "signup") {
      if (result.authenticated) {
        await continueAfterAuthentication();
      } else {
        setAuthMode("login");
        showMessage(authMessage, result.message);
      }
    } else {
      await continueAfterAuthentication();
    }
  } catch (error) {
    showMessage(authMessage, error.message, true);
  } finally {
    submit.disabled = false;
  }
});

document.querySelectorAll(".auth-tab").forEach((tab) => tab.addEventListener("click", () => setAuthMode(tab.dataset.authMode)));
$("#mfa-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("#mfa-verify-button");
  submit.disabled = true;
  showMessage($("#mfa-message"), "Verifying code…");
  try {
    await api("/api/auth/mfa/verify", {
      method: "POST",
      body: JSON.stringify({ factor_id: state.mfaFactorId, code: $("#mfa-code").value.trim() })
    });
    await continueAfterAuthentication();
  } catch (error) {
    showMessage($("#mfa-message"), error.message, true);
    $("#mfa-code").select();
  } finally {
    submit.disabled = false;
  }
});
$("#mfa-signout-button").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
    window.location.reload();
  } catch (error) {
    showMessage($("#mfa-message"), error.message, true);
  }
});
$("#password-visibility").addEventListener("click", (event) => {
  const password = $("#auth-password");
  const showPassword = password.type === "password";
  password.type = showPassword ? "text" : "password";
  event.currentTarget.textContent = showPassword ? "Hide" : "Show";
  event.currentTarget.setAttribute("aria-label", `${showPassword ? "Hide" : "Show"} password`);
  event.currentTarget.setAttribute("aria-pressed", String(showPassword));
});
document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => setView(button.dataset.view)));

$("#organization-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form));
  try {
    await api("/api/organizations", { method: "POST", body: JSON.stringify(values) });
    await loadWorkspace();
    showMessage(globalMessage, "Company created. Add your first branch to continue.");
  } catch (error) {
    showMessage(globalMessage, error.message, true);
  }
});

$("#branch-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.currentTarget));
  try {
    await api("/api/branches", { method: "POST", body: JSON.stringify({ ...values, organization_id: state.organization.id }) });
    await refreshWorkspace();
    showMessage(globalMessage, "Branch added.");
  } catch (error) {
    showMessage(globalMessage, error.message, true);
  }
});

$("#organization-select").addEventListener("change", async (event) => {
  const membership = state.memberships.find((item) => item.organization_id === event.target.value);
  state.organization = membership?.organizations ?? null;
  state.activeRole = membership?.role ?? null;
  await refreshWorkspace();
});

$("#branch-select").addEventListener("change", async (event) => {
  state.branch = state.branches.find((item) => item.id === event.target.value) ?? null;
  if (state.branch) {
    await Promise.all([loadJournals(), loadAudit()]);
    setView(state.view);
  }
});

$("#new-journal-button").addEventListener("click", showJournalForm);
$("#new-journal-button-alt").addEventListener("click", showJournalForm);
$("#close-journal-form").addEventListener("click", () => { $("#journal-form-panel").hidden = true; });
$("#add-line-button").addEventListener("click", addJournalLine);
$("#new-account-button").addEventListener("click", () => { $("#account-form-panel").hidden = false; });
$("#close-account-form").addEventListener("click", () => { $("#account-form-panel").hidden = true; });

$("#account-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.currentTarget));
  try {
    await api("/api/accounts", { method: "POST", body: JSON.stringify({ ...values, organization_id: state.organization.id }) });
    event.currentTarget.reset();
    $("#account-form-panel").hidden = true;
    await loadAccounts();
    showMessage(globalMessage, "Account added.");
  } catch (error) {
    showMessage($("#account-form-message"), error.message, true);
  }
});

$("#member-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(event.currentTarget));
  try {
    await api("/api/memberships", {
      method: "POST",
      body: JSON.stringify({ ...values, organization_id: state.organization.id })
    });
    event.currentTarget.reset();
    await loadMemberships();
    showMessage(globalMessage, "Organization access granted.");
  } catch (error) {
    showMessage($("#member-form-message"), error.message, true);
  }
});

$("#journal-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const entries = [...document.querySelectorAll(".journal-line")].map((line) => ({
    account_id: line.querySelector(".line-account").value,
    debit: Number(line.querySelector(".line-debit").value || 0),
    credit: Number(line.querySelector(".line-credit").value || 0)
  }));
  const totalDebit = entries.reduce((sum, line) => sum + line.debit, 0);
  const totalCredit = entries.reduce((sum, line) => sum + line.credit, 0);
  if (entries.length < 2 || totalDebit <= 0 || Math.abs(totalDebit - totalCredit) > 0.009) {
    showMessage($("#journal-form-message"), "Add at least two lines with equal, non-zero debits and credits.", true);
    return;
  }
  const values = Object.fromEntries(new FormData(form));
  try {
    await api("/api/journals", {
      method: "POST",
      body: JSON.stringify({
        ...values,
        organization_id: state.organization.id,
        branch_id: state.branch.id,
        lines: entries
      })
    });
    form.reset();
    $("#journal-form-panel").hidden = true;
    await Promise.all([loadJournals(), loadAudit()]);
    showMessage(globalMessage, "Balanced journal draft saved.");
  } catch (error) {
    showMessage($("#journal-form-message"), error.message, true);
  }
});

$("#signout-button").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST" });
    window.location.reload();
  } catch (error) {
    showMessage(globalMessage, error.message, true);
  }
});

async function initialize() {
  try {
    await continueAfterAuthentication();
  } catch (error) {
    if (!error.message.includes("Sign in")) {
      showMessage(authMessage, error.message, true);
    }
  }
}

initialize();
