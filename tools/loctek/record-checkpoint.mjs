#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative as pathRelative, resolve } from "node:path";

const { repo, options } = parseArgs(process.argv.slice(2));

if (options.check) {
  runCheck();
  process.exit(0);
}

const payload = options.input ? loadInputFile(options.input) : options;
const config = readLoctekConfig(repo);
const targetDir = resolve(repo, config.checkpointsDir);
mkdirSync(targetDir, { recursive: true });
mkdirSync(join(targetDir, "baselines"), { recursive: true });

const requestedId = payload.id ? String(payload.id).trim().toUpperCase() : "";
const existingFile = requestedId ? findCheckpointById(targetDir, requestedId) : "";
const isUpdateMode = Boolean(
  options.update
    || options.overwrite
    || (existingFile && (
      options.addChecks.length
      || options.removeChecks.length
      || options.addPaths.length
      || options.addBaselines.length
      || options.hasStatus
      || options.supersededBy
    ))
);

if (isUpdateMode) {
  if (!requestedId) fail("Update mode requires --id CHK-NNN.");
  if (!existingFile) fail(`Checkpoint ${requestedId} not found in ${relPath(targetDir)}.`);
  const existing = parseExistingCheckpoint(existingFile);

  const feature = cleanText(payload.feature || payload.title) || existing.feature;
  const originRaw = options.hasOrigin ? payload.origin : (payload.origin && options.input ? payload.origin : existing.origin);
  const origin = normalizeOrigin(originRaw || "feature");
  if (!origin) fail("Invalid --origin. Use feature or recurring-bug.");

  const triggerRaw = options.hasTrigger ? payload.trigger : (payload.trigger && options.input ? payload.trigger : existing.trigger);
  const trigger = normalizeTrigger(triggerRaw || "pr");
  if (!trigger) fail("Invalid --trigger. Use commit, pr, or release.");

  const statusRaw = options.hasStatus ? payload.status : (payload.status && options.input ? payload.status : existing.status);
  const status = normalizeStatus(statusRaw || "active");
  if (!status) fail("Invalid --status. Use active, deprecated, or superseded.");

  const owner = cleanText(payload.owner) || existing.owner || "unknown";
  const createdAt = cleanText(payload.createdAt) || existing.createdAt || todayLocal();
  const updatedAt = cleanText(payload.updatedAt) || todayLocal();
  const entryUrl = options.hasEntryUrl ? cleanText(payload.entryUrl) : (payload.entryUrl && options.input ? cleanText(payload.entryUrl) : existing.entryUrl);
  const specFile = options.hasSpecFile ? cleanText(payload.specFile) : (payload.specFile && options.input ? cleanText(payload.specFile) : existing.specFile);
  const source = cleanText(payload.source) || existing.source || "developer-verified";
  const supersededBy = cleanText(payload.supersededBy || options.supersededBy) || existing.supersededBy || "";

  let paths = payload.paths.length ? unique(payload.paths.map(cleanText)) : [...existing.paths];
  if (options.addPaths.length) paths = unique([...paths, ...options.addPaths.map(cleanText)]);

  let tags = payload.tags.length ? unique(payload.tags.map(cleanText)) : [...existing.tags];
  let baselines = payload.baselines.length ? unique(payload.baselines.map(cleanText)) : [...existing.baselines];
  if (options.addBaselines.length) baselines = unique([...baselines, ...options.addBaselines.map(cleanText)]);

  let checks = payload.checks.length ? unique(payload.checks.map(cleanText)) : [...existing.checks];
  if (options.removeChecks.length) {
    checks = removeMatchingChecks(checks, options.removeChecks);
  }
  if (options.addChecks.length) {
    checks = unique([...checks, ...options.addChecks.map(cleanText)]);
  }
  if (!checks.length) {
    fail("Checkpoint must retain at least one check item.");
  }

  const preconditions = cleanText(payload.preconditions) || existing.preconditions;
  const visualNote = cleanText(payload.visualNote) || existing.visualNote;

  const markdown = buildMarkdown({
    id: requestedId,
    feature,
    origin,
    owner,
    status,
    supersededBy,
    createdAt,
    updatedAt,
    trigger,
    entryUrl,
    specFile,
    source,
    paths,
    tags,
    baselines,
    preconditions,
    checks,
    visualNote,
  });

  writeFileSync(existingFile, markdown);
  console.log(`Updated ${relPath(existingFile)} (${requestedId}, status=${status})`);
  process.exit(0);
}

