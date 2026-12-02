import { asset } from "./paths.ts";

/**
 * The homepage join form. It sends a join request with what the visitor typed and chose, and
 * nothing else: no consent flag and no subscription. The worker stores it and emails the organizer.
 */
export function setupJoinForm() {
  const form = document.getElementById("join-form") as HTMLFormElement;
  const button = document.getElementById("join-submit") as HTMLButtonElement;
  const status = document.getElementById("join-status")!;
  const success = document.getElementById("join-success")!;
  const submitLabel = button.innerHTML;
  // The button ships disabled so the form cannot be sent natively without this handler.
  button.disabled = false;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled || !form.reportValidity()) return;
    const data = new FormData(form);
    button.disabled = true;
    button.textContent = "Sending…";
    status.textContent = "";
    form.setAttribute("aria-busy", "true");
    try {
      const response = await fetch(asset("api/signup"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          email: data.get("email"),
          // Line breaks are sent as \n, so the 200-character limit means the same here and in the worker.
          building: String(data.get("building") ?? "").replace(/\r\n?/g, "\n"),
          roles: data.getAll("roles"),
          website: data.get("website"),
        }),
      });
      const result = (await response.json()) as { ok?: boolean; error?: string; checkout_url?: string };
      if (!response.ok || !result.ok) throw new Error(result.error ?? "Your request could not be sent. Please try again.");
      if (result.checkout_url && /^https:\/\//i.test(result.checkout_url)) {
        button.textContent = "Opening Stripe Checkout…";
        window.location.assign(result.checkout_url);
        return;
      }
      form.hidden = true;
      success.hidden = false;
      success.focus();
      form.reset();
    } catch (error) {
      status.textContent =
        error instanceof Error && !["TypeError", "TimeoutError"].includes(error.name)
          ? error.message
          : "The connection was interrupted. Your details are still here. Please retry.";
    } finally {
      button.disabled = false;
      button.innerHTML = submitLabel;
      form.removeAttribute("aria-busy");
    }
  });
}
