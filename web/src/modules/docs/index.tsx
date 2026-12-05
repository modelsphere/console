import { lazy } from "react";
import { BookOpen } from "lucide-react";
import type { ConsoleModule } from "@/shell";
import "./i18n";

const DocsPage = lazy(() => import("@/modules/docs/DocsPage").then((m) => ({ default: m.DocsPage })));

// The user guide ships with the console, so it describes the pages of this build.
// No permission: every signed-in user may read it.
export const docsModule: ConsoleModule = {
  id: "docs",
  title: "帮助",
  basePath: "/help",
  frame: "flush",
  pages: [
    { path: "docs", element: <DocsPage />, menu: { label: "使用文档", icon: BookOpen }, topbar: true },
    { path: "docs/:chapter", element: <DocsPage /> },
  ],
};
