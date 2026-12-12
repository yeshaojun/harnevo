#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

// JSON frontmatter is the authoritative record; the Markdown body is a reading aid.
const UNKNOWN = { kind: "unknown", name: null, basis: "unknown" };
const inputKeys = ["kind", "title", "timezone", "occurred_at", "participant", "proposed_by", "decided_by", "confirmation", "sources", "context", "content", "alternatives", "rationale", "prompt", "outcome", "gaps", "supersedes"];
const generatedKeys = ["schema_version", "id", "project", "recorded_at", "day", "recorded_by"];
const kinds = ["decision", "plan", "prompt", "lesson"];

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}
function object(value, keys, label) {
  requireValue(value && typeof value === "object" && !Array.isArray(value), `${label}: expected object`);
  for (const key of Object.keys(value)) requireValue(keys.includes(key), `${label}: unknown field ${key}`);
}
function text(value, label) {
  requireValue(typeof value === "string" && value.trim().length > 0, `${label}: expected nonempty text`);
}
function optionalText(value, label) {
  if (value !== null) text(value, label);
}
function timestamp(value, label) {
  requireValue(typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value), `${label}: expected ISO timestamp with offset`);
  const date = value.slice(0, 10);
  const midnight = new Date(`${date}T00:00:00Z`);
  requireValue(Number.isFinite(Date.parse(value)) && Number.isFinite(midnight.getTime()) && midnight.toISOString().slice(0, 10) === date, `${label}: invalid timestamp`);
}
function safePath(value, label) {
  text(value, label);
  requireValue(!isAbsolute(value) && !value.includes("\\") && !value.includes("\0") && !/^[a-zA-Z]:/.test(value) && value.split("/").every((part) => part && part !== ".." && part !== "."), `${label}: expected repository-relative path without traversal`);
}
function noSymlinks(repo, rel) {
  safePath(rel, "path");
  let current = repo;
  for (const part of rel.split("/")) {
    current = join(current, part);
    let entry;
    try { entry = lstatSync(current); }
    catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    requireValue(!entry.isSymbolicLink(), `Symlink is not allowed: ${relative(repo, current)}`);
  }
}
function actor(value, label) {
  object(value, ["kind", "name", "basis"], label);
  requireValue(["human", "ai", "unknown"].includes(value.kind), `${label}: invalid kind`);
  if (value.kind === "unknown") {
    requireValue(value.name === null && value.basis === "unknown", `${label}: unknown actor must remain unknown`);
  } else {
    text(value.name, `${label}.name`);
    requireValue(["explicit-user", "source", "current-session"].includes(value.basis), `${label}: actor identity needs explicit-user, source or current-session basis; Git authorship is not decision ownership`);
  }
}
function dayAt(value, timezone) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value));
  const field = (type) => parts.find((part) => part.type === type).value;
  return `${field("year")}-${field("month")}-${field("day")}`;
}
function validate(record) {
  object(record, [...inputKeys, ...generatedKeys], "record");
  requireValue(record.schema_version === 1 && record.project === ".", "Unsupported personal record schema/project");
  requireValue(typeof record.id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(record.id), "Invalid record id");
  requireValue(kinds.includes(record.kind), "Invalid record kind");
  text(record.title, "title");
  timestamp(record.recorded_at, "recorded_at");
  if (record.occurred_at !== null) timestamp(record.occurred_at, "occurred_at");
  text(record.timezone, "timezone");
  requireValue(record.day === dayAt(record.recorded_at, record.timezone), "day must match recorded_at in timezone");
  object(record.recorded_by, ["id", "name", "email", "basis"], "recorded_by");
  const recorder = record.recorded_by;
  optionalText(recorder.name, "recorded_by.name");
  optionalText(recorder.email, "recorded_by.email");
  requireValue(["git-config", "unknown"].includes(recorder.basis), "Invalid recorder basis");
  requireValue(recorder.basis !== "unknown" || (recorder.name === null && recorder.email === null), "Unknown recorder must not have inferred identity");
  requireValue(recorder.basis !== "git-config" || recorder.name !== null || recorder.email !== null, "Git recorder needs name or email");
  requireValue(recorder.id === recorderId(recorder), "Recorder id does not match recorder grouping");
  for (const key of ["participant", "proposed_by", "decided_by"]) actor(record[key], key);
  requireValue(Array.isArray(record.sources) && record.sources.length > 0, "sources: at least one evidence reference is required");
  const refs = new Map();
  for (const source of record.sources) {
    object(source, ["kind", "ref", "quote", "revision"], "source");
    requireValue(["document", "conversation", "git", "observation"].includes(source.kind), "Invalid source kind");
    text(source.ref, "source.ref");
    if (source.kind === "document") safePath(source.ref, "source.ref");
    optionalText(source.quote, "source.quote");
    optionalText(source.revision, "source.revision");
    requireValue(!refs.has(source.ref), "Duplicate source ref");
    refs.set(source.ref, source);
  }
  object(record.confirmation, ["status", "source_ref"], "confirmation");
  requireValue(["confirmed", "unconfirmed", "not-applicable"].includes(record.confirmation.status), "Invalid confirmation status");
  if (record.confirmation.status === "confirmed") {
    const source = refs.get(record.confirmation.source_ref);
    requireValue(record.decided_by.kind === "human", "Confirmed decision requires an identified human decision maker with quote/source evidence");
    requireValue(source && ["conversation", "document"].includes(source.kind) && source.quote !== null, "Confirmed decision requires user quote and conversation/document source");
  } else {
    requireValue(record.confirmation.source_ref === null, "Unconfirmed/not-applicable records cannot claim confirmation evidence");
  }
  if (["decision", "plan"].includes(record.kind)) requireValue(record.confirmation.status !== "not-applicable", "Decision/plan confirmation must be confirmed or unconfirmed");
  for (const key of ["context", "content"]) text(record[key], key);
  for (const key of ["alternatives", "rationale", "gaps"]) optionalText(record[key], key);
  if (record.prompt !== null) {
    object(record.prompt, ["original", "context", "improved", "applicability"], "prompt");
    text(record.prompt.original, "prompt.original");
    text(record.prompt.context, "prompt.context");
    optionalText(record.prompt.improved, "prompt.improved");
    optionalText(record.prompt.applicability, "prompt.applicability");
    requireValue(record.prompt.improved === null || record.prompt.applicability !== null, "Improved prompt requires applicability limits");
  }
  requireValue(record.kind !== "prompt" || record.prompt !== null, "Prompt record needs original prompt and context");
  object(record.outcome, ["status", "summary", "evidence_refs"], "outcome");
  requireValue(["observed", "reported", "pending", "failed"].includes(record.outcome.status), "Invalid outcome status");
  text(record.outcome.summary, "outcome.summary");
  requireValue(Array.isArray(record.outcome.evidence_refs), "outcome.evidence_refs: expected array");
  for (const ref of record.outcome.evidence_refs) requireValue(refs.has(ref), "Outcome evidence must reference sources");
  requireValue(!["observed", "failed"].includes(record.outcome.status) || record.outcome.evidence_refs.length > 0, "Observed/failed outcome requires evidence references");
  if (record.supersedes !== null) {
    safePath(record.supersedes, "supersedes");
    requireValue(record.supersedes.startsWith(".changes/personal/") && record.supersedes.endsWith(".md"), "supersedes must reference a personal record");
  }
}
function git(repo, field) {
  try { return execFileSync("git", ["config", "--get", field], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; }
  catch { return null; } // Missing Git identity is recorded as unknown.
}
function recorderId(recorder) {
  const identity = recorder.email?.toLowerCase() || recorder.name;
  return identity ? `recorder-${createHash("sha256").update(identity).digest("hex").slice(0, 16)}` : "unknown";
}
function markdown(record) {
  const person = (value) => value.kind === "unknown" ? "未知" : `${value.name}（${value.kind}；${value.basis}）`;
  return `---\n${JSON.stringify(record, null, 2)}\n---\n\n# ${record.title}\n\n记录者：${record.recorded_by.name || record.recorded_by.email || "未知"}（${record.recorded_by.basis}，不代表决策人）\n\n参与者：${person(record.participant)}\n\n提出者：${person(record.proposed_by)}\n\n决策人：${person(record.decided_by)}；确认状态：${record.confirmation.status}\n\n## 情境\n\n${record.context}\n\n## 内容\n\n${record.content}\n\n## 取舍与原因\n\n${record.alternatives || "未记录替代方案"}\n\n${record.rationale || "原因待补充"}\n${record.prompt ? `\n## 提示词原文\n\n${record.prompt.original}\n\n上下文：${record.prompt.context}\n\nAI 改写建议：${record.prompt.improved || "无"}\n\n适用条件：${record.prompt.applicability || "未确定"}\n` : ""}\n## 结果\n\n${record.outcome.status}：${record.outcome.summary}\n\n## 待核实与复盘问题\n\n${record.gaps || "暂无；不据此推断个人遗漏"}\n\n## 来源\n\n${record.sources.map((source) => `- ${source.kind}: ${source.ref}${source.revision ? ` @ ${source.revision}` : ""}${source.quote ? `\n\n  原话：${source.quote}` : ""}`).join("\n")}\n`;
}
function check(repo) {
  const root = ".changes/personal";
  noSymlinks(repo, root);
  if (!existsSync(join(repo, root))) { console.log("No personal records to check."); return; }
  const ids = new Set();
  const successors = new Map();
  let count = 0;
  function visit(rel) {
    noSymlinks(repo, rel);
    for (const entry of readdirSync(join(repo, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      noSymlinks(repo, child);
      if (entry.isDirectory()) visit(child);
      else if (entry.isFile() && entry.name.endsWith(".md") && child !== `${root}/README.md`) {
        const match = readFileSync(join(repo, child), "utf8").match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
        requireValue(match, `${child}: missing JSON frontmatter`);
        let record;
        try { record = JSON.parse(match[1]); } catch { throw new Error(`${child}: invalid JSON frontmatter`); }
        try { validate(record); } catch (error) { throw new Error(`${child}: ${error.message}`); }
        const expected = `${root}/${record.recorded_by.id}/${record.day}/${record.id}.md`;
        requireValue(child === expected, `${child}: path must match recorder/day/id`);
        requireValue(!ids.has(record.id), `${child}: duplicate record id`);
        ids.add(record.id);
        if (record.supersedes !== null) successors.set(child, record.supersedes);
        count++;
      }
    }
  }
  visit(root);
  for (const [current, previous] of successors) {
    noSymlinks(repo, previous);
    requireValue(existsSync(join(repo, previous)) && previous !== `${root}/README.md`, `${current}: supersedes record does not exist`);
    const seen = new Set([current]);
    let next = previous;
    while (next !== undefined) {
      requireValue(!seen.has(next), `${current}: supersedes cycle`);
      seen.add(next);
      next = successors.get(next);
    }
  }
  console.log(`Validated ${count} personal records. Attribution claims still require source review.`);
}
function main() {
  const [repoArg = ".", ...args] = process.argv.slice(2);
  const repo = realpathSync(resolve(repoArg));
  if (args.length === 1 && args[0] === "--check") { check(repo); return; }
  requireValue(args.length === 2 && args[0] === "--input", "Usage: node record-personal.mjs <repo> --input <file.json> | --check");
  const input = JSON.parse(readFileSync(resolve(args[1]), "utf8"));
  object(input, inputKeys, "input");
  const recordedAt = new Date().toISOString();
  const timezone = input.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const name = git(repo, "user.name");
  const email = git(repo, "user.email");
  const recorder = { name, email, basis: name || email ? "git-config" : "unknown" };
  const record = {
    ...input,
    timezone,
    occurred_at: input.occurred_at ?? null,
    participant: input.participant ?? UNKNOWN,
    proposed_by: input.proposed_by ?? UNKNOWN,
    decided_by: input.decided_by ?? UNKNOWN,
    confirmation: input.confirmation ?? { status: "unconfirmed", source_ref: null },
    alternatives: input.alternatives ?? null,
    rationale: input.rationale ?? null,
    prompt: input.prompt ?? null,
    gaps: input.gaps ?? null,
    supersedes: input.supersedes ?? null,
    schema_version: 1,
    id: randomUUID(),
    project: ".",
    recorded_at: recordedAt,
    day: dayAt(recordedAt, timezone),
    recorded_by: { id: recorderId(recorder), ...recorder },
  };
  validate(record);
  const rel = `.changes/personal/${record.recorded_by.id}/${record.day}/${record.id}.md`;
  noSymlinks(repo, rel);
  if (record.supersedes !== null) {
    noSymlinks(repo, record.supersedes);
    requireValue(existsSync(join(repo, record.supersedes)), "supersedes record does not exist");
  }
  mkdirSync(dirname(join(repo, rel)), { recursive: true });
  writeFileSync(join(repo, rel), markdown(record), { flag: "wx" });
  console.log(rel);
}
try { main(); } catch (error) { console.error(`Personal record: ${error.message}`); process.exitCode = 1; }