const feature = cleanText(payload.feature || payload.title);
if (!feature) fail("Missing --feature (or --title).");

const origin = normalizeOrigin(payload.origin || "feature");
if (!origin) fail("Invalid --origin. Use feature or recurring-bug.");

const trigger = normalizeTrigger(payload.trigger || "pr");
if (!trigger) fail("Invalid --trigger. Use commit, pr, or release.");

const status = normalizeStatus(payload.status || "active");
if (!status) fail("Invalid --status. Use active, deprecated, or superseded.");

const id = requestedId || nextCheckpointId(targetDir);
if (existingFile) {
  fail(`Checkpoint ${id} already exists: ${relPath(existingFile)}. Pass --update to edit in place.`);
}
const slug = sanitizeSlug(feature).slice(0, 56) || "checkpoint";
const filePath = join(targetDir, `${id.toLowerCase()}-${slug}.md`);
if (existsSync(filePath)) {
  fail(`Checkpoint already exists: ${relPath(filePath)}. Pass --update to edit in place.`);
}

const paths = unique([...(payload.paths || []), ...options.addPaths].map(cleanText));
const tags = unique((payload.tags || []).map(cleanText));
const baselines = unique([...(payload.baselines || []), ...options.addBaselines].map(cleanText));
const checks = unique([...(payload.checks || []), ...options.addChecks].map(cleanText));
if (!checks.length) {
  fail("Provide at least one --check-item (e.g. '[API] GET /api/orders returns 200 with total').");
}

const markdown = buildMarkdown({
  id,
  feature,
  origin,
  owner: cleanText(payload.owner) || "unknown",
  status,
  supersededBy: cleanText(payload.supersededBy || options.supersededBy),
  createdAt: cleanText(payload.createdAt) || todayLocal(),
  updatedAt: cleanText(payload.updatedAt) || "",
  trigger,
  entryUrl: cleanText(payload.entryUrl),
  specFile: cleanText(payload.specFile),
  source: cleanText(payload.source) || "developer-verified",
  paths,
  tags,
  baselines,
  preconditions: cleanText(payload.preconditions),
  checks,
  visualNote: cleanText(payload.visualNote),
});

writeFileSync(filePath, markdown);
console.log(`Created ${relPath(filePath)} (${id})`);

function runCheck() {
  const cfg = readLoctekConfig(repo);
  const abs = resolve(repo, cfg.checkpointsDir);
  if (!existsSync(abs)) {
    console.log("Validated 0 feature checkpoint(s).");
    return;
  }
  const errors = [];
  let checked = 0;
  for (const file of listMarkdownFiles(abs)) {
    const text = readFileSync(file, "utf8");
    const fm = parseFrontmatter(text);
    if (!fm || String(fm.type || "").toLowerCase() !== "feature-checkpoint") continue;
    checked += 1;
    const rel = relPath(file);
    if (!fm.id) errors.push(`${rel}: missing frontmatter id`);
    if (!fm.feature) errors.push(`${rel}: missing frontmatter feature`);
    if (fm.status && !["active", "deprecated", "superseded"].includes(String(fm.status).toLowerCase())) {
      errors.push(`${rel}: invalid status (${fm.status})`);
    }
    if (fm.trigger && !["commit", "pr", "release"].includes(String(fm.trigger).toLowerCase())) {
      errors.push(`${rel}: invalid trigger (${fm.trigger})`);
    }
    const checksSec = extractSection(text, ["检查点明细", "必须保住的细节", "Checkpoints"]);
    if (!checksSec) errors.push(`${rel}: missing non-empty "## 检查点明细" section`);
  }
  if (errors.length) {
    fail("Feature checkpoint validation failed:", errors);
  }
  console.log(`Validated ${checked} feature checkpoint(s).`);
}

