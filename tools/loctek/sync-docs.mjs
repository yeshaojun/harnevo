#!/usr/bin/env node
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative as pathRelative, resolve } from "node:path";

const { repo, options } = parseArgs(process.argv.slice(2));
const config = readLoctekConfig(repo);
const docsRelDir = normalizeRel(options.dir || config.humanDocsDir);
const docsAbsDir = resolve(repo, docsRelDir);

const goalsPath = join(docsAbsDir, "GOALS.md");
const progressPath = join(docsAbsDir, "PROGRESS.md");
const decisionsPath = join(docsAbsDir, "DECISIONS.md");
const pitfallsPath = join(docsAbsDir, "PITFALLS.md");

const goals = existsSync(goalsPath) ? parseGoals(readFileSync(goalsPath, "utf8")) : [];
const testVerdicts = collectLatestTestVerdicts(repo);
const activeIssues = collectIssues(join(repo, ".changes", "issues"), false, testVerdicts);
const archivedIssues = collectArchivedIssues(join(repo, ".changes", "archive"), testVerdicts);
const directIntents = collectDirectIntents(repo);

const decisions = collectKnowledge(resolve(repo, config.adrDir), "decision");
const pitfalls = collectKnowledge(resolve(repo, config.pitfallDir), "pitfall");

const nextProgress = buildProgressDoc({
  existing: existsSync(progressPath) ? readFileSync(progressPath, "utf8") : "",
  goals,
  activeIssues,
  archivedIssues,
  directIntents,
  docsAbsDir,
});
const nextDecisions = buildHumanKnowledgeDoc({
  title: "项目决策录",
  subtitle: "本文件由 `tools/loctek/sync-docs.mjs` 从 `.changes/adr/` 自动生成，只保留问题与决策方案，不包含过程步骤。",
  emptyText: "暂未沉淀项目级决策。后续在对话、Commit、Merge 或 Work 中产生关键决策时会自动或经确认后汇入。",
  solutionLabel: "决策方案",
  entries: decisions,
  docsAbsDir,
});
const nextPitfalls = buildHumanKnowledgeDoc({
  title: "共性问题与方案手册",
  subtitle: "本文件由 `tools/loctek/sync-docs.mjs` 从 `.changes/qa/knowledge/` 自动生成，只保留问题与解决方案，不包含排查步骤和 AI 检查指令。",
  emptyText: "暂未沉淀共性问题。跨任务容易复发的 Bug 或陷阱沉淀后会自动出现在此手册中。",
  solutionLabel: "解决方案",
  entries: pitfalls,
  docsAbsDir,
});

const targets = [
  { path: progressPath, content: nextProgress },
  { path: decisionsPath, content: nextDecisions },
  { path: pitfallsPath, content: nextPitfalls },
];

if (options.check) {
  const stale = targets.filter((item) => !existsSync(item.path) || readFileSync(item.path, "utf8") !== item.content);
  if (stale.length) {
    console.error("Human docs are out of sync. Run: node tools/loctek/sync-docs.mjs .");
    for (const item of stale) console.error(`- ${relFromRepo(item.path)}`);
    process.exit(1);
  }
  console.log("Human docs are up to date.");
  process.exit(0);
}

mkdirSync(docsAbsDir, { recursive: true });
const updated = [];
for (const item of targets) {
  const prev = existsSync(item.path) ? readFileSync(item.path, "utf8") : null;
  if (prev !== item.content) {
    writeFileSync(item.path, item.content);
    updated.push(relFromRepo(item.path));
  }
}

if (updated.length) {
  console.log(`Synced human docs (${updated.join(", ")})`);
} else {
  console.log(`Human docs already up to date (${docsRelDir})`);
}

