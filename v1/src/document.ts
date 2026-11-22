import "./style.css";
import { asset } from "./paths.ts";
document.querySelectorAll<HTMLAnchorElement>("[data-link]").forEach((link) => {
  link.href = asset(link.dataset.link!);
});
