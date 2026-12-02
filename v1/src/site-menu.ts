export interface SiteMenuItem {
  label: string;
  href: string;
  comingSoon?: boolean;
}

export const SITE_MENU_ITEMS: SiteMenuItem[] = [
  { label: "Supply Chain", href: "/supply-chain/", comingSoon: true },
  { label: "Render", href: "/render/" },
  { label: "Video", href: "/video/" },
  { label: "Assembler", href: "/assembler/", comingSoon: true },
  { label: "Map", href: "/map/", comingSoon: true },
  { label: "Contracts", href: "/contracts/", comingSoon: true },
  { label: "Policy", href: "/policy/", comingSoon: true },
  { label: "Workforce", href: "/workforce/", comingSoon: true },
  { label: "Mesh", href: "/mesh/", comingSoon: true },
];

export function setupSiteMenu(): void {
  const root = document.querySelector<HTMLElement>("[data-site-menu]");
  if (!root) return;
  const trigger = root.querySelector<HTMLButtonElement>("[data-site-menu-toggle]");
  const panel = root.querySelector<HTMLElement>("[data-site-menu-panel]");
  if (!trigger || !panel) return;

  const list = panel.querySelector<HTMLOListElement>(".site-menu-list");
  if (list && !list.querySelector('a[href="/user/"]')) {
    const li = document.createElement("li");
    const link = document.createElement("a");
    link.href = "/user/";
    const label = document.createElement("span");
    label.textContent = "Account";
    link.appendChild(label);
    li.appendChild(link);
    list.appendChild(li);
  }

  // Hide the bottom-right Join Trade Group button when the visitor is already signed in.
  const joinCta = document.querySelector<HTMLElement>("[data-slide-join]");
  if (joinCta) {
    void fetch("/api/auth/me", { cache: "no-store", credentials: "same-origin" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { signed_in?: boolean } | null) => {
        if (data?.signed_in) {
          joinCta.hidden = true;
        }
      })
      .catch(() => {
        // Ignore when running offline or without API backend.
      });
  }

  // Reveal the owner-only Admin link exclusively for timcash@gmail.com without causing 401s on public pages.
  if (list && !list.querySelector('a[href="/admin/"]')) {
    void fetch("/api/site-content", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { canEdit?: boolean } | null) => {
        if (!data?.canEdit || list.querySelector('a[href="/admin/"]')) return;
        const li = document.createElement("li");
        const link = document.createElement("a");
        link.href = "/admin/";
        const label = document.createElement("span");
        label.textContent = "Admin";
        link.appendChild(label);
        li.appendChild(link);
        const accountLink = list.querySelector('a[href="/user/"]')?.closest("li");
        if (accountLink) {
          list.insertBefore(li, accountLink);
        } else {
          list.appendChild(li);
        }
      })
      .catch(() => {
        // Ignore when running offline or without API backend.
      });
  }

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
