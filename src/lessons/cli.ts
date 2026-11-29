#!/usr/bin/env node
// src/lessons/cli.ts — hx-lessons 命令行。用法: node --experimental-strip-types src/lessons/cli.ts <命令>
import { statSync } from "node:fs";
import { apply, plan } from "./compile.ts";
import { curate } from "./curate.ts";
import { fileStamp, listSessionFiles, parseSession, readSessionText } from "./harvest.ts";
import { judge } from "./judge.ts";
import { llmConfig, pool } from "./llm.ts";
import { isCandidate } from "./prefilter.ts";
import { appendJsonl, ensureHome, loadRules, loadVerdicts, paths, readJson, readJsonl, saveRules, writeJsonAtomic, type HarvestState } from "./store.ts";
import type { Incident, Rule, Turn, Verdict } from "./types.ts";

const HELP = `hx-lessons — 把用户发火的时刻变成下次会遵守的规则

  harvest              增量读 ~/.dsh/sessions, 宽召回筛出候选
  judge [-n N] [-c 8]  带上下文复判候选 (调 LLM)
  curate               把确认的长期纠正合并进规则账本
  run                  = harvest + judge + curate
  import <file>        导入外部合并好的规则 (首次全量引导)
  review [--all]       列出待审规则 (默认只看 proposed)
  accept <id..|all>    规则生效    reject <id..>  驳回    retire <id..>  退休
  edit <id> <文本>     改写规则正文
  compile [--write]    生成 AGENTS.md 规则块 (默认只打印)
  report               重犯率: 规则生效后同场景又被骂了几次
  stats                各阶段计数

环境变量: HX_LESSONS_HOME (默认 ~/.dsh/hx-lessons) HX_LESSONS_BASE_URL HX_LESSONS_MODEL HX_LESSONS_API_KEY`;

const arg = (args: string[], flag: string, dflt: number) => {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? Number(args[i + 1]) : dflt;
};

const SETTLE_MS = 30 * 60_000;

function harvest(): { files: number; changed: number; turns: number; candidates: number } {
  const state = readJson<HarvestState>(paths.state, { files: {} });
  const known = new Set(readJsonl<{ id: string }>(paths.turns).map((t) => t.id));
  const files = listSessionFiles();
  let changed = 0;
  let turnCount = 0;
  const fresh: Turn[] = [];
  for (const f of files) {
    const stamp = fileStamp(f);
    if (state.files[f] === stamp) continue;
    changed++;
    const settled = Date.now() - statSync(f).mtimeMs > SETTLE_MS;
    const turns = parseSession(readSessionText(f), f);
    turnCount += turns.length;
    for (const t of turns) {
      if (known.has(t.id) || !isCandidate(t)) continue;
      // 会话还在进行: 最后一句还没有 AI 回应, 下次文件变化时再收。
      if (t.next === null && !settled) continue;
      known.add(t.id);
      fresh.push(t);
    }
    state.files[f] = stamp;
  }
  appendJsonl(paths.turns, fresh);
  writeJsonAtomic(paths.state, state);
  return { files: files.length, changed, turns: turnCount, candidates: fresh.length };
}

async function judgeAll(limit: number, concurrency: number): Promise<{ todo: number; done: number; failed: number; corrections: number }> {
  const verdicts = loadVerdicts();
  const todo = readJsonl<Turn>(paths.turns).filter((t) => !verdicts.has(t.id)).slice(0, limit);
  const cfg = llmConfig();
  let done = 0;
  let failed = 0;
  let corrections = 0;
  await pool(todo, concurrency, async (t) => {
    try {
      const v = await judge(t, cfg);
      appendJsonl(paths.verdicts, [v]); // 逐条追加: 中途被杀也不白跑
      done++;
      if (v.isCorrection) corrections++;
      if (done % 25 === 0) process.stderr.write(`# judged ${done}/${todo.length}\n`);
    } catch (e) {
      failed++;
      process.stderr.write(`# judge 失败 ${t.id}: ${String(e).slice(0, 120)}\n`);
    }
  });
  return { todo: todo.length, done, failed, corrections };
}

