import { describe, expect, it } from "vitest";
import { createGlobalHost } from "@/shell/global-sdk/host";

describe("host CodeMirror 6 sharing", () => {
  it("exposes CodeMirror 6 packages and YamlEditor on business.console", () => {
    const { host } = createGlobalHost();
    const cm = host.business.console.CodeMirror;
    expect(typeof cm.codemirror.basicSetup).not.toBe("undefined");
    expect(typeof cm.state.EditorState).toBe("function");
    expect(typeof cm.view.EditorView).toBe("function");
    expect(typeof cm.commands.indentWithTab).toBe("object");
    expect(typeof cm.language.HighlightStyle).toBe("function");
    expect(typeof cm.langYaml.yaml).toBe("function");
    expect(typeof cm.lezerHighlight.tags).toBe("object");
    expect(typeof host.business.console.YamlEditor).toBe("function");
  });
});
