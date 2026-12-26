#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative as pathRelative, resolve } from "node:path";

const { repo, options } = parseArgs(process.argv.slice(2));
const config = readLoctekConfig(repo);

const targetFiles = resolveTargetFiles(options);
const records = loadKnowledgeRecords(repo, config);
const matched = records.filter((rec) => {
  if (rec.status !== "active") return false;
  if (!matchesLevel(rec, options.level)) return false;
  return matchesFiles(rec, targetFiles);
});

const checkpoints = loadFeatureCheckpoints(repo, config);
const matchedCheckpoints = checkpoints.filter((chk) => {
  if (chk.status !== "active") return false;
  return matchesFiles(chk, targetFiles);
});

const autoRuleHits = options.staged ? evaluateAutoRules(matched, targetFiles) : [];

if (options.json) {
  console.log(
    JSON.stringify(
      {
        files: targetFiles,
        level: options.level,
        matched: matched.map((rec) => ({
          id: rec.id,
          kind: rec.kind,
          title: rec.title,
          check_level: rec.checkLevel,
          paths: rec.paths,
          tags: rec.tags,
          auto_rule: rec.autoRule || "",
          problem: rec.problem,
          solution: rec.solution,
          check_points: rec.checkPoints,
          file: rec.rel,
        })),
        matched_checkpoints: matchedCheckpoints.map((chk) => ({
          id: chk.id,
          feature: chk.feature,
          origin: chk.origin,
          owner: chk.owner,
          trigger: chk.trigger,
          entry_url: chk.entryUrl,
          spec_file: chk.specFile,
          paths: chk.paths,
          baselines: chk.baselines,
          checks: chk.checks,
          file: chk.rel,
        })),
        auto_rule_hits: autoRuleHits,
      },
      null,
      2,
    ),
  );
} else {
  printHumanReport({ targetFiles, matched, matchedCheckpoints, autoRuleHits, level: options.level });
}

if (options.failOnHit && autoRuleHits.length > 0) {
  process.exit(2);
}

function printHumanReport({ targetFiles, matched, matchedCheckpoints, autoRuleHits, level }) {
  console.log(`Loctek Check Matcher (level=${level}, files=${targetFiles.length})`);
  if (!matched.length && !matchedCheckpoints.length) {
    console.log("- No matching knowledge checks or feature checkpoints.");
    return;
  }
  if (matched.length) {
    console.log(`Matched ${matched.length} knowledge check(s):`);
    for (const rec of matched) {
      console.log(`\n[${rec.id}] ${rec.title} (${rec.checkLevel}) — ${rec.rel}`);
      if (rec.problem) console.log(`  问题: ${firstLine(rec.problem)}`);
      if (rec.solution) console.log(`  方案: ${firstLine(rec.solution)}`);
      if (rec.checkPoints.length) {
        for (const cp of rec.checkPoints) console.log(`  检查点: ${cp}`);
      }
    }
  }
  if (matchedCheckpoints.length) {
    console.log(`\nMatched ${matchedCheckpoints.length} feature checkpoint(s) (保护已有功能细节不被误改):`);
    for (const chk of matchedCheckpoints) {
      console.log(`\n[${chk.id}] ${chk.feature} (owner=${chk.owner}, origin=${chk.origin}, trigger=${chk.trigger}) — ${chk.rel}`);
      if (chk.entryUrl) console.log(`  入口: ${chk.entryUrl}`);
      if (chk.specFile) console.log(`  回归脚本: ${chk.specFile}`);
      for (const item of chk.checks.slice(0, 6)) console.log(`  • ${item}`);
      if (chk.baselines.length) console.log(`  基准截图: ${chk.baselines.join(", ")}`);
    }
  }
  if (autoRuleHits.length) {
    console.log(`\nAuto-rule alerts (${autoRuleHits.length}):`);
    for (const hit of autoRuleHits) {
      console.log(`- [${hit.id}] ${hit.file}: ${hit.line}`);
      if (hit.solution) console.log(`  建议: ${firstLine(hit.solution)}`);
    }
  }
}

