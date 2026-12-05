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
  let adapted = applyCommentEdits(source, file);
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
