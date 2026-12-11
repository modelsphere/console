import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Home } from "@/shell/pages/Home";
import type { ConsoleModule } from "@/shell/module";
import { DEFAULT_LOCALE, setLocale } from "@/shell/i18n";

const auth = vi.hoisted(() => ({
  me: { name: "tester", email: "tester@example.com", isAdmin: true, groups: ["operators", "auditors"] },
}));
vi.mock("@/shell/auth", () => ({ useAuth: () => ({ me: auth.me }) }));

afterEach(() => {
  setLocale(DEFAULT_LOCALE);
  auth.me = { name: "tester", email: "tester@example.com", isAdmin: true, groups: ["operators", "auditors"] };
});

describe("home session", () => {
  it("shows the authenticated user's identity, groups and role without feature modules", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(<Home modules={[]} />);
    expect(html).toContain("tester");
    expect(html).toContain("tester@example.com");
    expect(html).toContain("operators, auditors");
    expect(html).toContain("Administrator");
    expect(html).not.toContain("<details open");
  });

  it("omits an absent email and renders the member role", () => {
    setLocale("en-US");
    auth.me = { name: "member", email: "", isAdmin: false, groups: [] };
    const html = renderToStaticMarkup(<Home modules={[]} />);
    expect(html).toContain("member");
    expect(html).toContain("Member");
    expect(html).not.toContain("Email:");
    expect(html).not.toContain("Administrator");
  });

  it("passes the session only to the first legacy overview", () => {
    setLocale("en-US");
    const modules: ConsoleModule[] = [
      { id: "first", title: "First", basePath: "/first", pages: [], overview: ({ session }) => <section data-overview="first">{session}</section> },
      { id: "second", title: "Second", basePath: "/second", pages: [], overview: ({ session }) => <section data-overview="second">{session}</section> },
    ];
    const html = renderToStaticMarkup(<Home modules={modules} />);
    expect(html).toContain('data-overview="second"></section>');
    expect(html.match(/<summary[^>]*>Current session<\/summary>/g)).toHaveLength(1);
    expect(html.indexOf("Current session")).toBeGreaterThan(html.indexOf('data-overview="first"'));
    expect(html.indexOf("Current session")).toBeLessThan(html.indexOf('data-overview="second"'));
  });
});
