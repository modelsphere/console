import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { LoadingBlock } from "@modelsphere/ui";
import { App } from "@/shell/App";
import { modules } from "@/modules";

import { loadPlugins } from "@/shell/plugins";

const root = createRoot(document.getElementById("root")!);
root.render(<LoadingBlock className="min-h-svh" />);

void loadPlugins(modules).then(({ modules: installed, errors }) => {
  root.render(
    <StrictMode>
      <App modules={installed} pluginErrors={errors} />
    </StrictMode>,
  );
});