function buildProgressDoc({ existing, goals, activeIssues, archivedIssues, directIntents, docsAbsDir }) {
  const manualBlock = extractManualBlock(existing);
  const allIssues = [...activeIssues, ...archivedIssues];
  const goalMap = new Map(goals.map((g) => [g.id, g]));

  const linesOut = [];
  linesOut.push("## 概览");
  linesOut.push("");
  linesOut.push(`- 活跃目标：${goals.filter((g) => g.status === "active").length} / 总目标：${goals.length}`);
  linesOut.push(`- 进行中/待办 Issue：${activeIssues.length} · 已归档完成 Issue：${archivedIssues.length}`);
  linesOut.push(`- 无 Issue 直提进展（性能优化/零散修复等）：${directIntents.length}`);
  linesOut.push("");

  if (goals.length) {
    for (const goal of goals) {
      const gIssues = allIssues.filter((issue) => issue.goals.includes(goal.id));
      const gIntents = directIntents.filter((intent) => intent.goals.includes(goal.id));
      const statusLabel = formatGoalStatus(goal.status);
      linesOut.push(`## [${goal.id}] ${goal.title}（${statusLabel}）`);
      if (goal.objective) linesOut.push(`> ${goal.objective}`);
      linesOut.push("");

      if (!gIssues.length && !gIntents.length) {
        linesOut.push("- 暂无已记录进展。");
        linesOut.push("");
        continue;
      }

      if (gIssues.length) {
        linesOut.push("### 结构化任务（Issue）");
        for (const issue of gIssues) {
          linesOut.push(formatIssueLine(issue, docsAbsDir));
        }
        linesOut.push("");
      }

      if (gIntents.length) {
        linesOut.push("### 直提进展（无 Issue）");
        for (const intent of gIntents.slice(0, 20)) {
          linesOut.push(formatIntentLine(intent, docsAbsDir));
        }
        linesOut.push("");
      }
    }
  }

  const unlinkedIssues = allIssues.filter((issue) => !issue.goals.some((id) => goalMap.has(id)));
  const unlinkedIntents = directIntents.filter((intent) => !intent.goals.some((id) => goalMap.has(id)));

  if (unlinkedIssues.length || unlinkedIntents.length || !goals.length) {
    linesOut.push("## 计划外修复与优化（未关联目标）");
    linesOut.push("");
    if (!unlinkedIssues.length && !unlinkedIntents.length) {
      linesOut.push("- 暂无记录。");
    } else {
      for (const issue of unlinkedIssues) {
        linesOut.push(formatIssueLine(issue, docsAbsDir));
      }
      for (const intent of unlinkedIntents.slice(0, 20)) {
        linesOut.push(formatIntentLine(intent, docsAbsDir));
      }
    }
    linesOut.push("");
  }

  return `# 项目进度

> 本文件由 \`node tools/loctek/sync-docs.mjs .\` 自动汇总，目标定义见 [GOALS.md](./GOALS.md)。

<!-- loctek:manual:start -->
${manualBlock}
<!-- loctek:manual:end -->

<!-- loctek:progress:start -->
${linesOut.join("\n").trim()}
<!-- loctek:progress:end -->
`;
}

function buildHumanKnowledgeDoc({ title, subtitle, emptyText, solutionLabel, entries, docsAbsDir }) {
  const active = entries.filter((e) => e.status === "active");
  const inactive = entries.filter((e) => e.status !== "active");

  const sections = [];
  if (!active.length && !inactive.length) {
    sections.push(emptyText);
  } else {
    for (const entry of active) {
      sections.push(formatKnowledgeEntry(entry, solutionLabel, docsAbsDir));
    }
    if (inactive.length) {
      sections.push("## 已废弃 / 已替代条目");
      for (const entry of inactive) {
        sections.push(formatKnowledgeEntry(entry, solutionLabel, docsAbsDir, true));
      }
    }
  }

  return `# ${title}

> ${subtitle}

${sections.join("\n\n").trim()}
`;
}

