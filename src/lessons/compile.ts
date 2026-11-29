// src/lessons/compile.ts — 出口①: 把生效规则写进 DSH 每轮都会加载的 AGENTS.md (全局 ~/.dsh/AGENTS.md, 项目 <cwd>/AGENTS.md)。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Rule } from "./types.ts";

export const START = "<!-- hx-lessons:start -->";
export const END = "<!-- hx-lessons:end -->";
export const GLOBAL_AGENTS = process.env.HX_LESSONS_GLOBAL_AGENTS?.trim() || join(homedir(), ".dsh", "AGENTS.md");

const ORDER: Record<string, number> = {};
/** 每轮全量注入的上限: 规则太多模型就不看了 (TellOnce: 全塞 55% vs 相关 54%, 数量不是越多越好)。按被纠正次数取前 N。 */
export const CAP_GLOBAL = 30;
export const CAP_PROJECT = 15;
const top = (rs: Rule[], n: number) => [...rs].sort((a, b) => b.incidents.length - a.incidents.length || b.sessions - a.sessions).slice(0, n);

function line(r: Rule): string {
  const n = r.incidents.length;
  return `- ${r.rule}\n  - 场景: ${r.trigger}${r.check ? `\n  - 自查: ${r.check}` : ""}\n  - (被纠正 ${n} 次${r.repeatSignals ? `, 其中 ${r.repeatSignals} 次是重犯` : ""})`;
}

export function renderBlock(rules: Rule[], title: string): string {
  const sorted = [...rules].sort((a, b) => (ORDER[a.category] ?? 0) - (ORDER[b.category] ?? 0) || b.incidents.length - a.incidents.length);
  return [
    START,
    `## ${title}`,
    "",
    "以下规则由 hx-lessons 从用户过去纠正你的真实对话里提炼, 每条都被用户骂过。动手前对照「场景」, 命中就照做; 与用户当轮的明确指令冲突时, 以当轮指令为准。",
    "",
    ...sorted.map(line),
    END,
  ].join("\n");
}

/** 把 block 替换进文件; 没有标记就追加到末尾。返回新内容。 */
export function spliceBlock(old: string, block: string): string {
  const a = old.indexOf(START);
  const b = old.indexOf(END);
  if (a >= 0 && b > a) return old.slice(0, a) + block + old.slice(b + END.length);
  return (old.trimEnd() ? old.trimEnd() + "\n\n" : "") + block + "\n";
}

export interface Target {
  file: string;
  rules: Rule[];
  block: string;
}

export function plan(rules: Rule[]): Target[] {
  const active = rules.filter((r) => r.status === "active");
  const out: Target[] = [];
  const global = active.filter((r) => r.scope === "global" || r.scope.startsWith("preset:"));
  if (global.length) {
    const plain = global.filter((r) => r.scope === "global");
    const presets = new Map<string, Rule[]>();
    for (const r of global.filter((x) => x.scope.startsWith("preset:"))) {
      const k = r.scope.slice("preset:".length);
      presets.set(k, [...(presets.get(k) ?? []), r]);
    }
    let block = renderBlock(top(plain, CAP_GLOBAL), "用户纠正过的做事规则 (全局)");
    if (presets.size) {
      const extra = [...presets.entries()]
        .map(([p, rs]) => [`\n### 仅当你的 agent 预设是 ${p} 时`, ...rs.map(line)].join("\n"))
        .join("\n");
      block = block.replace(END, extra + "\n" + END);
    }
    out.push({ file: GLOBAL_AGENTS, rules: global, block });
  }
  const byCwd = new Map<string, Rule[]>();
  for (const r of active.filter((x) => x.scope.startsWith("project:"))) {
    const cwd = r.scope.slice("project:".length);
    byCwd.set(cwd, [...(byCwd.get(cwd) ?? []), r]);
  }
  for (const [cwd, rs] of byCwd) out.push({ file: join(cwd, "AGENTS.md"), rules: rs, block: renderBlock(top(rs, CAP_PROJECT), "用户在本项目纠正过的做事规则") });
  return out;
}

export function apply(t: Target): boolean {
  const old = existsSync(t.file) ? readFileSync(t.file, "utf8") : "";
  const next = spliceBlock(old, t.block);
  if (next === old) return false;
  writeFileSync(t.file, next);
  return true;
}