function incidents(): Incident[] {
  const verdicts = loadVerdicts();
  const out: Incident[] = [];
  for (const t of readJsonl<Turn>(paths.turns)) {
    const v = verdicts.get(t.id);
    if (!v || !v.isCorrection) continue;
    out.push({ ...v, sessionId: t.sessionId, cwd: t.cwd, preset: t.preset, time: t.time, text: t.text });
  }
  return out;
}

async function curateAll() {
  const rules = loadRules();
  const all = incidents();
  const assigned = new Set(rules.flatMap((r) => r.incidents));
  const fresh = all.filter((x) => x.durable && x.rule && !assigned.has(x.turnId));
  // 每批落盘一次: 中途被杀只丢正在跑的批次。
  const res = await curate(rules, fresh, all, { ...llmConfig(), timeoutMs: 300_000 }, 8, () => saveRules(rules));
  saveRules(rules);
  return { fresh: fresh.length, ...res, rules: rules.length };
}

function scopeLabel(s: string) {
  return s.startsWith("project:") ? `项目 ${s.slice(8).split("/").slice(-1)[0]}` : s.startsWith("preset:") ? `预设 ${s.slice(7)}` : "全局";
}

function review(all: boolean) {
  const rules = loadRules();
  const byId = new Map(incidents().map((x) => [x.turnId, x]));
  const show = rules.filter((r) => (all ? r.status !== "rejected" : r.status === "proposed")).sort((a, b) => b.incidents.length - a.incidents.length);
  for (const r of show) {
    const q = r.incidents.map((id) => byId.get(id)?.quote).filter(Boolean).slice(0, 2);
    console.log(`[${r.id}] (${r.status}) ${scopeLabel(r.scope)} · ${r.category} · ${r.incidents.length} 次/${r.sessions} 会话${r.repeatSignals ? ` · 重犯 ${r.repeatSignals}` : ""}${r.hookable ? " · 可做 hook" : ""}`);
    console.log(`  规则: ${r.rule}`);
    console.log(`  场景: ${r.trigger}`);
    for (const x of q) console.log(`  原话: 「${x}」`);
    if (r.note) console.log(`  ${r.note}`);
  }
  console.log(`\n共 ${show.length} 条。accept <id..|all> / reject <id..> / edit <id> <文本>`);
}

function setStatus(ids: string[], status: Rule["status"]) {
  const rules = loadRules();
  const pick = ids.includes("all") ? rules.filter((r) => r.status === "proposed") : rules.filter((r) => ids.includes(r.id));
  for (const r of pick) {
    r.status = status;
    if (status === "active") r.activatedAt = Date.now();
  }
  saveRules(rules);
  console.log(`${pick.length} 条 -> ${status}`);
}

function report() {
  const rules = loadRules().filter((r) => r.status === "active" && r.activatedAt);
  const byId = new Map(incidents().map((x) => [x.turnId, x]));
  let total = 0;
  for (const r of rules) {
    const after = r.incidents.map((id) => byId.get(id)).filter((x) => x && x.time > (r.activatedAt ?? 0));
    total += after.length;
    if (after.length) console.log(`[${r.id}] 生效后又犯 ${after.length} 次${r.hookable ? " → 建议升级为 hook" : ""}: ${r.rule}`);
  }
  console.log(`生效规则 ${rules.length} 条, 生效后重犯 ${total} 次。`);
}

function stats() {
  const turns = readJsonl<Turn>(paths.turns);
  const vs = [...loadVerdicts().values()];
  const rules = loadRules();
  const c = (f: (v: Verdict) => boolean) => vs.filter(f).length;
  const by = (s: string) => rules.filter((r) => r.status === s).length;
  console.log(JSON.stringify({
    candidates: turns.length,
    judged: vs.length,
    corrections: c((v) => v.isCorrection),
    durable: c((v) => v.durable),
    repeat: c((v) => v.isCorrection && v.repeat),
    rules: { total: rules.length, candidate: by("candidate"), proposed: by("proposed"), active: by("active"), rejected: by("rejected") },
  }, null, 2));
}

