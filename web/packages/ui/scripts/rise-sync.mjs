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

function omitNarrativeComments(source, filename) {
  const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest);
  const lines = source.split("\n");
  const omitted = new Set();
  const positions = new Set();
  function visit(node) {
    positions.add(node.getFullStart());
    ts.forEachChild(node, visit);
  }
  visit(tree);

  for (const pos of positions) {
    const ranges = ts.getLeadingCommentRanges(source, pos) ?? [];
    for (let i = 0; i < ranges.length; i++) {
      const start = ranges[i].pos;
      const first = tree.getLineAndCharacterOfPosition(start);
      let end = ranges[i].end;
      // Consecutive // lines form a paragraph. Treat directives and legal notices as a unit too.
      while (ranges[i].kind === ts.SyntaxKind.SingleLineCommentTrivia &&
             ranges[i + 1]?.kind === ts.SyntaxKind.SingleLineCommentTrivia &&
             /^\r?\n[ \t]*$/.test(source.slice(end, ranges[i + 1].pos))) {
        end = ranges[++i].end;
      }
      const last = tree.getLineAndCharacterOfPosition(end);
      if (first.line === last.line || lines[first.line].slice(0, first.character).trim() ||
          lines[last.line].slice(last.character).trim()) continue;
      const comment = source.slice(start, end);
      if (/copyright|licen[cs]e|@preserve|@ts-|eslint|prettier|^\s*\/\/[!/#]|^\s*\/\*!/im.test(comment) ||
          /^\s*(?:\*|\/\/)\s*@(?!example\b|param\b)\w/m.test(comment)) continue;
      for (let line = first.line; line <= last.line; line++) omitted.add(line);
      if (!lines[first.line - 1]?.trim() && !lines[last.line + 1]?.trim()) omitted.add(last.line + 1);
    }
  }
  return lines.filter((_, i) => !omitted.has(i)).join("\n");
}

function readUpstream(file) {
  const source = execFileSync("git", ["-C", values.upstream, "show", lock.commit + ":design/" + file.source], { encoding: "utf8" });
  let adapted = source;
  for (const [from, to] of file.replacements ?? []) {
    if (!adapted.includes(from)) throw new Error(file.source + ": adaptation no longer matches: " + from);
    adapted = adapted.replaceAll(from, to);
  }
  return file.omitNarrativeComments ? omitNarrativeComments(adapted, file.target) : adapted;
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
