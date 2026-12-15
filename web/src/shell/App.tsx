import { Suspense } from "react";
import { LoadingBlock } from "@modelsphere/ui";
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "@/shell/auth";
import { PermissionGuard, PermissionsProvider } from "@/shell/permissions";
import { Layout } from "@/shell/Layout";
import { ModuleProvider, pagePath, validateModules, type ConsoleModule } from "@/shell/module";
import { Login } from "@/shell/pages/Login";
import { Home } from "@/shell/pages/Home";
import { useT } from "@/shell/i18n";
import { ChangePassword } from "@/shell/pages/ChangePassword";
import { CapabilitiesProvider, CapabilityGuard, availableModules, useCapabilities } from "@/shell/capabilities";
import { GlobalSDKSession } from "@/shell/global-sdk/host";

const queryClient = new QueryClient();

function RequireAuth({ modules }: { modules: ConsoleModule[] }) {
  const { me, loading } = useAuth();
  const location = useLocation();
  const { data } = useCapabilities();
  if (loading) return <LoadingBlock className="min-h-svh" />;
  if (!me) {
    const from = `${location.pathname}${location.search}${location.hash}`;
    const query = from && from !== "/" && location.pathname !== "/login"
      ? `?redirect=${encodeURIComponent(from)}`
      : "";
    return <Navigate to={`/login${query}`} state={{ from }} replace />;
  }
  if (me.requirePasswordReset && location.pathname !== "/change-password") {
    return <Navigate to="/change-password" replace />;
  }
  if (!me.requirePasswordReset && location.pathname === "/change-password") {
    return <Navigate to="/" replace />;
  }
  if (location.pathname === "/change-password") return <Outlet />;
  return (
    <Layout modules={availableModules(modules, data)}>
      <Outlet />
    </Layout>
  );
}

function ModuleHome({ modules }: { modules: ConsoleModule[] }) {
  const { data } = useCapabilities();
  return <Home modules={availableModules(modules, data)} />;
}

function ModulePageContent({ module, page }: { module: ConsoleModule; page: ConsoleModule["pages"][number] }) {
  const content = page.permission ? <PermissionGuard permission={page.permission}>{page.element}</PermissionGuard> : page.element;
  return module.capability ? <CapabilityGuard capability={module.capability} write={page.requiresWrite}>{content}</CapabilityGuard> : content;
}

export function App({ modules, pluginErrors = [] }: { modules: ConsoleModule[]; pluginErrors?: string[] }) {
  const t = useT("shell");
  validateModules(modules);
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <PermissionsProvider>
          <CapabilitiesProvider>
            <GlobalSDKSession />
            <BrowserRouter>
              {pluginErrors.length > 0 && (
                <details role="alert" className="fixed bottom-4 right-4 z-50 max-w-md rounded-lg border border-red-300 bg-white p-4 text-sm text-red-700 shadow-lg">
                  <summary className="cursor-pointer">{t("plugins.failed")}</summary>
                  <ul className="mt-2 list-inside list-disc break-words">
                    {pluginErrors.map((error, index) => <li key={index}>{error}</li>)}
                  </ul>
                </details>
              )}
              <Routes>
                <Route path="/login" element={<Login />} />
                <Route element={<RequireAuth modules={modules} />}>
                  <Route path="/change-password" element={<ChangePassword />} />
                  <Route path="/" element={<ModuleHome modules={modules} />} />
                  {modules.flatMap((m) =>
                    m.pages.map((p) => (
                      <Route
                        key={`${m.id}:${pagePath(m, p)}`}
                        path={pagePath(m, p)}
                        element={
                          <ModuleProvider module={m} basePath={p.basePath}>
                            <div className={m.frame === "flush" ? "h-full" : "h-full p-6"}>
                              <Suspense fallback={<LoadingBlock />}><ModulePageContent module={m} page={p} /></Suspense>
                            </div>
                          </ModuleProvider>
                        }
                      />
                    )),
                  )}
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Route>
              </Routes>
            </BrowserRouter>
          </CapabilitiesProvider>
        </PermissionsProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}
