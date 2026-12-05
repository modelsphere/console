// Loaded via @config in src/index.css.
import { createRequire } from "node:module";
import plugin from "tailwindcss/plugin";
import type { Config } from "tailwindcss";
import preset from "@modelsphere/ui/tailwind-preset";
import animate from "tailwindcss-animate";
import typography from "@tailwindcss/typography";

const require = createRequire(import.meta.url);
const { PALETTES } = require("./packages/ui/tokens/palettes.cjs");


export default {
  presets: [preset as Config],
  content: [
    "./index.html",
    "./src/**/*.{ts,tsx}",
    // Scan the UI package so Tailwind generates utilities used by shared components.
    "./packages/ui/src/**/*.{ts,tsx}",
  ],
  plugins: [
    animate, typography,
    plugin(({ addBase }) => {
      for (const [key, palette] of Object.entries(PALETTES) as [string, { light: Record<string,string>; dark: Record<string,string> } | null][]) {
        if (!palette) continue;
        addBase({
          [`:root[data-palette="${key}"]:not(.dark)`]: palette.light,
          [`:root.dark[data-palette="${key}"]`]: palette.dark,
        });
      }
    }),
  ],
} satisfies Config;
