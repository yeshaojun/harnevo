#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(process.argv[2] || ".");
const issuesDir = join(root, ".changes/issues");
const selected = new Set(process.argv.slice(3));
const modes = new Set(["code", "browser", "computer"]);
const done = new Set(["complete", "completed", "done", "closed"]);
const failures = [];
let checked = 0;

if (existsSync(issuesDir)) {
  for (const entry of readdirSync(issuesDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/^issue-\d+.*\.md$/i.test(entry.name)) continue;
    if (selected.size && !selected.has(entry.name)) continue;
    const text = readFileSync(join(issuesDir, entry.name), "utf8");
    const { fields, body } = parse(text);
    // Legacy issues did not opt into evidence tracking.
    if (!fields.has("acceptance_mode") || !done.has(fields.get("status"))) continue;
    checked++;
    validate(entry.name, fields, body);
  }
}

if (failures.length) {
  console.error(`Loctek acceptance check failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
  process.exitCode = 1;
} else {
  console.log(`Loctek acceptance records checked: ${checked}`);
}

function validate(name, issue, body) {
  const fail = (reason) => failures.push(`${name}: ${reason}`);
  const mode = issue.get("acceptance_mode");
  const id = issue.get("id");
  if (!modes.has(mode)) fail("invalid acceptance_mode");
  if (!/^ISSUE-\d+$/.test(id || "")) fail("missing or invalid issue id");

  const required = new Set();
  for (const [heading, prefix] of [["验收标准", "AC"], ["必须保留的行为", "KEEP"]]) {
    const lines = section(body, heading).split("\n").filter((line) => line.trim());
    if (prefix === "KEEP" && lines.length === 1 && lines[0].trim() === "无") continue;
    if (!lines.length) fail(`missing ${heading}`);
    for (const line of lines) {
      const item = line.match(/^\s*-\s+\[([ xX])\]\s+((?:AC|KEEP)-\d+)\s*[:：]\s*(\S.*)$/);
      if (!item || !item[2].startsWith(`${prefix}-`) || /\bTODO\b/i.test(item[3])) {
        fail(`invalid ${heading} item: ${line.trim()}`);
        continue;
      }
      const [, mark, key] = item;
      if (mark === " ") fail(`${key} is not checked`);
      if (required.has(key)) fail(`duplicate issue item ${key}`);
      required.add(key);
    }
  }

  const path = issue.get("acceptance_report");
  if (!path || !/^\.changes\/test-reports\/[\w-]+\.md$/.test(path) || !existsSync(join(root, path))) {
    fail("acceptance_report must point to an existing .changes/test-reports/<report>.md");
    return;
  }
  const report = parse(readFileSync(join(root, path), "utf8"));
  if (report.fields.get("type") !== "test-report" || report.fields.get("issue") !== id) fail("report does not belong to this issue");
  if (report.fields.get("status") !== "complete" || report.fields.get("verdict") !== "pass") fail("report must be complete and pass");
  if (!meaningful(report.fields.get("tested_version"))) fail("report needs tested_version");

  const seen = new Set();
  for (const line of section(report.body, "逐项验收").split("\n")) {
    const row = line.match(/^\s*\|\s*((?:AC|KEEP)-\d+)\s*\|([^|]*)\|([^|]*)\|([^|]*)\|\s*$/);
    if (!row) continue;
    const [, key, usedMode, result, evidence] = row;
    if (!required.has(key)) {
      fail(`unexpected report item ${key}`);
      continue;
    }
    if (seen.has(key)) fail(`duplicate report item ${key}`);
    seen.add(key);
    if (usedMode.trim() !== mode || result.trim() !== "pass" || !meaningful(evidence.trim())) {
      fail(`${key} needs a passing ${mode} result with evidence`);
    }
  }
  for (const key of required) if (!seen.has(key)) fail(`report is missing ${key}`);
}

function parse(text) {
  const match = text.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/);
  if (!match) return { fields: new Map(), body: text };
  const fields = new Map(Array.from(match[1].matchAll(/^([\w-]+):[ \t]*(.*)$/gm), ([, key, value]) => [key, value.trim().replace(/^("|')(.*)\1$/, "$2")]));
  return { fields, body: match[2] };
}

function section(body, name) {
  const lines = body.split("\n");
  const start = lines.findIndex((line) => line.trim() === `## ${name}`);
  if (start < 0) return "";
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start + 1, end < 0 ? lines.length : end).join("\n");
}

function meaningful(value) {
  return Boolean(value && !/^(?:-|—|无|待补|pending|todo\b.*|<.*>)$/i.test(value));
}
