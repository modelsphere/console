import { compile } from "tailwindcss";
import {
  hostCandidates,
  tailwindThemeCss,
  tailwindUtilitiesCss,
  themeInputCss,
} from "virtual:modelsphere-plugin-css-contract";

export const PLUGIN_CSS_STYLE_ID = "modelsphere-plugin-css";

let compilerPromise: Promise<Awaited<ReturnType<typeof compile>>> | null = null;

function getCompiler() {
  if (!compilerPromise) {
    compilerPromise = compile(themeInputCss, {
      async loadStylesheet(id, base) {
        if (id === "tailwindcss/theme.css") return { path: id, base, content: tailwindThemeCss };
        if (id === "tailwindcss/utilities.css") return { path: id, base, content: tailwindUtilitiesCss };
        throw new Error(`Unsupported stylesheet import in plugin CSS contract: ${id}`);
      },
    }).catch((err) => {
      compilerPromise = null;
      throw err;
    });
  }
  return compilerPromise;
}

// Compile host + all plugin Tailwind candidates into a single ordered stylesheet
// so utility precedence (base < variants < breakpoints) stays consistent.
export async function compileMergedPluginCss(pluginCandidateLists: readonly (readonly string[])[]): Promise<string> {
  const merged = new Set<string>(hostCandidates);
  for (const list of pluginCandidateLists) {
    for (const candidate of list) {
      if (typeof candidate === "string" && candidate.trim()) merged.add(candidate);
    }
  }
  const compiler = await getCompiler();
  return compiler.build([...merged].sort());
}

async function fetchCandidates(url: string): Promise<string[]> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return [];
    const data: unknown = await response.json();
    if (!Array.isArray(data)) return [];
    return data.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

export async function syncMergedPluginStyles(candidateURLs: readonly string[]): Promise<void> {
  const uniqueURLs = [...new Set(candidateURLs.filter(Boolean))].sort();
  if (uniqueURLs.length === 0) return;

  const lists = await Promise.all(uniqueURLs.map(fetchCandidates));
  const css = await compileMergedPluginCss(lists);

  let style = document.getElementById?.(PLUGIN_CSS_STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = PLUGIN_CSS_STYLE_ID;
    document.head.append(style);
  }
  style.textContent = css;
}
