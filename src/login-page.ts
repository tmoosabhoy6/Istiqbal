function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function signInPage(error = ''): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Sign in · Faiz Arrivals</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Readex+Pro:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
  :root { --maroon:#7e2a33; --maroon-deep:#621f27; --ink:#2b1d1f; --muted:#7d6b6d; --ground:#efe7e8; --line:#eadfe0; --blush:#fbf5f5; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100dvh; display:grid; place-items:center; padding:24px;
    background:var(--ground); color:var(--ink); font-family:'Readex Pro', system-ui, sans-serif; }
  ::selection { background:#e9c9cd; color:var(--ink); }
  .card { width:100%; max-width:380px; background:#fff; border-radius:20px; overflow:hidden;
    box-shadow:0 1px 2px rgba(98,31,39,.06), 0 12px 32px -12px rgba(98,31,39,.22); }
  header { background:var(--maroon); color:#fff; padding:22px 24px 20px; }
  h1 { margin:0; font-size:1.375rem; font-weight:600; letter-spacing:-.01em; }
  header p { margin:4px 0 0; font-size:.875rem; color:#f1d9dc; }
  form { padding:22px 24px 24px; display:grid; gap:12px; }
  label { font-size:.875rem; font-weight:500; }
  input { font:inherit; font-size:1rem; padding:12px 14px; border:1px solid #d9c8ca; border-radius:12px; color:var(--ink); background:#fff; }
  input:focus-visible { outline:2px solid var(--maroon); outline-offset:1px; border-color:var(--maroon); }
  button { font:inherit; font-weight:600; font-size:1rem; padding:12px 16px; border:0; border-radius:12px;
    background:var(--maroon); color:#fff; cursor:pointer; transition:background-color .15s ease-out; }
  button:hover { background:var(--maroon-deep); }
  button:focus-visible { outline:2px solid var(--maroon); outline-offset:3px; }
  .error { margin:0; padding:10px 12px; border-radius:10px; background:#fdecee; color:#8a1f2b; font-size:.875rem; }
</style>
</head>
<body>
  <main class="card">
    <header>
      <h1>Faiz Arrivals</h1>
      <p>Who reaches Faiz Karbala, and when</p>
    </header>
    <form method="post" action="/login">
      ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
      <label for="password">Team password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
      <button type="submit">Sign in</button>
    </form>
  </main>
</body>
</html>`;
}