function evaluateAutoRules(matchedRecords, files) {
  const hits = [];
  const withRules = matchedRecords.filter((rec) => rec.autoRule);
  if (!withRules.length || !files.length) return hits;

  for (const file of files) {
    const applicable = withRules.filter((rec) => matchesFileList(rec, [file]));
    if (!applicable.length) continue;
    const diff = gitOutput(["diff", "--cached", "-U0", "--", file]);
    if (!diff) continue;
    const addedLines = diff
      .split(/\r?\n/)
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
      .map((line) => line.slice(1));

    for (const rec of applicable) {
      let regex;
      try {
        regex = new RegExp(rec.autoRule);
      } catch {
        continue;
      }
      for (const added of addedLines) {
        if (regex.test(added)) {
          hits.push({
            id: rec.id,
            title: rec.title,
            file,
            line: added.trim().slice(0, 160),
            rule: rec.autoRule,
            solution: rec.solution,
          });
          break;
        }
      }
    }
  }
  return hits;
}

function resolveTargetFiles(opts) {
  if (opts.files.length) return unique(opts.files.map(normalizeRel));
  if (opts.staged) {
    const staged = gitOutput(["diff", "--cached", "--name-only", "--diff-filter=ACMR"]);
    return unique(lines(staged).map(normalizeRel));
  }
  const changed = [
    ...lines(gitOutput(["diff", "--name-only", "--diff-filter=ACMR"])),
    ...lines(gitOutput(["diff", "--cached", "--name-only", "--diff-filter=ACMR"])),
    ...lines(gitOutput(["ls-files", "--others", "--exclude-standard"])),
  ];
  return unique(changed.map(normalizeRel));
}

