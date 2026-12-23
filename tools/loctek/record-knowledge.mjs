#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative as pathRelative, resolve } from "node:path";

const { repo, options } = parseArgs(process.argv.slice(2));

if (options.check) {
  runCheck();
  process.exit(0);
}

const payload = options.input ? loadInputFile(options.input) : options;
const kind = normalizeKind(payload.kind);
if (!kind) fail("Use --kind decision|pitfall (or adr|knowledge).");

const title = cleanText(payload.title);
const problem = cleanText(payload.problem);
const solution = cleanText(payload.solution);
if (!title) fail("Missing --title.");
if (!problem) fail("Missing --problem.");
if (!solution) fail("Missing --solution.");

const checkLevel = normalizeCheckLevel(payload.checkLevel || (kind === "pitfall" ? "commit" : "work"));
if (!checkLevel) fail("Invalid --check-level. Use work, commit, review, or none.");

const autoRule = String(payload.autoRule || "").trim();
if (autoRule) validateRegex(autoRule);

const status = normalizeStatus(payload.status || "active");
if (!status) fail("Invalid --status. Use active, deprecated, or superseded.");

const promotedBy = normalizePromotedBy(payload.promotedBy || "ai_auto");
if (!promotedBy) fail("Invalid --promoted-by. Use ai_auto or user_confirmed.");

const config = readLoctekConfig(repo);
const targetDirRel = kind === "decision" ? config.adrDir : config.pitfallDir;
const targetDir = resolve(repo, targetDirRel);
mkdirSync(targetDir, { recursive: true });

const prefix = kind === "decision" ? "DEC" : "PIT";
const id = payload.id ? String(payload.id).trim().toUpperCase() : nextKnowledgeId(targetDir, prefix);
const slug = sanitizeSlug(title).slice(0, 60) || kind;
const filePath = join(targetDir, `${id.toLowerCase()}-${slug}.md`);
if (existsSync(filePath) && !options.overwrite) {
  fail(`Knowledge record already exists: ${relPath(filePath)}`);
}

const paths = unique((payload.paths || []).map((item) => String(item).trim()).filter(Boolean));
const tags = unique((payload.tags || []).map((item) => String(item).trim()).filter(Boolean));
const checkPoints = unique((payload.checkPoints || []).map((item) => String(item).trim()).filter(Boolean));
const source = cleanText(payload.source) || "conversation";
const createdAt = cleanText(payload.createdAt) || todayLocal();

const markdown = buildMarkdown({
  kind,
  id,
  status,
  createdAt,
  source,
  promotedBy,
  paths,
  tags,
  checkLevel,
  autoRule,
  title,
  problem,
  solution,
  checkPoints,
});

writeFileSync(filePath, markdown);
console.log(`Created ${relPath(filePath)} (${id})`);

if (!options.noSync) {
  const syncScript = join(repo, "tools", "loctek", "sync-docs.mjs");
  if (existsSync(syncScript)) {
    try {
      execFileSync(process.execPath, [syncScript, repo], { stdio: "inherit" });
    } catch (error) {
      console.error(`Warning: sync-docs failed after recording ${id}: ${error.message}`);
    }
  }
}

function runCheck() {
  const config = readLoctekConfig(repo);
  const dirs = [
    { rel: config.adrDir, expectedKind: "decision" },
    { rel: config.pitfallDir, expectedKind: "pitfall" },
  ];
  const errors = [];
  let checked = 0;

  for (const dir of dirs) {
    const abs = resolve(repo, dir.rel);
    if (!existsSync(abs)) continue;
    for (const file of listMarkdownFiles(abs)) {
      const text = readFileSync(file, "utf8");
      const fm = parseFrontmatter(text);
      if (!fm || !["adr", "knowledge"].includes(String(fm.type || "").toLowerCase())) continue;
      checked += 1;
      const rel = relPath(file);
      if (!fm.id) errors.push(`${rel}: missing frontmatter id`);
      if (!fm.status || !["active", "deprecated", "superseded"].includes(String(fm.status).toLowerCase())) {
        errors.push(`${rel}: invalid or missing status`);
      }
      if (fm.check_level && !["work", "commit", "review", "none"].includes(String(fm.check_level).toLowerCase())) {
        errors.push(`${rel}: invalid check_level (${fm.check_level})`);
      }
      if (fm.auto_rule) {
        try {
          new RegExp(String(fm.auto_rule));
        } catch (error) {
          errors.push(`${rel}: invalid auto_rule regex (${error.message})`);
        }
      }
      const problemSec = extractSection(text, ["问题", "背景与问题", "Problem"]);
      const solutionSec = extractSection(text, ["解决方案", "决策方案", "方案", "Solution", "Decision"]);
      if (!problemSec) errors.push(`${rel}: missing non-empty "## 问题" section`);
      if (!solutionSec) errors.push(`${rel}: missing non-empty "## 解决方案" or "## 决策方案" section`);
    }
  }

  if (errors.length) {
    fail("Knowledge record validation failed:", errors);
  }
  console.log(`Validated ${checked} structured knowledge record(s).`);
}