function formatKnowledgeEntry(entry, solutionLabel, docsAbsDir, showStatus = false) {
  const statusTag = showStatus ? `（${entry.status}）` : "";
  const link = linkFrom(docsAbsDir, entry.absPath);
  const sourceParts = [];
  if (entry.source && entry.source !== "conversation") sourceParts.push(`\`${entry.source}\``);
  if (entry.createdAt) sourceParts.push(entry.createdAt);
  sourceParts.push(`[原记录](${link})`);

  return [
    `### [${entry.id}] ${entry.title}${statusTag}`,
    `- **问题**：${compactParagraph(entry.problem)}`,
    `- **${solutionLabel}**：${compactParagraph(entry.solution)}`,
    `- **来源**：${sourceParts.join(" · ")}`,
  ].join("\n");
}

function formatIssueLine(issue, docsAbsDir) {
  const link = linkFrom(docsAbsDir, issue.absPath);
  const parts = [`状态: \`${issue.status}\``];
  if (issue.acTotal > 0) parts.push(`AC: ${issue.acDone}/${issue.acTotal}`);
  if (issue.verdict) parts.push(`验收: \`${issue.verdict}\``);
  if (issue.archived) parts.push("已归档");
  return `- [\`${issue.id}\`](${link}) ${issue.title}（${parts.join("，")}）`;
}

function formatIntentLine(intent, docsAbsDir) {
  const link = linkFrom(docsAbsDir, intent.absPath);
  const dateTag = intent.date ? `\`${intent.date}\` ` : "";
  const branchTag = intent.branch ? ` · \`${intent.branch}\`` : "";
  return `- ${dateTag}${intent.summary}（[intent](${link})${branchTag}）`;
}

