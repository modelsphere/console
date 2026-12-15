// Installed feature providers; shell/console-navigation.ts owns presentation order.
import type { ConsoleModule } from "@/shell";
import { docsModule } from "@/modules/docs";
import { iamModule } from "@/modules/iam";
import { extensions } from "@/extensions/registry";
import { playgroundModule } from "@/modules/playground";
import { routerModule } from "@/modules/router";

export const modules: ConsoleModule[] = [...extensions.modules, playgroundModule, routerModule, iamModule, docsModule];