function findCheckpointById(dir, id) {
  if (!existsSync(dir)) return "";
  const prefix = `${id.toLowerCase()}-`;
  const exact = `${id.toLowerCase()}.md`;
  for (const file of listMarkdownFiles(dir)) {
    const name = basename(file).toLowerCase();
    if (name === exact || name.startsWith(prefix)) return file;
    const fm = parseFrontmatter(readFileSync(file, "utf8"));
    if (fm && String(fm.id || "").trim().toUpperCase() === id) return file;
  }
  return "";
}

function parseExistingCheckpoint(file) {
  const text = readFileSync(file, "utf8");
  const fm = parseFrontmatter(text) || {};
  const checksRaw = extractSection(text, ["检查点明细", "必须保住的细节", "Checkpoints"]);
  const checks = checksRaw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^(?:\d+\.|[-*•])\s*/, "").trim())
    .filter(Boolean);

  return {
    id: String(fm.id || "").trim().toUpperCase(),
    feature: String(fm.feature || "").trim(),
    origin: String(fm.origin || "feature").trim(),
    owner: String(fm.owner || "unknown").trim(),
    status: String(fm.status || "active").trim(),
    supersededBy: String(fm.superseded_by || "").trim(),
    createdAt: String(fm.created_at || "").trim(),
    trigger: String(fm.trigger || "pr").trim(),
    entryUrl: String(fm.entry_url || "").trim(),
    specFile: String(fm.spec_file || "").trim(),
    source: String(fm.source || "developer-verified").trim(),
    paths: Array.isArray(fm.paths) ? fm.paths : [],
    tags: Array.isArray(fm.tags) ? fm.tags : [],
    baselines: Array.isArray(fm.baselines) ? fm.baselines : [],
    preconditions: extractSection(text, ["验收入口与前置条件", "前置条件", "Preconditions"]),
    checks,
    visualNote: extractSection(text, ["截图与视觉核对说明", "视觉核对说明", "Visual Notes"]),
  };
}

function removeMatchingChecks(checks, removals) {
  return checks.filter((item, idx) => {
    for (const rem of removals) {
      const q = cleanText(rem);
      if (!q) continue;
      if (/^\d+$/.test(q) && Number(q) === idx + 1) return false;
      if (item.toLowerCase().includes(q.toLowerCase())) return false;
    }
    return true;
  });
}

function buildMarkdown(data) {
  const fm = [
    "---",
    "type: feature-checkpoint",
    `id: ${data.id}`,
    `feature: ${yamlScalar(data.feature)}`,
    `origin: ${data.origin}`,
    `owner: ${yamlScalar(data.owner)}`,
    `status: ${data.status}`,
  ];
  if (data.supersededBy) fm.push(`superseded_by: ${yamlScalar(data.supersededBy)}`);
  fm.push(`created_at: ${data.createdAt}`);
  if (data.updatedAt) fm.push(`updated_at: ${data.updatedAt}`);
  fm.push(`trigger: ${data.trigger}`);
  fm.push(`source: ${yamlScalar(data.source)}`);
  if (data.entryUrl) fm.push(`entry_url: ${yamlScalar(data.entryUrl)}`);
  if (data.specFile) fm.push(`spec_file: ${yamlScalar(data.specFile)}`);
  appendYamlList(fm, "paths", data.paths);
  appendYamlList(fm, "tags", data.tags);
  appendYamlList(fm, "baselines", data.baselines);
  fm.push("---");

  const preconditions = data.preconditions
    || (data.entryUrl ? `- 入口：\`${data.entryUrl}\`\n- 测试账号/数据：使用授权测试环境或本地固定夹具。` : "- 使用授权测试环境或本地固定测试夹具。");

  const formattedChecks = data.checks
    .map((line, index) => `${index + 1}. ${line.replace(/^\d+\.\s*|^[-*]\s*/, "")}`)
    .join("\n");

  const visualNote = data.visualNote
    || (data.baselines.length
      ? "对照基准截图仅核对布局结构、关键字段展示与防遮挡/防溢出，忽略动态数字与时间戳差异。"
      : "字段与数据以 DOM/API 确定性断言为主；若涉及复杂页面排版或防遮挡，可补充基准截图至 `.changes/qa/checkpoints/baselines/`。");

  return `${fm.join("\n")}

# [${data.id}] ${data.feature}

## 验收入口与前置条件

${preconditions}

## 检查点明细

${formattedChecks}

## 截图与视觉核对说明

${visualNote}
`;
}

