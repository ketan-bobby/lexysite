// The emailed confirmation code must survive the sign-in redirect, so it is taken
// from the URL at startup and kept until the interviews page has used it. The
// server still requires the matching account and enforces the one-hour expiry.
const KEY = "lexy.pendingEmailConfirmation";
const TTL_MS = 60 * 60_000;

export function captureEmailConfirmation() {
  if (!window.location.pathname.endsWith("/portal/interviews")) return;
  const token = new URLSearchParams(window.location.hash.slice(1)).get("confirm");
  if (!token) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ token, at: Date.now() }));
  } catch {
    return; // Storage blocked: leave the code in the URL.
  }
  window.history.replaceState(null, "", window.location.pathname);
}

export function pendingEmailConfirmation(): string | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (saved && Date.now() - saved.at < TTL_MS) return saved.token;
    localStorage.removeItem(KEY);
  } catch {
    // Unreadable storage means there is nothing to resume.
  }
  return new URLSearchParams(window.location.hash.slice(1)).get("confirm");
}

export function clearEmailConfirmation() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing was stored.
  }
}
