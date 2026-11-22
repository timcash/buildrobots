import "./style.css";
import "./home.css";
import "./component-details.css";
import { setupSlideMedia } from "./slide-media.ts";

const main = document.querySelector(".landing-main")!;
if (main.querySelector("[data-slide-media]")) setupSlideMedia(main, { unloadFar: true });