function parseGoals(text) {
  const goals = [];
  const sections = text.split(/^###\s+/m).slice(1);
  for (const chunk of sections) {
    const first = chunk.split(/\r?\n/)[0]?.trim() || "";
    const m = first.match(/^\[(G-\d+[A-Za-z0-9-]*)\]\s*(.+)$/);
    if (!m) continue;
    const statusMatch = chunk.match(/^\s*-\s*\*\*状态\*\*[：:]\s*([a-zA-Z_-]+)/m);
    const objMatch = chunk.match(/^\s*-\s*\*\*目标\*\*[：:]\s*(.+)$/m);
    goals.push({
      id: m[1].toUpperCase(),
      title: m[2].trim(),
      status: statusMatch ? statusMatch[1].trim().toLowerCase() : "active",
      objective: objMatch ? objMatch[1].trim() : "",
    });
  }
  return goals;
}

function collectIssues(dir, archived, testVerdicts) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const file of listMarkdownFiles(dir)) {
    const text = readFileSync(file, "utf8");
    const fm = parseFrontmatter(text) || {};
    const id = String(fm.id || "").trim().toUpperCase();
    if (!id) continue;
    const title = extractTitle(text) || basename(file, ".md");
    const status = String(fm.status || (archived ? "complete" : "draft")).toLowerCase();
    const goals = normalizeGoalList(fm.goals || fm.goal);
    const acStats = countAcItems(text);
    out.push({
      id,
      title,
      status,
      goals,
      acDone: acStats.done,
      acTotal: acStats.total,
      verdict: testVerdicts.get(id) || "",
      archived,
      absPath: file,
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function collectArchivedIssues(archiveRoot, testVerdicts) {
  if (!existsSync(archiveRoot)) return [];
  const out = [];
  for (const file of walkAllMarkdown(archiveRoot)) {
    if (!normalizeRel(file).includes("/issues/")) continue;
    const text = readFileSync(file, "utf8");
    const fm = parseFrontmatter(text) || {};
    const id = String(fm.id || "").trim().toUpperCase();
    if (!id) continue;
    const title = extractTitle(text) || basename(file, ".md");
    const goals = normalizeGoalList(fm.goals || fm.goal);
    const acStats = countAcItems(text);
    out.push({
      id,
      title,
      status: String(fm.status || "complete").toLowerCase(),
      goals,
      acDone: acStats.done,
      acTotal: acStats.total,
      verdict: testVerdicts.get(id) || "pass",
      archived: true,
      absPath: file,
    });
  }
  const dedup = new Map();
  for (const item of out) dedup.set(item.id, item);
  return [...dedup.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function collectDirectIntents(base) {
  const dirs = [join(base, ".changes", "intents")];
  const archiveRoot = join(base, ".changes", "archive");
  const files = [];
  for (const d of dirs) {
    if (existsSync(d)) files.push(...walkAllMarkdown(d));
  }
  if (existsSync(archiveRoot)) {
    for (const file of walkAllMarkdown(archiveRoot)) {
      if (normalizeRel(file).includes("/intents/")) files.push(file);
    }
  }

  const out = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const fm = parseFrontmatter(text) || {};
    if (String(fm.type || "").toLowerCase() !== "intent") continue;
    const linkedIssues = normalizeList(fm.issues || fm.issue).filter((v) => /^ISSUE-\d+$/i.test(v));
    if (linkedIssues.length > 0) continue; // Already represented by structured issue(s).

    const goals = normalizeGoalList(fm.goals || fm.goal);
    const createdAt = String(fm.created_at || "").trim();
    const date = createdAt ? createdAt.slice(0, 10) : "";
    const summary =
      String(fm.progress_note || "").trim() ||
      String(fm.summary || "").trim() ||
      firstMeaningfulLine(extractSection(text, ["改了什么", "为什么改"])) ||
      basename(file, ".md");
    out.push({
      date,
      createdAt,
      branch: String(fm.branch || "").trim(),
      goals,
      summary: compactParagraph(summary),
      absPath: file,
    });
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function collectLatestTestVerdicts(base) {
  const map = new Map();
  const dir = join(base, ".changes", "test-reports");
  if (!existsSync(dir)) return map;
  const files = listMarkdownFiles(dir)
    .map((path) => ({ path, mtime: statSync(path).mtimeMs }))
    .sort((a, b) => a.mtime - b.mtime);
  for (const item of files) {
    const fm = parseFrontmatter(readFileSync(item.path, "utf8")) || {};
    const issueId = String(fm.issue || "").trim().toUpperCase();
    const verdict = String(fm.verdict || "").trim().toLowerCase();
    if (issueId && verdict) map.set(issueId, verdict);
  }
  return map;
}

function collectKnowledge(dir, defaultKind) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const file of listMarkdownFiles(dir)) {
    const text = readFileSync(file, "utf8");
    const fm = parseFrontmatter(text) || {};
    const problem = extractSection(text, ["问题", "背景与问题", "Problem"]);
    const solution = extractSection(text, ["解决方案", "决策方案", "方案", "Solution", "Decision"]);
    if (!problem && !solution) continue;
    const prefix = defaultKind === "decision" ? "DEC" : "PIT";
    out.push({
      id: String(fm.id || inferId(basename(file), prefix)).toUpperCase(),
      status: String(fm.status || "active").toLowerCase(),
      source: String(fm.source || "").trim(),
      createdAt: String(fm.created_at || "").trim().slice(0, 10),
      title: extractTitle(text) || basename(file, ".md"),
      problem: problem || "（未填写问题描述）",
      solution: solution || "（未填写方案说明）",
      absPath: file,
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function extractManualBlock(existing) {
  const m = existing.match(/<!--\s*loctek:manual:start\s*-->\r?\n([\s\S]*?)\r?\n<!--\s*loctek:manual:end\s*-->/);
  if (m) return m[1];
  return "> 如需补充阶段备注或风险提示，可写在此区域内（自动同步不会覆盖）。";
}

function countAcItems(text) {
  const matches = text.match(/^\s*-\s*\[(x|X| )\]\s*AC-\d+/gm) || [];
  let done = 0;
  for (const item of matches) {
    if (/^\s*-\s*\[[xX]\]/.test(item)) done += 1;
  }
  return { done, total: matches.length };
}

function formatGoalStatus(status) {
  if (status === "completed" || status === "done") return "已完成";
  if (status === "paused") return "已暂停";
  return "进行中";
}

function readLoctekConfig(base) {
  const defaults = {
    humanDocsDir: "docs/project",
    adrDir: ".changes/adr",
    pitfallDir: ".changes/qa/knowledge",
  };
  const cfgPath = join(base, ".changes", "config.yml");
  if (!existsSync(cfgPath)) return defaults;
  const text = readFileSync(cfgPath, "utf8");
  const humanBlock = readYamlSection(text, "human_docs");
  const dirMatch = humanBlock.match(/^\s*directory:\s*(.+)$/m);
  const adrMatch = text.match(/^\s*adr_dir:\s*(.+)$/m);
  const pitfallMatch = text.match(/^\s*pitfall_dir:\s*(.+)$/m);
  return {
    humanDocsDir: dirMatch ? stripQuotes(dirMatch[1]) : defaults.humanDocsDir,
    adrDir: adrMatch ? stripQuotes(adrMatch[1]) : defaults.adrDir,
    pitfallDir: pitfallMatch ? stripQuotes(pitfallMatch[1]) : defaults.pitfallDir,
  };
}

function readYamlSection(text, sectionName) {
  const out = [];
  let active = false;
  for (const line of text.split(/\r?\n/)) {
    if (!active) {
      if (line.trimEnd() === `${sectionName}:`) active = true;
      continue;
    }
    if (/^\S/.test(line)) break;
    out.push(line);
  }
  return out.join("\n");
}

function parseArgs(rawArgs) {
  let repoArg = process.cwd();
  let args = rawArgs;
  if (rawArgs[0] && !rawArgs[0].startsWith("--")) {
    repoArg = rawArgs[0];
    args = rawArgs.slice(1);
  }
  const out = { check: false, dir: "" };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--check") out.check = true;
    else if (arg === "--dir") out.dir = args[++i] || "";
    else if (arg.startsWith("--dir=")) out.dir = arg.slice("--dir=".length);
  }
  return { repo: resolve(repoArg), options: out };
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

function walkAllMarkdown(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry.startsWith(".")) continue;
    const p = join(dir, entry);
    const stat = statSync(p);
    if (stat.isDirectory()) out.push(...walkAllMarkdown(p));
    else if (entry.endsWith(".md") && entry.toLowerCase() !== "index.md") out.push(p);
  }
  return out;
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
    if (val === "[]" || val === "") out[currentKey] = [];
    else out[currentKey] = stripQuotes(val);
  }
  return out;
}

function extractTitle(text) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  const m = body.match(/^#\s+(.+?)\s*$/m);
  return m ? m[1].trim() : "";
}

function extractSection(text, headings) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  const allLines = body.split(/\r?\n/);
  let capturing = false;
  const buf = [];
  for (const line of allLines) {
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

function firstMeaningfulLine(text) {
  for (const line of String(text || "").split(/\r?\n/)) {
    const trimmed = line.replace(/^[-*]\s*/, "").trim();
    if (!trimmed || trimmed.startsWith("```") || trimmed.startsWith("见下方")) continue;
    return trimmed;
  }
  return "";
}

function compactParagraph(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
}

function normalizeList(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
  if (!value) return [];
  return String(value)
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

function normalizeGoalList(value) {
  return normalizeList(value)
    .map((v) => v.toUpperCase())
    .filter((v) => /^G-\d+[A-Z0-9-]*$/.test(v));
}

function inferId(name, prefix) {
  const m = name.match(new RegExp(`(${prefix}-\\d+)`, "i"));
  return m ? m[1].toUpperCase() : name.replace(/\.md$/i, "").toUpperCase();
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

function linkFrom(fromDir, toAbs) {
  return normalizeRel(pathRelative(fromDir, toAbs));
}

function relFromRepo(abs) {
  return normalizeRel(pathRelative(repo, abs));
}

function normalizeRel(p) {
  return String(p || "").replace(/\\/g, "/");
}