/*
 * 入口: 把命令分派到 harvest / judge / curate / review / compile / report。
 * 决策记录: .agents/notes/implemented/feature/2026-11-29-hx-lessons-frustration-loop.md
 */
export async function main(argv: string[]): Promise<number> {
  ensureHome();
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "harvest":
      console.log(JSON.stringify(harvest()));
      return 0;
    case "judge":
      console.log(JSON.stringify(await judgeAll(arg(rest, "-n", Infinity), arg(rest, "-c", 8))));
      return 0;
    case "curate":
      console.log(JSON.stringify(await curateAll()));
      return 0;
    case "run": {
      console.log(JSON.stringify({ harvest: harvest() }));
      console.log(JSON.stringify({ judge: await judgeAll(arg(rest, "-n", Infinity), arg(rest, "-c", 8)) }));
      console.log(JSON.stringify({ curate: await curateAll() }));
      return 0;
    }
    case "import": {
      // 导入外部合并好的规则 (首次全量引导用: 大批量合并交给更强的模型做, 增量仍走 curate)。
      // 文件为 JSON 数组: {rule, trigger, check, category, scope, hookable, incidents[]}; 会替换掉当前所有 candidate/proposed。
      const file = rest[0];
      if (!file) {
        console.error("用法: import <rules.json>");
        return 2;
      }
      const { readFileSync } = await import("node:fs");
      const { recount, promote, ruleId } = await import("./curate.ts");
      const incoming = JSON.parse(readFileSync(file, "utf8")) as Partial<Rule>[];
      const byId = new Map(incidents().map((x) => [x.turnId, x]));
      const keep = loadRules().filter((r) => r.status !== "candidate" && r.status !== "proposed");
      for (const x of incoming) {
        const ids = (x.incidents ?? []).filter((id) => byId.has(id));
        if (!x.rule || ids.length === 0) continue;
        const r: Rule = { id: ruleId(ids[0] + x.rule), rule: x.rule, trigger: x.trigger ?? "", check: x.check ?? "", category: x.category ?? "other", scope: x.scope ?? "global", status: "candidate", incidents: ids, sessions: 0, firstSeen: 0, lastSeen: 0, repeatSignals: 0, hookable: x.hookable === true };
        recount(r, byId);
        promote(r);
        keep.push(r);
      }
      saveRules(keep);
      console.log(`导入 ${keep.length} 条规则, 其中待审 ${keep.filter((r) => r.status === "proposed").length} 条`);
      return 0;
    }
    case "review":
      review(rest.includes("--all"));
      return 0;
    case "accept":
      setStatus(rest, "active");
      return 0;
    case "reject":
      setStatus(rest, "rejected");
      return 0;
    case "retire":
      setStatus(rest, "retired");
      return 0;
    case "edit": {
      const [id, ...words] = rest;
      const rules = loadRules();
      const r = rules.find((x) => x.id === id);
      if (!r || words.length === 0) {
        console.error("用法: edit <id> <新规则文本>");
        return 2;
      }
      r.rule = words.join(" ");
      saveRules(rules);
      console.log(`已改写 ${id}`);
      return 0;
    }
    case "compile": {
      const write = rest.includes("--write");
      for (const t of plan(loadRules())) {
        if (write) console.log(`${apply(t) ? "写入" : "无变化"} ${t.file} (${t.rules.length} 条)`);
        else console.log(`===== ${t.file} =====\n${t.block}\n`);
      }
      return 0;
    }
    case "report":
      report();
      return 0;
    case "stats":
      stats();
      return 0;
    default:
      console.log(HELP);
      return cmd ? 2 : 0;
  }
}

if (process.argv[1] && /cli\.(ts|js)$/.test(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => {
    console.error(e);
    process.exit(1);
  });
}
