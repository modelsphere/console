import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  check: { type: "boolean" }, sync: { type: "boolean" }, upstream: { type: "string" },
} });
if (Boolean(values.check) === Boolean(values.sync) || (values.sync && !values.upstream)) {
  throw new Error("Use --check [--upstream <rise-global>] or --sync --upstream <rise-global>");
}

const root = fileURLToPath(new URL("../", import.meta.url));
const lockPath = join(root, "rise.lock.json");
const lock = JSON.parse(readFileSync(lockPath, "utf8"));
const digest = (source) => createHash("sha256").update(source).digest("hex");

// Parse only on upstream sync/check. Offline verification needs only Node.
const ts = values.upstream ? (await import("typescript-5")).default : undefined;

function omitUpstreamComments(source, filename) {
  const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest);
  const edits = [];
  const preserve = /@(?:license|preserve|copyright|type(?:def)?\b|param\s+\{|returns?\s+\{|deprecated|ts-|vite-ignore|__PURE__)|SPDX-License-Identifier|\bcopyright\b|eslint-(?:disable|enable)|prettier-ignore|^\/\/[/#!]|^\/\*!/i;

  function omit(start, end, jsx = false) {
    const lineStart = source.lastIndexOf("\n", start - 1) + 1;
    const nextLine = source.indexOf("\n", end);
    const lineEnd = nextLine < 0 ? source.length : nextLine;
    const standalone = !source.slice(lineStart, start).trim() && !source.slice(end, lineEnd).trim();
    if (standalone) {
      edits.push([lineStart, Math.min(source.length, lineEnd + 1), ""]);
    } else if (jsx) {
      edits.push([start, end, "{}"]);
    } else if (!source.slice(end, lineEnd).trim()) {
      while (start > lineStart && /[ \t]/.test(source[start - 1])) start--;
      edits.push([start, end, ""]);
    } else {
      edits.push([start, end, source.slice(start, end).includes("\n") ? "\n" : " "]);
    }
  }

  function visit(node) {
    if (ts.isJsxExpression(node) && !node.expression && node.getText(tree).includes("/*") && !preserve.test(node.getText(tree).slice(1).trimStart())) {
      omit(node.getStart(tree), node.end, true);
      return;
    }
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(tree);
    if (children.length) {
      children.forEach(visit);
      return;
    }
    // Scan token trivia only: comment delimiters can also be literal JSX or template text.
    if (node.kind === ts.SyntaxKind.JsxText) return;
    const tokenStart = node.getStart(tree);
    if (tokenStart === node.pos) return;
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, tree.languageVariant, source, undefined, node.pos, tokenStart - node.pos);
    let noticeEnd = -1;
    for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
      if (kind !== ts.SyntaxKind.SingleLineCommentTrivia && kind !== ts.SyntaxKind.MultiLineCommentTrivia) continue;
      const start = scanner.getTokenPos();
      const end = scanner.getTextPos();
      const comment = scanner.getTokenText();
      if (kind === ts.SyntaxKind.SingleLineCommentTrivia &&
          (/copyright|@licen[cs]e|SPDX-License-Identifier/i.test(comment) || (noticeEnd >= 0 && /^\r?\n[ \t]*$/.test(source.slice(noticeEnd, start))))) {
        noticeEnd = end;
      } else if (!preserve.test(comment)) {
        omit(start, end);
      }
    }
  }

  visit(tree);
  let result = "";
  let cursor = 0;
  for (const [start, end, replacement] of edits) {
    result += source.slice(cursor, start) + replacement;
    cursor = end;
    if (!replacement && (!result || result.endsWith("\n\n")) && source[cursor] === "\n") cursor++;
  }
  return result + source.slice(cursor);
}

// Line ranges refer to the pinned upstream source, before import and API adaptations.
function applyCommentEdits(source, file) {
  if (!file.commentEdits) return source;
  if (digest(source) !== file.commentSourceSha256) {
    throw new Error(file.source + ": review comment edits against the new upstream revision");
  }
  const lines = source.split("\n");
  const edits = Object.entries(file.commentEdits).map(([range, comment]) => {
    const [first, last = first] = range.split("-").map(Number);
    return { first, last, comment };
  });
  for (const { first, last, comment } of edits.sort((a, b) => b.first - a.first)) {
    lines.splice(first - 1, last - first + 1, ...(comment ? [comment] : []));
  }
  return lines.join("\n");
}

function readUpstream(file) {
  const source = execFileSync("git", ["-C", values.upstream, "show", lock.commit + ":design/" + file.source], { encoding: "utf8" });
  let adapted = file.omitUpstreamComments ? omitUpstreamComments(source, file.target) : applyCommentEdits(source, file);
  for (const [from, to] of file.replacements ?? []) {
    if (!adapted.includes(from)) throw new Error(file.source + ": adaptation no longer matches: " + from);
    adapted = adapted.replaceAll(from, to);
  }
  return adapted;
}

// Read and validate every upstream file before writing the first one.
const entries = lock.files.map(file => ({ file, source: values.upstream ? readUpstream(file) : undefined }));
for (const { file, source } of entries) {
  const target = join(root, file.target);
  if (values.sync) {
    file.sha256 = digest(source);
    writeFileSync(target, source);
  } else if (digest(readFileSync(target)) !== file.sha256 || (source !== undefined && digest(source) !== file.sha256)) {
    throw new Error(file.target + ": differs from the locked Rise baseline");
  }
}
if (values.sync) writeFileSync(lockPath, JSON.stringify(lock, null, 2) + "\n");
console.log(entries.length + " Rise files " + (values.sync ? "synced" : "verified") + " @ " + lock.commit);
