import "./document.ts";
import { asset } from "./paths.ts";

// /components/ and /signup/ moved into the homepage. Keep a deep link's own hash
// (/components/#reducer opens /#reducer); otherwise open the page's section (data-forward).
const section = document.documentElement.dataset.forward!;
location.replace(`${asset("")}#${location.hash.slice(1) || section}`);
