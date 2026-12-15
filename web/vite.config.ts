import { defineConfig, type Plugin, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { HttpProxyAgent } from "http-proxy-agent";
import { loadPluginCssContract } from "./scripts/plugin-css-contract.mjs";

const PLUGIN_CSS_VIRTUAL_ID = "virtual:modelsphere-plugin-css-contract";
const PLUGIN_CSS_RESOLVED_ID = "\0" + PLUGIN_CSS_VIRTUAL_ID;

function pluginCssContract(): Plugin {
  return {
    name: "modelsphere-plugin-css-contract",
    resolveId(id) {
      if (id === PLUGIN_CSS_VIRTUAL_ID) return PLUGIN_CSS_RESOLVED_ID;
    },
    load(id) {
      if (id !== PLUGIN_CSS_RESOLVED_ID) return;
      const contract = loadPluginCssContract(import.meta.dirname);
      return [
        `export const hostCandidates = ${JSON.stringify(contract.hostCandidates)};`,
        `export const themeInputCss = ${JSON.stringify(contract.themeInputCss)};`,
        `export const tailwindThemeCss = ${JSON.stringify(contract.tailwindThemeCss)};`,
        `export const tailwindUtilitiesCss = ${JSON.stringify(contract.tailwindUtilitiesCss)};`,
      ].join("\n");
    },
  };
}

// emptyOutDir wipes dist on every build, and that takes the .gitkeep with it --
// the one file //go:embed all:dist needs in a fresh checkout. Losing it is
// silent: the build still works, but `git add -A` then stages the deletion and
// the next clone cannot `go build`. So put it back when the bundle closes.
function keepDistEmbeddable(): Plugin {
  return {
    name: "keep-dist-embeddable",
    apply: "build",
    closeBundle() {
      const dir = path.resolve(import.meta.dirname, "dist");
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, ".gitkeep"), "");
    },
  };
}

const src = path.resolve(import.meta.dirname, "src");
const egressProxy = process.env.http_proxy ?? process.env.HTTP_PROXY;
const consoleTarget = process.env.CONSOLE ?? "http://localhost:8080";

// Through the egress proxy, except to this machine, which the proxy cannot reach.
function via(target: string): ProxyOptions {
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(target);
  return { target, changeOrigin: true, agent: egressProxy && !local ? new HttpProxyAgent(egressProxy) : undefined };
}

export default defineConfig(() => ({
  plugins: [react(), tailwindcss(), pluginCssContract(), keepDistEmbeddable()],
  resolve: {
    alias: [{ find: "@", replacement: src }],
  },
  server: {
    proxy: {
      "/api": via(consoleTarget),
      "/v1": via(consoleTarget),
      "/oauth": via(consoleTarget),
      "/plugins": { ...via(consoleTarget), ws: true },
      "/oapis": { ...via(consoleTarget), ws: true },
      "/clusters": { ...via(consoleTarget), ws: true },
    },
  },
  build: {
    outDir: path.resolve(import.meta.dirname, "dist"),
    emptyOutDir: true,
  },
}));
