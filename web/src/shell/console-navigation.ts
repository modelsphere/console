import { BookOpen, Compass, FlaskConical, HardDrive, Layers, Settings, Shield } from "lucide-react";
import type { HostNavigation } from "./navigation-types";

const reference = (provider: string, ...entries: string[]) => entries.map(entry => ({ provider: `console/${provider}`, entry }));
const pluginReference = (provider: string, ...entries: string[]) => entries.map(entry => ({ provider, entry }));

// Group and reference array order is presentation order, independent of provider registration.
export const consoleNavigation: HostNavigation = {
  groups: [
    {
      name: "inferences",
      ns: "shell",
      title: "模型与推理",
      icon: Layers,
      menus: [],
    },
    {
      name: "playground",
      ns: "shell",
      title: "Playground",
      icon: FlaskConical,
      menus: reference("playground", "index"),
    },
    {
      name: "polaris",
      ns: "shell",
      title: "北极星",
      icon: Compass,
      menus: pluginReference("modelsphere.dev/canary", "canary"),
    },
    {
      name: "resources",
      ns: "shell",
      title: "资源",
      icon: HardDrive,
      menus: [],
    },
    {
      name: "accessControl",
      ns: "shell",
      title: "访问控制",
      icon: Shield,
      menus: reference("router", "apiKeys"),
    },
    {
      name: "system",
      ns: "shell",
      title: "系统管理",
      icon: Settings,
      menus: reference("iam", "users", "roles", "loginHistory"),
    },
    {
      name: "docs",
      ns: "shell",
      title: "帮助",
      icon: BookOpen,
      menus: reference("docs", "docs"),
    },
  ],
};