function loadKnowledgeRecords(base, cfg) {
  const dirs = [
    { rel: cfg.adrDir, defaultKind: "decision" },
    { rel: cfg.pitfallDir, defaultKind: "pitfall" },
  ];
  const out = [];
  for (const dir of dirs) {
    const abs = resolve(base, dir.rel);
    if (!existsSync(abs)) continue;
    for (const file of listMarkdownFiles(abs)) {
      const text = readFileSync(file, "utf8");
      const fm = parseFrontmatter(text) || {};
      const rel = normalizeRel(pathRelative(base, file));
      const title = extractTitle(text) || rel;
      const problem = extractSection(text, ["问题", "背景与问题", "Problem"]);
      const solution = extractSection(text, ["解决方案", "决策方案", "方案", "Solution", "Decision"]);
      const checkSection = extractSection(text, ["AI 检查点", "检查点", "检查方式", "Check Points"]);
      const checkPoints = checkSection
        ? checkSection
            .split(/\r?\n/)
            .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
            .filter(Boolean)
        : [];
      out.push({
        id: String(fm.id || "").trim() || inferIdFromName(rel),
        kind: String(fm.kind || dir.defaultKind).toLowerCase(),
        status: String(fm.status || "active").toLowerCase(),
        checkLevel: String(fm.check_level || (dir.defaultKind === "pitfall" ? "commit" : "work")).toLowerCase(),
        paths: Array.isArray(fm.paths) ? fm.paths : fm.paths ? [String(fm.paths)] : [],
        tags: Array.isArray(fm.tags) ? fm.tags : fm.tags ? [String(fm.tags)] : [],
        autoRule: String(fm.auto_rule || "").trim(),
        title,
        problem,
        solution,
        checkPoints,
        rel,
      });
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function matchesLevel(rec, level) {
  if (rec.checkLevel === "none") return false;
  if (level === "all") return true;
  if (level === "commit") return rec.checkLevel === "commit" || Boolean(rec.autoRule);
  if (level === "review") return rec.checkLevel === "review" || rec.checkLevel === "commit";
  if (level === "work") return ["work", "commit", "review"].includes(rec.checkLevel);
  return true;
}

function matchesFiles(rec, files) {
  if (!files.length) return false;
  return matchesFileList(rec, files);
}

function matchesFileList(rec, files) {
  if (rec.paths.length) {
    return files.some((file) => rec.paths.some((pattern) => matchGlob(file, pattern)));
  }
  if (rec.tags.length) {
    return files.some((file) => {
      const lower = file.toLowerCase();
      return rec.tags.some((tag) => lower.includes(String(tag).toLowerCase()));
    });
  }
  return false;
}

function matchGlob(file, pattern) {
  const normFile = normalizeRel(file);
  const normPat = normalizeRel(pattern);
  if (normPat === "*" || normPat === "**" || normPat === "**/*") return true;
  if (normFile === normPat || normFile.startsWith(`${normPat}/`)) return true;
  let regexStr = "";
  for (let i = 0; i < normPat.length; i += 1) {
    const ch = normPat[i];
    if (ch === "*" && normPat[i + 1] === "*") {
      if (normPat[i + 2] === "/") {
        regexStr += "(?:.*/)?";
        i += 2;
      } else {
        regexStr += ".*";
        i += 1;
      }
    } else if (ch === "*") {
      regexStr += "[^/]*";
    } else if (ch === "?") {
      regexStr += "[^/]";
    } else {
      regexStr += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${regexStr}$`).test(normFile);
}

function loadFeatureCheckpoints(base, cfg) {
  const abs = resolve(base, cfg.checkpointsDir);
  if (!existsSync(abs)) return [];
  const out = [];
  for (const file of listMarkdownFiles(abs)) {
    const text = readFileSync(file, "utf8");
    const fm = parseFrontmatter(text) || {};
    if (fm.type && String(fm.type).toLowerCase() !== "feature-checkpoint") continue;
    const rel = normalizeRel(pathRelative(base, file));
    const checkSec = extractSection(text, ["检查点明细", "必须保住的细节", "Checkpoints"]);
    const checks = checkSec
      ? checkSec
          .split(/\r?\n/)
          .map((line) => line.replace(/^\s*(?:\d+\.|[-*])\s*/, "").trim())
          .filter(Boolean)
      : [];
    out.push({
      id: String(fm.id || "").trim() || inferIdFromName(rel),
      feature: String(fm.feature || "").trim() || extractTitle(text) || rel,
      origin: String(fm.origin || "feature").trim().toLowerCase(),
      owner: String(fm.owner || "unknown").trim(),
      status: String(fm.status || "active").trim().toLowerCase(),
      trigger: String(fm.trigger || "pr").trim().toLowerCase(),
      entryUrl: String(fm.entry_url || "").trim(),
      specFile: String(fm.spec_file || "").trim(),
      paths: Array.isArray(fm.paths) ? fm.paths : fm.paths ? [String(fm.paths)] : [],
      tags: Array.isArray(fm.tags) ? fm.tags : fm.tags ? [String(fm.tags)] : [],
      baselines: Array.isArray(fm.baselines) ? fm.baselines : fm.baselines ? [String(fm.baselines)] : [],
      checks,
      rel,
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function readLoctekConfig(base) {
  const defaults = {
    adrDir: ".changes/adr",
    pitfallDir: ".changes/qa/knowledge",
    checkpointsDir: ".changes/qa/checkpoints",
  };
  const cfgPath = join(base, ".changes", "config.yml");
  if (!existsSync(cfgPath)) return defaults;
  const text = readFileSync(cfgPath, "utf8");
  const adrMatch = text.match(/^\s*adr_dir:\s*(.+)$/m);
  const pitfallMatch = text.match(/^\s*pitfall_dir:\s*(.+)$/m);
  const chkMatch = text.match(/^\s*checkpoints:\s*(.+)$/m);
  return {
    adrDir: adrMatch ? stripQuotes(adrMatch[1]) : defaults.adrDir,
    pitfallDir: pitfallMatch ? stripQuotes(pitfallMatch[1]) : defaults.pitfallDir,
    checkpointsDir: chkMatch ? stripQuotes(chkMatch[1]) : defaults.checkpointsDir,
  };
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

function parseArgs(rawArgs) {
  let repoArg = process.cwd();
  let args = rawArgs;
  if (rawArgs[0] && !rawArgs[0].startsWith("--")) {
    repoArg = rawArgs[0];
    args = rawArgs.slice(1);
  }
  const out = {
    staged: false,
    files: [],
    level: "commit",
    json: false,
    failOnHit: false,
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--staged") out.staged = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--fail-on-hit") out.failOnHit = true;
    else if (arg === "--level") out.level = (args[++i] || "commit").toLowerCase();
    else if (arg.startsWith("--level=")) out.level = arg.slice("--level=".length).toLowerCase();
    else if (arg === "--files") {
      while (args[i + 1] && !args[i + 1].startsWith("--")) out.files.push(args[++i]);
    } else if (arg === "--file") {
      out.files.push(args[++i] || "");
    } else if (arg.startsWith("--file=")) {
      out.files.push(arg.slice("--file=".length));
    }
  }
  return { repo: resolve(repoArg), options: out };
}

function gitOutput(args) {
  try {
    return execFileSync("git", ["-c", "core.quotepath=false", ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
}

function inferIdFromName(rel) {
  const m = rel.match(/(dec|pit)-\d+/i);
  return m ? m[0].toUpperCase() : "KNOW";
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

function normalizeRel(p) {
  return String(p || "").replace(/\\/g, "/").replace(/^\.\//, "");
}

function firstLine(text) {
  return String(text || "").split(/\r?\n/).find((l) => l.trim())?.trim() || "";
}

function lines(text) {
  return String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

function unique(arr) {
  return [...new Set(arr.filter(Boolean))];
}
