import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

function extractCustomVariants(baseCssPath) {
  const css = readFileSync(baseCssPath, "utf8");
  const blocks = [];
  const pattern = /@custom-variant\s+[\s\S]*?\n\}/g;
  for (const match of css.matchAll(pattern)) {
    blocks.push(match[0]);
  }
  return blocks;
}

function buildThemeBlock(uiRoot) {
  const { lightColors } = require(path.join(uiRoot, "tokens/colors.cjs"));
  const { radius, shadows, fontFamily, animation } = require(path.join(uiRoot, "tokens/design-tokens.cjs"));

  const lines = [];
  for (const key of Object.keys(lightColors)) {
    lines.push(`  --color-${key}: var(--${key});`);
  }
  for (const [key, value] of Object.entries(radius)) {
    lines.push(`  --radius-${key}: ${value};`);
  }
  lines.push("  --radius: calc(var(--radius) - 2px);");
  for (const [key, value] of Object.entries(shadows)) {
    lines.push(`  --shadow-${key}: ${value};`);
  }
  for (const [key, stack] of Object.entries(fontFamily)) {
    lines.push(`  --font-${key}: ${stack.join(", ")};`);
  }
  lines.push("  --text-interface: var(--text-interface);");
  lines.push("  --text-interface--line-height: 1.6;");
  lines.push("  --text-page-title: var(--text-page-title);");
  lines.push("  --text-page-title--line-height: 1.25;");
  for (const [key, value] of Object.entries(animation)) {
    lines.push(`  --animate-${key}: ${value};`);
  }
  return `@theme inline {\n${lines.join("\n")}\n}`;
}

export function loadPluginCssContract(webRoot) {
  const { Scanner } = require("@tailwindcss/oxide");
  const sources = [
    path.join(webRoot, "src"),
    path.join(webRoot, "packages/ui/src"),
  ]
    .filter((dir) => existsSync(dir))
    .map((base) => ({ base, pattern: "**/*", negated: false }));

  const scanner = new Scanner({ sources });
  const hostCandidates = [...new Set(scanner.scan())].sort();

  const uiRoot = path.join(webRoot, "packages/ui");
  const customVariants = extractCustomVariants(path.join(uiRoot, "styles/base.css"));
  const themeBlock = buildThemeBlock(uiRoot);
  const themeInputCss = [
    "@layer theme, base, components, utilities;",
    '@import "tailwindcss/theme.css" layer(theme) theme(reference);',
    '@import "tailwindcss/utilities.css" layer(utilities) source(none);',
    themeBlock,
    "@custom-variant dark (&:where(.dark, .dark *));",
    ...customVariants,
  ].join("\n");

  const twRoot = path.dirname(require.resolve("tailwindcss/package.json", { paths: [webRoot] }));
  const tailwindThemeCss = readFileSync(path.join(twRoot, "theme.css"), "utf8");
  const tailwindUtilitiesCss = readFileSync(path.join(twRoot, "utilities.css"), "utf8");

  return { hostCandidates, themeInputCss, tailwindThemeCss, tailwindUtilitiesCss };
}