function buildMarkdown(data) {
  const fm = [
    "---",
    `type: ${data.kind === "decision" ? "adr" : "knowledge"}`,
    `id: ${data.id}`,
    `kind: ${data.kind}`,
    `status: ${data.status}`,
    `created_at: ${data.createdAt}`,
    `source: ${yamlScalar(data.source)}`,
    `promoted_by: ${data.promotedBy}`,
    `check_level: ${data.checkLevel}`,
  ];
  if (data.paths.length) {
    fm.push("paths:");
    for (const p of data.paths) fm.push(`  - ${yamlScalar(p)}`);
  } else {
    fm.push("paths: []");
  }
  if (data.tags.length) {
    fm.push("tags:");
    for (const t of data.tags) fm.push(`  - ${yamlScalar(t)}`);
  } else {
    fm.push("tags: []");
  }
  if (data.autoRule) fm.push(`auto_rule: ${yamlScalar(data.autoRule)}`);
  fm.push("---");

  const solutionHeading = data.kind === "decision" ? "决策方案" : "解决方案";
  const aiChecks = data.checkPoints.length
    ? data.checkPoints.map((item) => `- ${item}`).join("\n")
    : `- 改动涉及相关模块时，确认未重复引入「${data.title}」所述问题，并遵循上述${solutionHeading}。`;

  return `${fm.join("\n")}

# ${data.title}

## 问题

${data.problem}

## ${solutionHeading}

${data.solution}

## AI 检查点

${aiChecks}
`;
}

function parseArgs(rawArgs) {
  let repoArg = process.cwd();
  let args = rawArgs;
  if (rawArgs[0] && !rawArgs[0].startsWith("--")) {
    repoArg = rawArgs[0];
    args = rawArgs.slice(1);
  }
  const out = {
    check: false,
    input: "",
    kind: "",
    id: "",
    title: "",
    problem: "",
    solution: "",
    source: "",
    status: "active",
    promotedBy: "ai_auto",
    checkLevel: "",
    autoRule: "",
    createdAt: "",
    paths: [],
    tags: [],
    checkPoints: [],
    noSync: false,
    overwrite: false,
  };

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--check") out.check = true;
    else if (arg === "--no-sync") out.noSync = true;
    else if (arg === "--overwrite") out.overwrite = true;
    else if (arg === "--input") out.input = args[++i] || "";
    else if (arg === "--kind") out.kind = args[++i] || "";
    else if (arg === "--id") out.id = args[++i] || "";
    else if (arg === "--title") out.title = args[++i] || "";
    else if (arg === "--problem") out.problem = args[++i] || "";
    else if (arg === "--solution") out.solution = args[++i] || "";
    else if (arg === "--source") out.source = args[++i] || "";
    else if (arg === "--status") out.status = args[++i] || "";
    else if (arg === "--promoted-by") out.promotedBy = args[++i] || "";
    else if (arg === "--check-level") out.checkLevel = args[++i] || "";
    else if (arg === "--auto-rule") out.autoRule = args[++i] || "";
    else if (arg === "--created-at") out.createdAt = args[++i] || "";
    else if (arg === "--path") out.paths.push(args[++i] || "");
    else if (arg === "--tag") out.tags.push(args[++i] || "");
    else if (arg === "--check-point") out.checkPoints.push(args[++i] || "");
    else if (arg.startsWith("--input=")) out.input = arg.slice("--input=".length);
    else if (arg.startsWith("--kind=")) out.kind = arg.slice("--kind=".length);
    else if (arg.startsWith("--id=")) out.id = arg.slice("--id=".length);
    else if (arg.startsWith("--title=")) out.title = arg.slice("--title=".length);
    else if (arg.startsWith("--problem=")) out.problem = arg.slice("--problem=".length);
    else if (arg.startsWith("--solution=")) out.solution = arg.slice("--solution=".length);
    else if (arg.startsWith("--source=")) out.source = arg.slice("--source=".length);
    else if (arg.startsWith("--status=")) out.status = arg.slice("--status=".length);
    else if (arg.startsWith("--promoted-by=")) out.promotedBy = arg.slice("--promoted-by=".length);
    else if (arg.startsWith("--check-level=")) out.checkLevel = arg.slice("--check-level=".length);
    else if (arg.startsWith("--auto-rule=")) out.autoRule = arg.slice("--auto-rule=".length);
    else if (arg.startsWith("--path=")) out.paths.push(arg.slice("--path=".length));
    else if (arg.startsWith("--tag=")) out.tags.push(arg.slice("--tag=".length));
    else if (arg.startsWith("--check-point=")) out.checkPoints.push(arg.slice("--check-point=".length));
    else fail(`Unknown option: ${arg}`);
  }
  return { repo: resolve(repoArg), options: out };
}

