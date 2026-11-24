import { defineConfig, type Plugin } from "vite";
import { fileURLToPath } from "node:url";
import { relative, resolve } from "node:path";
import { copyFileSync, cpSync, mkdirSync, readFileSync } from "node:fs";
import { renderHomepage } from "./src/components-markup.ts";
import { componentNodes } from "./src/component-details-data.ts";
import { renderDetailPage } from "./src/component-details-markup.ts";
import { renderUtahPage } from "./src/utah-markup.ts";

const root = fileURLToPath(new URL(".", import.meta.url));
const detailTemplate = "component-detail.html";

function componentPages(): Plugin {
  let base = "/";
  return {
    name: "component-pages",
    configResolved(config) { base = config.base; },
    transformIndexHtml: {
      order: "pre",
      handler: (html) => renderHomepage(html, base),
    },
    configureServer(server) {
      // Use the same template and renderer in development. Production uses static assets.
      server.middlewares.use(async (req, res, next) => {
        const prefix = `${base}components/`;
        if (!req.url?.startsWith(prefix) || (req.method !== "GET" && req.method !== "HEAD")) return next();
        const { pathname, search } = new URL(req.url, "http://localhost");
        if (!pathname.startsWith(prefix) || pathname === prefix || pathname === `${prefix}index.html`) return next();
        if (pathname.startsWith(`${prefix}models/`) && pathname.endsWith(".bin")) return next();
        const slug = pathname.slice(prefix.length).replace(/(?:\/index\.html|\/)$/, "");
        const known = componentNodes.has(slug);
        const canonical = `${prefix}${slug}/`;
        if (known && pathname !== canonical) {
          res.writeHead(307, { Location: `${canonical}${search}` }).end();
          return;
        }
        try {
          const template = readFileSync(resolve(root, detailTemplate), "utf8");
          const shell = await server.transformIndexHtml(`/${detailTemplate}`, template, req.url);
          res.writeHead(known ? 200 : 404, { "Content-Type": "text/html; charset=utf-8" });
          res.end(req.method === "HEAD" ? undefined : renderDetailPage(shell, slug, base));
        } catch (error) {
          next(error);
        }
      });
    },
    generateBundle: {
      order: "post", // Vite must resolve the template's JS and CSS before it is reused at deeper paths.
      handler(_options, bundle) {
        const shell = bundle[detailTemplate];
        if (shell?.type !== "asset" || typeof shell.source !== "string") throw new Error("Missing component detail template");
        for (const slug of componentNodes.keys()) {
          this.emitFile({ type: "asset", fileName: `components/${slug}/index.html`, source: renderDetailPage(shell.source, slug, base) });
        }
        // A root fallback keeps /components/404/ available to the same missing-slug handling as every other slug.
        this.emitFile({ type: "asset", fileName: "404.html", source: renderDetailPage(shell.source, "", base) });
        delete bundle[detailTemplate];
      },
    },
  };
}

// /utah/ is a native page: its tables, part list and video sections are rendered at build time.
function utahPage(): Plugin {
  let base = "/";
  return {
    name: "utah-page",
    configResolved(config) { base = config.base; },
    transformIndexHtml: {
      order: "pre",
      handler: (html) => (html.includes("<!-- utah:hero -->") ? renderUtahPage(html, base) : html),
    },
  };
}

const COMING_SOON_PAGES: Array<{ slug: string; title: string }> = [
  { slug: "supply-chain", title: "Supply Chain" },
  { slug: "assembler", title: "Assembler" },
  { slug: "map", title: "Map" },
  { slug: "contracts", title: "Contracts" },
  { slug: "policy", title: "Policy" },
  { slug: "workforce", title: "Workforce" },
  { slug: "mesh", title: "Mesh" },
];

function renderComingSoonHtml(title: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover" />
    <meta name="theme-color" content="#080a0d" />
    <title>${title} · Build Robots</title>
    <style>
      *{box-sizing:border-box}
      html,body{margin:0;padding:0;min-height:100dvh;background:#080a0d;color:#f3f5f8;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;display:grid;place-items:center}
      main{text-align:center;padding:24px}
      h1{margin:0 0 8px;font-size:clamp(28px,5vw,44px);font-weight:700;letter-spacing:-0.02em}
      p{margin:0 0 24px;color:rgba(243,245,248,.62);font-size:15px}
      a{display:inline-flex;align-items:center;height:40px;padding:0 16px;border:1px solid rgba(255,255,255,.22);border-radius:999px;color:#f3f5f8;text-decoration:none;font-size:14px;font-weight:500}
      a:hover{border-color:#fff;background:rgba(255,255,255,.08)}
    </style>
  </head>
  <body>
    <main>
      <h1>${title}</h1>
      <p id="status">Coming soon</p>
      <a href="/">← Build Robots</a>
    </main>
    <script>
      fetch("/api/auth/session",{cache:"no-store"}).then(function(r){
        if(r.status===401){document.getElementById("status").textContent="Sign in required";}
      }).catch(function(){});
    </script>
  </body>
</html>
`;
}

function extraPages(): Plugin {
  return {
    name: "extra-protected-pages",
    generateBundle() {
      for (const page of COMING_SOON_PAGES) {
        this.emitFile({
          type: "asset",
          fileName: `${page.slug}/index.html`,
          source: renderComingSoonHtml(page.title),
        });
      }
    },
  };
}

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "/",
  plugins: [
    componentPages(),
    utahPage(),
    extraPages(),
    {
      name: "locked-draco-runtime",
      buildStart() {
        const target = resolve(root, "public/models/draco");
        mkdirSync(target, { recursive: true });
        for (const name of [
          "draco_decoder.js",
          "draco_wasm_wrapper.js",
          "draco_decoder.wasm",
        ])
          copyFileSync(
            resolve(
              root,
              "node_modules/three/examples/jsm/libs/draco/gltf",
              name,
            ),
            resolve(target, name),
          );
      },
      writeBundle() {
        const publicRoot = resolve(root, "public");
        // Retain the previous tour's sources locally; publish only the new cell.
        const legacy = ["models/catalog", "models/rosie", "components/models"];
        cpSync(publicRoot, resolve(root, "dist"), {
          recursive: true,
          filter: (path) => {
            const name = relative(publicRoot, path).replaceAll("\\", "/");
            return !legacy.some((directory) => name === directory || name.startsWith(`${directory}/`));
          },
        });
      },
    },
  ],
  server: {
    strictPort: true,
    allowedHosts: ["legion.tail3786ed.ts.net"],
    proxy: {
      "/api": "http://127.0.0.1:5191",
      "/buildrobots/v1/api": {
        target: "http://127.0.0.1:5191",
        rewrite: (path) => path.replace("/buildrobots/v1", ""),
      },
    },
  },
  build: {
    copyPublicDir: false,
    rollupOptions: {
      input: {
        landing: resolve(root, "index.html"),
        tour: resolve(root, "tour/index.html"),
        plan: resolve(root, "plan/index.html"),
        signup: resolve(root, "signup/index.html"),
        components: resolve(root, "components/index.html"),
        componentDetail: resolve(root, detailTemplate),
        utah: resolve(root, "utah/index.html"),
        render: resolve(root, "render/index.html"),
        video: resolve(root, "video/index.html"),
        generate: resolve(root, "generate/index.html"),
        user: resolve(root, "user/index.html"),
        admin: resolve(root, "admin/index.html"),
      },
      output: { manualChunks: { three: ["three"] } },
    },
  },
});
