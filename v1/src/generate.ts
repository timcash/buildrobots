import "./generate.css";
import { setupSiteMenu } from "./site-menu.ts";

const root = document.getElementById("generate-app");
if (!root) throw new Error("Missing #generate-app");

root.innerHTML = `
  <main class="generate-shell">
    <section class="generate-card" aria-label="Build Robots Generate">
      <p class="generate-eyebrow">Build Robots / Generate · Separate from Blender /render/</p>
      <h1>Generate</h1>
      <p class="generate-copy">
        Generative image and video workflows (Higgsfield) live here on <code>/generate/</code>, completely
        separated from Blender scene editing and Vast.ai GPU rendering on <code>/render/</code>.
      </p>
      <div class="generate-grid">
        <article class="generate-tile">
          <strong>Higgsfield Studio</strong>
          <span>Paused for now while /render/ focuses exclusively on Claude &amp; Codex Blender edits rendered on Vast.ai.</span>
        </article>
        <article class="generate-tile">
          <strong>Blender + Vast.ai</strong>
          <span>Use Render Studio to queue .blend scene edits for isolated Claude/Codex workers and Vast.ai GPUs.</span>
        </article>
      </div>
      <div class="generate-actions">
        <a class="generate-btn primary" href="/render/">Open Render Studio</a>
        <a class="generate-btn" href="/user/">Account</a>
        <a class="generate-btn" href="/">← Build Robots</a>
      </div>
    </section>
  </main>
`;

setupSiteMenu();
