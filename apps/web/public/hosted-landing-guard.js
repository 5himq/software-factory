// Pre-paint guard for the static landing shell in index.html. The hosted CSP is
// `script-src 'self'` (packages/server/src/app.ts), so the guard ships as a classic same-origin
// script rather than an inline one, and it cannot read the session cookie (HttpOnly). It must
// stay in lockstep with landingVisible() in apps/web/src/hosted/landing.ts: the shell belongs to
// the home route only, so any other path — run deep links, /runner/approve — drops it, along with
// its sign-in link that would lose the deep link's handoff URL. React then renders the right
// screen once the session probe answers.
(() => {
  const onHome = location.pathname === "/";
  const signingIn = new URLSearchParams(location.search).has("signin");
  if (!onHome || signingIn) document.getElementById("landing")?.remove();
})();
