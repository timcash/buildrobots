export interface SiteMenuItem {
  label: string;
  href: string;
  comingSoon?: boolean;
}

export const SITE_MENU_ITEMS: SiteMenuItem[] = [
  { label: "Supply Chain", href: "/supply-chain/", comingSoon: true },
  { label: "Render", href: "/render/" },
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

  const setOpen = (open: boolean) => {
    trigger.setAttribute("aria-expanded", String(open));
    panel.hidden = !open;
  };

  trigger.addEventListener("click", (event) => {
    event.stopPropagation();
    setOpen(panel.hidden);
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