function loadInputFile(inputPath) {
  const abs = resolve(repo, inputPath);
  if (!existsSync(abs)) fail(`Input file not found: ${inputPath}`);
  try {
    const raw = JSON.parse(readFileSync(abs, "utf8"));
    return {
      kind: raw.kind || "",
      id: raw.id || "",
      title: raw.title || "",
      problem: raw.problem || "",
      solution: raw.solution || "",
      source: raw.source || "",
      status: raw.status || "active",
      promotedBy: raw.promoted_by || raw.promotedBy || "ai_auto",
      checkLevel: raw.check_level || raw.checkLevel || "",
      autoRule: raw.auto_rule || raw.autoRule || "",
      createdAt: raw.created_at || raw.createdAt || "",
      paths: Array.isArray(raw.paths) ? raw.paths : [],
      tags: Array.isArray(raw.tags) ? raw.tags : [],
      checkPoints: Array.isArray(raw.check_points) ? raw.check_points : Array.isArray(raw.checkPoints) ? raw.checkPoints : [],
    };
  } catch (error) {
    fail(`Failed to parse input JSON: ${error.message}`);
  }
}

function readLoctekConfig(base) {
  const defaults = {
    adrDir: ".changes/adr",
    pitfallDir: ".changes/qa/knowledge",
  };
  const cfgPath = join(base, ".changes", "config.yml");
  if (!existsSync(cfgPath)) return defaults;
  const text = readFileSync(cfgPath, "utf8");
  const adrMatch = text.match(/^\s*adr_dir:\s*(.+)$/m);
  const pitfallMatch = text.match(/^\s*pitfall_dir:\s*(.+)$/m);
  return {
    adrDir: adrMatch ? stripQuotes(adrMatch[1]) : defaults.adrDir,
    pitfallDir: pitfallMatch ? stripQuotes(pitfallMatch[1]) : defaults.pitfallDir,
  };
}

function nextKnowledgeId(dir, prefix) {
  let max = 0;
  if (existsSync(dir)) {
    const re = new RegExp(`^${prefix}-(\\d+)(?:-|\\.)`, "i");
    for (const name of readdirSync(dir)) {
      const m = name.match(re);
      if (m) max = Math.max(max, Number(m[1]));
    }
  }
  return `${prefix}-${String(max + 1).padStart(3, "0")}`;
}

function listMarkdownFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith(".") || entry.startsWith("_")) continue;
    const p = join(dir, entry);
    const stat = statSync(p);
    if (stat.isDirectory()) out.push(...listMarkdownFiles(p));
    else if (entry.endsWith(".md") && entry.toLowerCase() !== "readme.md") out.push(p);
  }
  return out.sort();
}

function parseFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return null;
  const out = {};
  let currentKey = "";
  for (const line of match[1].split(/\r?\n/)) {
    const listItem = line.match(/^\s+-\s*(.+)$/);
    if (listItem && currentKey) {
      if (!Array.isArray(out[currentKey])) out[currentKey] = [];
      out[currentKey].push(stripQuotes(listItem[1]));
      continue;
    }
    const kv = line.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
    if (!kv) continue;
    currentKey = kv[1];
    const val = kv[2].trim();
    if (val === "[]") out[currentKey] = [];
    else if (val === "") out[currentKey] = [];
    else out[currentKey] = stripQuotes(val);
  }
  return out;
}

function extractSection(text, headings) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  const lines = body.split(/\r?\n/);
  let capturing = false;
  const buf = [];
  for (const line of lines) {
    const h2 = line.match(/^##\s+(.+?)\s*$/);
    if (h2) {
      if (capturing) break;
      if (headings.includes(h2[1].trim())) capturing = true;
      continue;
    }
    if (capturing) buf.push(line);
  }
  return buf.join("\n").trim();
}

function normalizeKind(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (["decision", "adr", "dec"].includes(v)) return "decision";
  if (["pitfall", "knowledge", "pit", "common_issue", "issue"].includes(v)) return "pitfall";
  return "";
}

function normalizeCheckLevel(raw) {
  const v = String(raw || "").trim().toLowerCase();
  return ["work", "commit", "review", "none"].includes(v) ? v : "";
}

function normalizeStatus(raw) {
  const v = String(raw || "").trim().toLowerCase();
  return ["active", "deprecated", "superseded"].includes(v) ? v : "";
}

function normalizePromotedBy(raw) {
  const v = String(raw || "").trim().toLowerCase();
  return ["ai_auto", "user_confirmed"].includes(v) ? v : "";
}

function validateRegex(pattern) {
  try {
    new RegExp(pattern);
  } catch (error) {
    fail(`Invalid --auto-rule regex: ${error.message}`);
  }
}

function stripQuotes(value) {
  const s = String(value || "").trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

function cleanText(value) {
  return String(value || "").trim();
}

function sanitizeSlug(value) {
  return value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-").replace(/^-+|-+$/g, "");
}

function yamlScalar(value) {
  return JSON.stringify(String(value));
}

function todayLocal() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function unique(list) {
  return [...new Set(list)];
}

function relPath(abs) {
  return pathRelative(repo, abs) || basename(abs);
}

function fail(message, details = []) {
  console.error(message);
  for (const item of details) console.error(`- ${item}`);
  process.exit(1);
}