function appendYamlList(lines, key, values) {
  if (!values.length) {
    lines.push(`${key}: []`);
    return;
  }
  lines.push(`${key}:`);
  for (const v of values) lines.push(`  - ${yamlScalar(v)}`);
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
    update: false,
    overwrite: false,
    input: "",
    id: "",
    feature: "",
    title: "",
    origin: "feature",
    hasOrigin: false,
    owner: "",
    status: "active",
    hasStatus: false,
    supersededBy: "",
    trigger: "pr",
    hasTrigger: false,
    entryUrl: "",
    hasEntryUrl: false,
    specFile: "",
    hasSpecFile: false,
    source: "",
    createdAt: "",
    updatedAt: "",
    preconditions: "",
    visualNote: "",
    paths: [],
    addPaths: [],
    tags: [],
    baselines: [],
    addBaselines: [],
    checks: [],
    addChecks: [],
    removeChecks: [],
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--check") out.check = true;
    else if (arg === "--update") out.update = true;
    else if (arg === "--overwrite") out.overwrite = true;
    else if (arg === "--input") out.input = args[++i] || "";
    else if (arg === "--id") out.id = args[++i] || "";
    else if (arg === "--feature") out.feature = args[++i] || "";
    else if (arg === "--title") out.title = args[++i] || "";
    else if (arg === "--origin") { out.origin = args[++i] || ""; out.hasOrigin = true; }
    else if (arg === "--owner") out.owner = args[++i] || "";
    else if (arg === "--status") { out.status = args[++i] || ""; out.hasStatus = true; }
    else if (arg === "--superseded-by") out.supersededBy = args[++i] || "";
    else if (arg === "--trigger") { out.trigger = args[++i] || ""; out.hasTrigger = true; }
    else if (arg === "--entry-url") { out.entryUrl = args[++i] || ""; out.hasEntryUrl = true; }
    else if (arg === "--spec-file") { out.specFile = args[++i] || ""; out.hasSpecFile = true; }
    else if (arg === "--source") out.source = args[++i] || "";
    else if (arg === "--created-at") out.createdAt = args[++i] || "";
    else if (arg === "--updated-at") out.updatedAt = args[++i] || "";
    else if (arg === "--preconditions") out.preconditions = args[++i] || "";
    else if (arg === "--visual-note") out.visualNote = args[++i] || "";
    else if (arg === "--path") out.paths.push(args[++i] || "");
    else if (arg === "--add-path") out.addPaths.push(args[++i] || "");
    else if (arg === "--tag") out.tags.push(args[++i] || "");
    else if (arg === "--baseline") out.baselines.push(args[++i] || "");
    else if (arg === "--add-baseline") out.addBaselines.push(args[++i] || "");
    else if (arg === "--check-item") out.checks.push(args[++i] || "");
    else if (arg === "--add-check") out.addChecks.push(args[++i] || "");
    else if (arg === "--remove-check") out.removeChecks.push(args[++i] || "");
    else if (arg.startsWith("--id=")) out.id = arg.slice("--id=".length);
    else if (arg.startsWith("--feature=")) out.feature = arg.slice("--feature=".length);
    else if (arg.startsWith("--origin=")) { out.origin = arg.slice("--origin=".length); out.hasOrigin = true; }
    else if (arg.startsWith("--owner=")) out.owner = arg.slice("--owner=".length);
    else if (arg.startsWith("--status=")) { out.status = arg.slice("--status=".length); out.hasStatus = true; }
    else if (arg.startsWith("--superseded-by=")) out.supersededBy = arg.slice("--superseded-by=".length);
    else if (arg.startsWith("--trigger=")) { out.trigger = arg.slice("--trigger=".length); out.hasTrigger = true; }
    else if (arg.startsWith("--entry-url=")) { out.entryUrl = arg.slice("--entry-url=".length); out.hasEntryUrl = true; }
    else if (arg.startsWith("--spec-file=")) { out.specFile = arg.slice("--spec-file=".length); out.hasSpecFile = true; }
    else if (arg.startsWith("--path=")) out.paths.push(arg.slice("--path=".length));
    else if (arg.startsWith("--add-path=")) out.addPaths.push(arg.slice("--add-path=".length));
    else if (arg.startsWith("--tag=")) out.tags.push(arg.slice("--tag=".length));
    else if (arg.startsWith("--baseline=")) out.baselines.push(arg.slice("--baseline=".length));
    else if (arg.startsWith("--add-baseline=")) out.addBaselines.push(arg.slice("--add-baseline=".length));
    else if (arg.startsWith("--check-item=")) out.checks.push(arg.slice("--check-item=".length));
    else if (arg.startsWith("--add-check=")) out.addChecks.push(arg.slice("--add-check=".length));
    else if (arg.startsWith("--remove-check=")) out.removeChecks.push(arg.slice("--remove-check=".length));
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
      id: raw.id || "",
      feature: raw.feature || raw.title || "",
      origin: raw.origin || "",
      owner: raw.owner || "",
      status: raw.status || "",
      supersededBy: raw.superseded_by || raw.supersededBy || "",
      trigger: raw.trigger || "",
      entryUrl: raw.entry_url || raw.entryUrl || "",
      specFile: raw.spec_file || raw.specFile || "",
      source: raw.source || "",
      createdAt: raw.created_at || raw.createdAt || "",
      updatedAt: raw.updated_at || raw.updatedAt || "",
      preconditions: raw.preconditions || "",
      visualNote: raw.visual_note || raw.visualNote || "",
      paths: Array.isArray(raw.paths) ? raw.paths : [],
      tags: Array.isArray(raw.tags) ? raw.tags : [],
      baselines: Array.isArray(raw.baselines) ? raw.baselines : [],
      checks: Array.isArray(raw.checks) ? raw.checks : [],
    };
  } catch (error) {
    fail(`Failed to parse input JSON: ${error.message}`);
  }
}

