// =====================================================================
// Bloom — shared login gate (loaded by every page, after config.js)
// ---------------------------------------------------------------------
// 1. Creates the Supabase connection as `window.db`.
// 2. Keeps everything marked  data-protected hidden  until someone signs
//    in AND is an active member of the Bloom team list (core.team_member).
// 3. Shows a sign-in form, the signed-in user + role, and a Sign out link.
// Page code waits for the login with:  BloomAuth.onReady(profile => { ... })
// Accounts are created only by the admin (public sign-up is switched off).
// =====================================================================
(function () {
  "use strict";

  const ROLE_NAME = { admin: "Admin", uploader: "Uploader", viewer: "Viewer" };
  let profile = null;
  let readyFired = false;
  const readyCallbacks = [];

  // Public helpers for page code (defined first so pages can always call them)
  window.BloomAuth = {
    onReady(cb) { if (readyFired) cb(profile); else readyCallbacks.push(cb); },
    get profile() { return profile; },
    hasRole(...roles) { return !!profile && roles.includes(profile.role); },
    signOut: () => signOut(),
  };

  // ---------- look & feel (matches the dashboard colours) ----------
  document.head.insertAdjacentHTML("beforeend", `<style>
    [data-protected][hidden], #bloom-login[hidden], #bloom-login [hidden], #bloom-userbar[hidden]
      { display: none !important; }
    #bloom-login { min-height: 80vh; display: flex; align-items: center; justify-content: center; padding: 16px; }
    #bloom-login .bl-card { width: 100%; max-width: 380px; background: var(--card, #1e293b);
      border: 1px solid var(--line, #334155); border-radius: 16px; padding: 28px 26px; }
    #bloom-login h1 { margin: 0 0 4px; font-size: 1.6rem; text-align: center; }
    #bloom-login .bl-sub { margin: 0 0 20px; text-align: center; color: var(--muted, #94a3b8); }
    #bloom-login label { display: block; font-size: 0.85rem; color: var(--muted, #94a3b8); margin-top: 12px; }
    #bloom-login input { width: 100%; margin-top: 6px; padding: 11px 12px; border-radius: 10px; font-size: 0.95rem;
      background: #0b1222; color: var(--text, #e2e8f0); border: 1px solid var(--line, #334155); }
    #bloom-login button.bl-main { width: 100%; margin-top: 20px; }
    #bloom-login .bl-msg { min-height: 1.3em; margin: 14px 0 0; font-size: 0.9rem; text-align: center; }
    #bloom-login .bl-msg.err { color: #fca5a5; }
    #bloom-login .bl-note { margin: 16px 0 0; font-size: 0.8rem; color: var(--muted, #94a3b8); text-align: center; }
    .bl-link { background: none !important; border: none; color: var(--accent, #38bdf8) !important;
      padding: 0 !important; font-weight: 600; cursor: pointer; font-size: 0.85rem; text-decoration: underline; }
    #bloom-userbar { max-width: 1100px; margin: 0 auto 8px; display: flex; justify-content: flex-end;
      gap: 12px; align-items: center; font-size: 0.85rem; color: var(--muted, #94a3b8); }
    #bloom-userbar b { color: var(--text, #e2e8f0); }
    #bloom-userbar .bl-role { border: 1px solid var(--line, #334155); border-radius: 999px; padding: 2px 10px; }
  </style>`);

  // ---------- the sign-in form and the "signed in as" bar ----------
  const gate = document.createElement("div");
  gate.id = "bloom-login";
  gate.hidden = true;
  gate.innerHTML = `
    <div class="bl-card">
      <h1>🌿 Bloom</h1>
      <p class="bl-sub">Procurement &amp; Inventory — team sign-in</p>
      <form id="bl-form" autocomplete="on">
        <label>Email
          <input id="bl-email" type="email" autocomplete="username" required />
        </label>
        <label>Password
          <input id="bl-pass" type="password" autocomplete="current-password" required />
        </label>
        <button id="bl-btn" class="bl-main" type="submit">Sign in</button>
      </form>
      <p id="bl-msg" class="bl-msg"></p>
      <p style="text-align:center;margin:8px 0 0"><button id="bl-out" type="button" class="bl-link" hidden>Sign out and use another account</button></p>
      <p class="bl-note">Accounts are created by the Bloom admin.<br />Forgot your password? Ask the admin to reset it.</p>
    </div>`;

  const bar = document.createElement("div");
  bar.id = "bloom-userbar";
  bar.hidden = true;
  bar.innerHTML = `<span>Signed in as <b id="bl-who"></b></span><span class="bl-role" id="bl-role"></span>
                   <button id="bl-signout" type="button" class="bl-link">Sign out</button>`;

  document.body.prepend(bar);
  document.body.prepend(gate);

  const $ = (id) => document.getElementById(id);
  function setMsg(text, isError) { $("bl-msg").textContent = text; $("bl-msg").className = "bl-msg" + (isError ? " err" : ""); }
  function showApp(show) {
    document.querySelectorAll("[data-protected]").forEach((el) => { el.hidden = !show; });
    gate.hidden = show;
    bar.hidden = !show;
  }

  // ---------- connect ----------
  const cfg = window.BLOOM_CONFIG || {};
  if (!window.supabase || !cfg.SUPABASE_URL || !cfg.SUPABASE_PUBLISHABLE_KEY) {
    showApp(false);
    $("bl-form").hidden = true;
    setMsg("⚠️ Setup problem: config.js or the Supabase library did not load. Check your internet connection and that config.js is in the web folder.", true);
    return;
  }
  const db = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_PUBLISHABLE_KEY);
  window.db = db;

  // ---------- what to show for the current session ----------
  async function enter(session) {
    if (!session) {
      profile = null;
      $("bl-out").hidden = true;
      $("bl-form").hidden = false;
      showApp(false);
      return;
    }
    if (profile && profile.user_id === session.user.id) return;   // same person, already let in
    $("bl-form").hidden = true;
    showApp(false);
    setMsg("Checking your access…");
    const { data, error } = await db.rpc("my_profile");
    if (error) {
      setMsg("⚠️ Could not check your access: " + error.message, true);
      $("bl-out").hidden = false;
      return;
    }
    if (!data || !data.role) {
      setMsg(`⚠️ ${(data && data.email) || "This account"} is not on the Bloom team list. Ask the admin to add you.`, true);
      $("bl-out").hidden = false;
      return;
    }
    profile = Object.assign({ user_id: session.user.id }, data);
    $("bl-who").textContent = data.full_name ? `${data.full_name} (${data.email})` : data.email;
    $("bl-role").textContent = ROLE_NAME[data.role] || data.role;
    setMsg("");
    showApp(true);
    if (!readyFired) {
      readyFired = true;
      readyCallbacks.forEach((cb) => cb(profile));
    }
  }

  function friendly(error) {
    const m = (error && error.message) || String(error);
    if (/invalid login credentials/i.test(m)) return "Wrong email or password.";
    if (/email not confirmed/i.test(m)) return "This account is not confirmed yet — the admin must confirm it in Supabase.";
    if (/rate limit|too many/i.test(m)) return "Too many attempts. Please wait a minute and try again.";
    return m;
  }

  async function signOut() {
    await db.auth.signOut();
    readyFired = false;            // a fresh sign-in starts the page again
    location.reload();
  }

  // ---------- events ----------
  $("bl-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("bl-btn").disabled = true;
    setMsg("Signing in…");
    const { error } = await db.auth.signInWithPassword({
      email: $("bl-email").value.trim(),
      password: $("bl-pass").value,
    });
    $("bl-btn").disabled = false;
    $("bl-pass").value = "";
    if (error) setMsg("⚠️ " + friendly(error), true);
    // on success, the auth listener below takes over
  });
  $("bl-signout").addEventListener("click", signOut);
  $("bl-out").addEventListener("click", signOut);

  // Supabase tells us about the existing session on page load (INITIAL_SESSION)
  // and about every sign-in / sign-out. setTimeout avoids calling Supabase
  // from inside its own callback (a known supabase-js pitfall).
  db.auth.onAuthStateChange((event, session) => {
    if (event === "INITIAL_SESSION" || event === "SIGNED_IN" || event === "SIGNED_OUT") {
      setTimeout(() => enter(session), 0);
    }
  });
})();
