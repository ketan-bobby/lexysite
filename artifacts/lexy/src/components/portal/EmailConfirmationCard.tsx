import { useEffect, useState } from "react";
import { apiBase, apiFetch } from "@/lib/api";
import { clearEmailConfirmation, pendingEmailConfirmation } from "@/lib/pending-email-confirmation";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

const path = `${apiBase}/portal/email-confirmation`;

/** Offers the one-time email check, and completes it from the emailed link. */
export function EmailConfirmationCard({ onConfirmed }: { onConfirmed: () => void }) {
  const [email, setEmail] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const token = pendingEmailConfirmation();
    void (async () => {
      try {
        if (token) {
          const res = await apiFetch(`${path}/confirm`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token }),
          });
          const body = await res.json();
          if (!active) return;
          clearEmailConfirmation();
          window.history.replaceState(null, "", window.location.pathname);
          setMessage(res.ok ? "Email confirmed. All your interviews are shown below." : body.error);
          if (res.ok) {
            onConfirmed();
            return;
          }
        }
        const res = await apiFetch(path);
        const body = await res.json();
        if (active && res.ok && !body.confirmed) setEmail(body.email);
      } catch {
        // The interview list still works without this optional check.
        if (!active || !token) return;
        clearEmailConfirmation();
        setMessage("Your email could not be confirmed. Click the link in the email again.");
      }
    })();
    return () => {
      active = false;
    };
  }, [onConfirmed]);

  async function send() {
    setBusy(true);
    try {
      const res = await apiFetch(path, { method: "POST" });
      const body = await res.json();
      setMessage(
        res.ok
          ? `We emailed a link to ${email}. Open it while signed in to this account.`
          : (body.error ?? "The email could not be sent."),
      );
    } catch {
      setMessage("The email could not be sent. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!email && !message) return null;
  return (
    <Card className="mb-6 border-primary/30">
      <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
        <p className="text-sm" role="status">
          {message ||
            "Missing an interview? Confirm your email once to see interviews from every company that has it."}
        </p>
        {email && (
          <Button variant="outline" disabled={busy} onClick={() => void send()}>
            {busy ? "Sending…" : "Email me the link"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
