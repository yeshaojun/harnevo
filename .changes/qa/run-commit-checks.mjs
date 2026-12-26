#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const repo = process.cwd();
const stagedRaw = git(["diff", "--cached", "--name-only", "--diff-filter=ACMR"]);
const stagedFiles = stagedRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
if (stagedFiles.length === 0) process.exit(0);

// 1. Run Loctek L0/L1 matcher (delegates to tools/loctek/match-checks.mjs when installed)
const loctekMatcher = join(repo, "tools", "loctek", "match-checks.mjs");
if (existsSync(loctekMatcher)) {
  const res = spawnSync(process.execPath, [loctekMatcher, repo, "--staged", "--level", "commit", "--fail-on-hit"], {
    stdio: "inherit",
    cwd: repo,
  });
  if (res.status !== 0) {
    console.error("\n[ReviewDesk Guardrail] L0 确定性规则命中违例，已阻止本次提交。请按上方建议修复后重试。");
    process.exit(res.status || 2);
  }
} else {
  runFallbackPitfallMatcher(stagedFiles);
}

// 2. Run custom L0 check scripts in .changes/qa/scripts/*.mjs
const scriptsDir = join(repo, ".changes", "qa", "scripts");
if (existsSync(scriptsDir)) {
  const scripts = readdirSync(scriptsDir).filter((f) => f.endsWith(".mjs") && !f.startsWith("_")).sort();
  for (const name of scripts) {
    const scriptPath = join(scriptsDir, name);
    const res = spawnSync(process.execPath, [scriptPath, ...stagedFiles], {
      stdio: "inherit",
      cwd: repo,
    });
    if (res.status !== 0) {
      console.error(`\n[ReviewDesk Guardrail] 自定义提交前脚本 ${name} 未通过（exit=${res.status}），已阻止本次提交。`);
      process.exit(res.status || 2);
    }
  }
}

function runFallbackPitfallMatcher(files) {
  const pitDir = join(repo, ".changes", "qa", "knowledge");
  if (!existsSync(pitDir)) return;
  const hits = [];
  const reminders = [];
  for (const entry of readdirSync(pitDir)) {
    if (!entry.endsWith(".md") || entry.toLowerCase() === "readme.md" || entry.startsWith("_")) continue;
    const full = join(pitDir, entry);
    if (!statSync(full).isFile()) continue;
    const text = readFileSync(full, "utf8");
    const fm = parseFrontmatter(text);
    if (!fm || (fm.status && fm.status !== "active")) continue;
    const level = (fm.check_level || "commit").toLowerCase();
    if (level !== "commit" && !fm.auto_rule) continue;
    const paths = Array.isArray(fm.paths) ? fm.paths : [];
    const matchedFiles = paths.length
      ? files.filter((f) => paths.some((p) => matchGlob(f, p)))
      : files;
    if (!matchedFiles.length) continue;

    const id = fm.id || entry.replace(/\.md$/i, "").toUpperCase();
    const title = (text.match(/^#\s+(.+)$/m)?.[1] || id).trim();
    reminders.push(`[${id}] ${title}`);

    if (fm.auto_rule) {
      let re;
      try { re = new RegExp(fm.auto_rule); } catch { continue; }
      for (const f of matchedFiles) {
        const diff = git(["diff", "--cached", "-U0", "--", f]);
        for (const line of diff.split(/\r?\n/)) {
          if (!line.startsWith("+") || line.startsWith("+++")) continue;
          const added = line.slice(1);
          if (re.test(added)) {
            hits.push({ id, title, file: f, line: added.trim().slice(0, 140) });
            break;
          }
        }
      }
    }
  }

  const chkDir = join(repo, ".changes", "qa", "checkpoints");
  if (existsSync(chkDir)) {
    const chkHits = [];
    for (const entry of readdirSync(chkDir)) {
      if (!entry.endsWith(".md") || entry.toLowerCase() === "readme.md" || entry.startsWith("_")) continue;
      const full = join(chkDir, entry);
      if (!statSync(full).isFile()) continue;
      const text = readFileSync(full, "utf8");
      const fm = parseFrontmatter(text);
      if (!fm || (fm.status && fm.status !== "active")) continue;
      const paths = Array.isArray(fm.paths) ? fm.paths : [];
      const matchedFiles = paths.length ? files.filter((f) => paths.some((p) => matchGlob(f, p))) : [];
      if (!matchedFiles.length) continue;
      chkHits.push(`[${fm.id || entry}] ${fm.feature || entry}`);
    }
    if (chkHits.length) {
      console.log(`[ReviewDesk Guardrail] 涉及 ${chkHits.length} 条已有功能检查点（提交/提PR前请核对未误改）: ${chkHits.join(" | ")}`);
    }
  }

  if (reminders.length) {
    console.log(`[ReviewDesk Guardrail] 命中 ${reminders.length} 条提交前检查项: ${reminders.join(" | ")}`);
  }
  if (hits.length) {
    console.error("\n[ReviewDesk Guardrail] 命中 L0 阻断规则，已阻止本次提交:");
    for (const h of hits) console.error(` - [${h.id}] ${h.file}: ${h.line} (${h.title})`);
    process.exit(2);
  }
}

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const out = {};
  let key = "";
  for (const line of m[1].split(/\r?\n/)) {
    const li = line.match(/^\s+-\s*(.+)$/);
    if (li && key) {
      if (!Array.isArray(out[key])) out[key] = [];
      out[key].push(unquote(li[1]));
      continue;
    }
    const kv = line.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
    if (!kv) continue;
    key = kv[1];
    const v = kv[2].trim();
    out[key] = v === "" || v === "[]" ? [] : unquote(v);
  }
  return out;
}

function unquote(s) {
  const t = String(s || "").trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    try { return JSON.parse(t); } catch { return t.slice(1, -1); }
  }
  return t;
}

function matchGlob(file, pattern) {
  const f = file.replace(/\\/g, "/").replace(/^\.\//, "");
  const p = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  if (p === "*" || p === "**" || p === "**/*") return true;
  if (f === p || f.startsWith(p + "/")) return true;
  let rx = "";
  for (let i = 0; i < p.length; i += 1) {
    if (p[i] === "*" && p[i + 1] === "*") {
      rx += p[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += p[i + 2] === "/" ? 2 : 1;
    } else if (p[i] === "*") rx += "[^/]*";
    else rx += p[i].replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + rx + "$").test(f);
}

function git(args) {
  try {
    return execFileSync("git", ["-c", "core.quotepath=false", ...args], { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
}