function readLoctekConfig(base) {
  const defaults = { checkpointsDir: ".changes/qa/checkpoints" };
  const cfgPath = join(base, ".changes", "config.yml");
  if (!existsSync(cfgPath)) return defaults;
  const text = readFileSync(cfgPath, "utf8");
  const m = text.match(/^\s*checkpoints:\s*(.+)$/m);
  return { checkpointsDir: m ? stripQuotes(m[1]) : defaults.checkpointsDir };
}

function nextCheckpointId(dir) {
  let max = 0;
  if (existsSync(dir)) {
    const re = /^chk-(\d+)(?:-|\.)/i;
    for (const name of readdirSync(dir)) {
      const m = name.match(re);
      if (m) max = Math.max(max, Number(m[1]));
    }
  }
  return `CHK-${String(max + 1).padStart(3, "0")}`;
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
  let key = "";
  for (const line of match[1].split(/\r?\n/)) {
    const li = line.match(/^\s+-\s*(.+)$/);
    if (li && key) {
      if (!Array.isArray(out[key])) out[key] = [];
      out[key].push(stripQuotes(li[1]));
      continue;
    }
    const kv = line.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
    if (!kv) continue;
    key = kv[1];
    const v = kv[2].trim();
    out[key] = v === "[]" || v === "" ? [] : stripQuotes(v);
  }
  return out;
}

function extractSection(text, headings) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  let capturing = false;
  const buf = [];
  for (const line of body.split(/\r?\n/)) {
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

function normalizeOrigin(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (["feature", "recurring-bug", "recurring_bug", "bug"].includes(v)) {
    return v === "feature" ? "feature" : "recurring-bug";
  }
  return "";
}

function normalizeTrigger(raw) {
  const v = String(raw || "").trim().toLowerCase();
  return ["commit", "pr", "release"].includes(v) ? v : "";
}

function normalizeStatus(raw) {
  const v = String(raw || "").trim().toLowerCase();
  return ["active", "deprecated", "superseded"].includes(v) ? v : "";
}

function stripQuotes(value) {
  const s = String(value || "").trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  return s;
}

function cleanText(v) { return String(v || "").trim(); }
function sanitizeSlug(v) { return v.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-").replace(/^-+|-+$/g, ""); }
function yamlScalar(v) { return JSON.stringify(String(v)); }
function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function unique(arr) { return [...new Set(arr.filter(Boolean))]; }
function relPath(abs) { return pathRelative(repo, abs) || basename(abs); }
function fail(message, details = []) {
  console.error(message);
  for (const item of details) console.error(`- ${item}`);
  process.exit(1);
}
