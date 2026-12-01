/**
 * The gate page, in Memento's look: EB Garamond title, warm brown ink on the
 * onboarding cream, brand orange button, 10px corners; dark mode follows the
 * device. No scripts: helmet's content policy blocks inline JavaScript, and a
 * plain form is all it needs.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderGatePage({
  next,
  error,
}: {
  next: string;
  error?: string;
}): string {
  const errorBlock = error
    ? `<p class="error" role="alert">${escapeHtml(error)}</p>`
    : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Memento · Team preview</title>
<link rel="icon" href="/favicon.ico">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=EB+Garamond:ital,wght@0,400;1,400&family=Inter:wght@400;500;600&display=swap">
<style>
:root {
  --page: #faf7f2;
  --card: #ffffff;
  --ink-strong: rgba(23, 11, 0, 0.9);
  --ink: rgba(23, 11, 0, 0.65);
  --ink-weak: rgba(23, 11, 0, 0.45);
  --stroke: rgba(23, 11, 0, 0.1);
  --fill: rgba(23, 11, 0, 0.02);
  --brand: #e98246;
  --error: #c73a3a;
  --shadow: 0 4px 16px rgba(23, 11, 0, 0.07);
}
@media (prefers-color-scheme: dark) {
  :root {
    --page: #12131a;
    --card: #1d1e26;
    --ink-strong: rgba(255, 255, 255, 0.92);
    --ink: rgba(255, 255, 255, 0.68);
    --ink-weak: rgba(255, 255, 255, 0.45);
    --stroke: rgba(255, 255, 255, 0.12);
    --fill: rgba(255, 255, 255, 0.04);
    --error: #ef6b6b;
    --shadow: none;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body {
  background: var(--page);
  color: var(--ink);
  font-family: ui-rounded, "SF Pro Rounded", Inter, system-ui, sans-serif;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
}
main {
  width: 100%;
  max-width: 400px;
  background: var(--card);
  border: 1px solid var(--stroke);
  border-radius: 24px;
  box-shadow: var(--shadow);
  padding: 32px 24px;
}
.eyebrow {
  margin: 0 0 12px;
  font-family: Inter, system-ui, sans-serif;
  font-size: 10px;
  line-height: 14px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--brand);
}
h1 {
  margin: 0 0 8px;
  font-family: "EB Garamond", Georgia, serif;
  font-weight: 400;
  font-size: 32px;
  line-height: 38px;
  color: var(--ink-strong);
}
h1 em { font-style: italic; color: var(--ink-weak); }
.lead { margin: 0 0 28px; font-size: 15px; line-height: 23px; }
label {
  display: block;
  margin-bottom: 8px;
  font-family: Inter, system-ui, sans-serif;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  color: var(--ink-strong);
}
input[type="password"] {
  width: 100%;
  height: 56px;
  padding: 0 16px;
  border: 1px solid var(--stroke);
  border-radius: 12px;
  background: var(--fill);
  color: var(--ink-strong);
  font: inherit;
  font-size: 16px;
  outline: none;
}
input[type="password"]:focus { border-color: var(--brand); }
.error { margin: 12px 0 0; font-size: 14px; line-height: 20px; color: var(--error); }
button {
  margin-top: 24px;
  width: 100%;
  height: 56px;
  border: 0;
  border-radius: 10px;
  background: var(--brand);
  color: #ffffff;
  font-family: Inter, system-ui, sans-serif;
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
  transition: transform 120ms ease, filter 120ms ease;
}
button:hover { filter: brightness(1.05); }
button:active { transform: scale(0.98); }
button:focus-visible { outline: 2px solid var(--brand); outline-offset: 3px; }
.aside { margin: 24px 0 0; font-size: 14px; line-height: 20px; text-align: center; color: var(--ink-weak); }
.aside a { color: var(--ink); }
</style>
</head>
<body>
<main>
  <p class="eyebrow">Team preview</p>
  <h1>This is Memento’s <em>test space</em></h1>
  <p class="lead">It’s where the Memento team tries new things before they reach you. Enter the team password to continue.</p>
  <form method="post" action="/api/staging-gate">
    <input type="hidden" name="next" value="${escapeHtml(next)}">
    <label for="password">Team password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
    ${errorBlock}
    <button type="submit">Continue</button>
  </form>
  <p class="aside">Looking for Memento? <a href="https://app.mymemento.io">Open the app</a></p>
</main>
</body>
</html>`;
}
