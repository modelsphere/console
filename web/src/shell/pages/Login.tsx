import { useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, Label } from "@modelsphere/ui";
import { useAuth } from "@/shell/auth";
import { useT } from "@/shell/i18n";
import { LocaleSwitch } from "@/shell/LocaleSwitch";

// Resolve a safe same-origin post-login redirect target from ?redirect= or router state.
export function resolveLoginRedirect(search: string, state: unknown): string {
  const queryTarget = new URLSearchParams(search).get("redirect");
  const stateTarget =
    state && typeof state === "object" && "from" in state && typeof (state as { from?: unknown }).from === "string"
      ? (state as { from: string }).from
      : null;
  for (const candidate of [queryTarget, stateTarget]) {
    const trimmed = candidate?.trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.startsWith("/\\")) continue;
    const pathname = trimmed.split(/[?#]/, 1)[0];
    if (pathname === "/login" || pathname.startsWith("/login/")) continue;
    return trimmed;
  }
  return "/";
}

export function Login() {
  const { me, login } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const t = useT("shell");
  const redirectTo = resolveLoginRedirect(location.search, location.state);
  const expired = new URLSearchParams(location.search).get("reason") === "expired";
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (me) {
    return <Navigate to={redirectTo} replace />;
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await login(username, password);
      navigate(redirectTo, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : t("login.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="relative flex min-h-full items-center justify-center bg-surface-page p-4">
      <LocaleSwitch className="absolute top-4 right-4 w-32" />
      <Card className="w-full max-w-sm">
        <CardHeader>
          <CardTitle>ModelSphere</CardTitle>
          <CardDescription>{t("login.subtitle")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmit} className="space-y-4">
            {expired && !error && <p role="status" className="text-sm text-warning">{t("login.sessionExpired")}</p>}
            <div className="space-y-2">
              <Label htmlFor="username">{t("login.username")}</Label>
              <Input
                id="username"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoFocus
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">{t("login.password")}</Label>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            {error && <p className="text-sm text-destructive">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy}>
              {t(busy ? "login.submitting" : "login.submit")}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
