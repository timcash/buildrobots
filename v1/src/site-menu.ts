export interface SiteMenuItem {
  label: string;
  href: string;
}

export const SITE_MENU_ITEMS: SiteMenuItem[] = [
  { label: "01 · Mission", href: "#top" },
  { label: "02 · $1T Investment", href: "#investment" },
  { label: "03 · Economic Zones", href: "#zones" },
  { label: "04 · 100 Companies", href: "#companies" },
  { label: "05 · Workforce", href: "#workforce" },
  { label: "06 · Policy", href: "#policy" },
  { label: "07 · Membership", href: "#membership" },
  { label: "08 · Join", href: "#join" },
];

const SUPERUSER_EMAIL = "timcash@gmail.com";

export function setupSiteMenu(onSlideSelect?: (slideId: string) => void): void {
  const root = document.querySelector<HTMLElement>("[data-site-menu]");
  if (!root) return;
  const trigger = root.querySelector<HTMLButtonElement>("[data-site-menu-toggle]");
  const panel = root.querySelector<HTMLElement>("[data-site-menu-panel]");
  if (!trigger || !panel) return;

  const list = panel.querySelector<HTMLOListElement>(".site-menu-list");

  const appendAdminLink = () => {
    if (!list || list.querySelector('a[href="/buildrobots/admin"]')) return;
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = "/buildrobots/admin";
    const label = document.createElement("span");
    label.textContent = "Admin";
    const tag = document.createElement("span");
    tag.className = "site-menu-tag";
    tag.textContent = "superuser";
    link.append(label, tag);
    li.appendChild(link);
    list.appendChild(li);
  };

  // Hide the bottom-left Join button when signed in, and reveal Admin exclusively for timcash@gmail.com.
  const joinCta = document.querySelector<HTMLElement>("[data-slide-join]");
  void fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" })
    .then((res) => (res.ok ? res.json() : null))
    .then((data: { signed_in?: boolean; email?: string; is_superuser?: boolean } | null) => {
      if (data?.signed_in && joinCta) {
        joinCta.hidden = true;
      }
      if (data?.signed_in && (data.is_superuser || data.email?.toLowerCase() === SUPERUSER_EMAIL)) {
        appendAdminLink();
      }
    })
    .catch(() => {
      // Ignore when running offline or without API backend.
    });

  // Fallback check via /api/site-content canEdit flag for superuser sessions.
  void fetch("/api/site-content", { cache: "no-store" })
    .then((res) => (res.ok ? res.json() : null))
    .then((data: { canEdit?: boolean } | null) => {
      if (data?.canEdit) appendAdminLink();
    })
    .catch(() => {});

  const setOpen = (open: boolean) => {
    trigger.setAttribute("aria-expanded", String(open));
    panel.hidden = !open;
    if (open) {
      const indexPanel = document.querySelector<HTMLElement>("[data-slide-index-panel]");
      const indexToggle = document.querySelector<HTMLButtonElement>("[data-slide-index-toggle]");
      if (indexPanel && !indexPanel.hidden) {
        indexPanel.hidden = true;
        indexToggle?.setAttribute("aria-expanded", "false");
        indexToggle?.setAttribute("aria-label", "Open slide index");
      }
    }
  };

  // Slide links in the menu jump directly to the chosen slide and close the menu.
  if (list) {
    list.addEventListener("click", (event) => {
      const link = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>("a[data-menu-slide]");
      if (!link) return;
      const slideId = link.dataset.menuSlide;
      if (slideId && onSlideSelect) {
        event.preventDefault();
        onSlideSelect(slideId);
      }
      setOpen(false);
    });
  }

  trigger.addEventListener("click", (event) => {
    event.stopPropagation();
    setOpen(Boolean(panel.hidden));
  });

  document.addEventListener("click", (event) => {
    if (!panel.hidden && !root.contains(event.target as Node)) {
      setOpen(false);
    }
  });

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) {
      setOpen(false);
      trigger.focus();
    }
  });
}
