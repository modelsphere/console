import { lazy } from "react";
import { MessageSquare } from "lucide-react";
import type { ConsoleModule } from "@/shell";
import "./i18n";

// Loaded on first visit: Markdown and syntax highlighting are most of the
// module's weight, and no other page needs them.
const Chat = lazy(() => import("@/modules/playground/Chat").then((m) => ({ default: m.Chat })));

// The gateway key stays server-side, so the pages need no credential of their
// own -- only playground.use and access to the llm backend.
export const playgroundModule: ConsoleModule = {
  id: "playground",
  title: "Playground",
  basePath: "/playground",
  frame: "flush",
  pages: [
    { path: "", element: <Chat />, permission: "playground.use", menu: { label: "对话", icon: MessageSquare } },
  ],
};
