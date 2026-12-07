export interface PluginCssContract {
  hostCandidates: string[];
  themeInputCss: string;
  tailwindThemeCss: string;
  tailwindUtilitiesCss: string;
}

export function loadPluginCssContract(webRoot: string): PluginCssContract;
