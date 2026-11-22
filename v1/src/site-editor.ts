interface SiteContentResponse {
  content?: Record<string, string>;
  canEdit?: boolean;
}

function labelForKey(key: string): string {
  const parts = key.split(".");
  if (parts.length === 2) {
    return parts[1].replace(/[-_]/g, " ");
  }
  if (parts.length === 3) {
    const item = parts[1].replace(/^item(\d+)$/, "Item $1");
    return `${item} ${parts[2]}`;
  }
  return key;
}

function applyContent(content: Record<string, string>): void {
  for (const [key, value] of Object.entries(content)) {
    const nodes = document.querySelectorAll<HTMLElement>(`[data-content-key="${CSS.escape(key)}"]`);
    nodes.forEach((node) => {
      node.textContent = value;
    });
  }
}

function ensureDialog(): HTMLDialogElement {
  let dialog = document.getElementById("site-editor-dialog") as HTMLDialogElement | null;
  if (dialog) return dialog;
  dialog = document.createElement("dialog");
  dialog.id = "site-editor-dialog";
  dialog.className = "site-editor-dialog";
  dialog.setAttribute("aria-label", "Edit section text");
  document.body.append(dialog);
  return dialog;
}

function openSectionEditor(section: HTMLElement, defaults: Map<string, string>): void {
  const fields = [...section.querySelectorAll<HTMLElement>("[data-content-key]")];
  if (fields.length === 0) return;

  const dialog = ensureDialog();
  const titleText = section.querySelector<HTMLElement>(".corner-title")?.textContent?.trim() || section.id || "Section";

  dialog.innerHTML = "";
  const form = document.createElement("form");
  form.className = "site-editor-form";

  const header = document.createElement("div");
  header.className = "site-editor-header";
  const heading = document.createElement("h3");
  heading.textContent = `Edit: ${titleText}`;
  header.append(heading);
  form.append(header);

  const inputs: Array<{ key: string; control: HTMLInputElement | HTMLTextAreaElement }> = [];
  for (const el of fields) {
    const key = el.dataset.contentKey!;
    const current = el.textContent?.trim() || "";
    const wrap = document.createElement("div");
    wrap.className = "site-editor-field";

    const id = `edit-field-${key.replace(/[^a-z0-9_-]/gi, "-")}`;
    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = labelForKey(key);

    const multiline = current.length > 70 || el.tagName === "P";
    const control = multiline ? document.createElement("textarea") : document.createElement("input");
    control.id = id;
    control.name = key;
    if (control instanceof HTMLInputElement) control.type = "text";
    control.value = current;

    wrap.append(label, control);
    form.append(wrap);
    inputs.push({ key, control });
  }

  const status = document.createElement("p");
  status.className = "site-editor-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  form.append(status);

  const actions = document.createElement("div");
  actions.className = "site-editor-actions";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.textContent = "Cancel";
  cancelBtn.addEventListener("click", () => dialog.close());

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.textContent = "Reset";

  const saveBtn = document.createElement("button");
  saveBtn.type = "submit";
  saveBtn.textContent = "Save";

  actions.append(cancelBtn, resetBtn, saveBtn);
  form.append(actions);
  dialog.append(form);

  resetBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    resetBtn.disabled = true;
    status.className = "site-editor-status";
    status.textContent = "Resetting…";
    try {
      const keys = inputs.map((item) => item.key);
      const res = await fetch("/api/site-content", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reset_keys: keys }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error || `HTTP ${res.status}`);
      }
      for (const { key } of inputs) {
        const original = defaults.get(key);
        if (original !== undefined) {
          document.querySelectorAll<HTMLElement>(`[data-content-key="${CSS.escape(key)}"]`).forEach((node) => {
            node.textContent = original;
          });
        }
      }
      dialog.close();
    } catch (err) {
      status.className = "site-editor-status error";
      status.textContent = err instanceof Error ? err.message : String(err);
      saveBtn.disabled = false;
      resetBtn.disabled = false;
    }
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    saveBtn.disabled = true;
    resetBtn.disabled = true;
    status.className = "site-editor-status";
    status.textContent = "Saving…";
    try {
      const updates: Record<string, string> = {};
      for (const { key, control } of inputs) {
        updates[key] = control.value;
      }
      const res = await fetch("/api/site-content", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ updates }),
      });
      const payload = (await res.json().catch(() => ({}))) as { content?: Record<string, string>; error?: string };
      if (!res.ok) {
        throw new Error(payload.error || `HTTP ${res.status}`);
      }
      if (payload.content) {
        applyContent(payload.content);
      } else {
        applyContent(updates);
      }
      dialog.close();
    } catch (err) {
      status.className = "site-editor-status error";
      status.textContent = err instanceof Error ? err.message : String(err);
      saveBtn.disabled = false;
      resetBtn.disabled = false;
    }
  });

  dialog.showModal();
  inputs[0]?.control.focus();
}

function mountEditButtons(defaults: Map<string, string>): void {
  const sections = document.querySelectorAll<HTMLElement>(".landing-main > section");
  sections.forEach((section) => {
    if (section.querySelector(".section-edit-btn")) return;
    if (!section.querySelector("[data-content-key]")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "section-edit-btn";
    btn.textContent = "Edit";
    const sectionTitle = section.querySelector<HTMLElement>(".corner-title")?.textContent?.trim() || section.id;
    btn.setAttribute("aria-label", `Edit ${sectionTitle}`);
    btn.addEventListener("click", () => openSectionEditor(section, defaults));
    section.append(btn);
  });
}

export function setupSiteEditor(): void {
  const defaults = new Map<string, string>();
  document.querySelectorAll<HTMLElement>("[data-content-key]").forEach((el) => {
    const key = el.dataset.contentKey;
    if (key) defaults.set(key, el.textContent?.trim() || "");
  });

  void (async () => {
    try {
      const res = await fetch("/api/site-content", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as SiteContentResponse;
      if (data.content && Object.keys(data.content).length > 0) {
        applyContent(data.content);
      }
      if (data.canEdit === true) {
        mountEditButtons(defaults);
      }
    } catch {
      // Public homepage keeps built-in copy when offline.
    }
  })();
}
