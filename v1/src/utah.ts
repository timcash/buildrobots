import "./document.ts";
import "./home.css";
import "./utah.css";
import { setupSlideMedia } from "./slide-media.ts";

setupSlideMedia(document.querySelector(".landing-main")!, { unloadFar: true });

// A link to a closed part list (#parts-servomotor) opens it on arrival.
const openTarget = () => {
  const target = location.hash.length > 1 ? document.getElementById(decodeURIComponent(location.hash.slice(1))) : null;
  if (target instanceof HTMLDetailsElement && !target.open) {
    target.open = true;
    target.scrollIntoView({ block: "start" });
  }
};
window.addEventListener("hashchange", openTarget);
openTarget();
