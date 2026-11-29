// src/lessons/curate.ts — ACE 式增量合并: 新事件只能归入已有规则或新增规则, 已有规则文本只做小修, 绝不整篇重写。
import { createHash } from "node:crypto";
import { chatJson, llmConfig, pool, type LlmConfig } from "./llm.ts";
import type { Category, Incident, Rule } from "./types.ts";

export function scopeKey(i: Pick<Incident, "scope" | "cwd" | "preset">): string {
  if (i.scope === "project" && i.cwd) return `project:${i.cwd}`;
  if (i.scope === "preset" && i.preset) return `preset:${i.preset}`;
  return "global";
}

export const CURATE_SYSTEM = `你在维护一份「AI 做事规则」手册。规则来自用户纠正 AI 的真实事件。给你一组同类别、同作用域的新事件和已有规则, 你要:
1. 能归入已有规则的事件 (同一个坑, 即使说法不同), 归进去。
2. 剩下的事件聚成新规则: 同一个坑合成一条, 不同的坑分开。不要为了合并把不同的约束揉成一条空泛的话。
3. 如果新事件说明某条已有规则写得不准 (范围更窄/更宽, 或正确做法不同), 给出修订文本; 否则不修订。

规则写法: rule 一句「禁止 X; 改为 Y」, 具体到能判对错; trigger 写下次什么场景该想起它; check 写怎么判断是否遵守。
hookable=true 仅当遵守与否能从一次工具调用的参数机械判定 (如命令里含 sleep N、超时参数、写某类文件、git push 到远端、创建 size=1 的代理组)。

只输出 JSON: {"assign":[{"incident":"i0","rule":"r0"}],"new":[{"rule":"...","trigger":"...","check":"...","hookable":false,"incidents":["i1","i2"]}],"revise":[{"rule":"r0","text":"..."}]}
每个事件必须且只能出现一次 (在 assign 或某条 new 的 incidents 里)。`;

// 40 条一批时 flash 免费档常超过 120 秒 (2026-11-29 实测 499); 15 条仍有约 1/3 被上游 120 秒代理截断, 降到 8。
const BATCH = 8;

export function ruleId(seed: string): string {
  return "L" + createHash("sha1").update(seed).digest("hex").slice(0, 8);
}

function renderBatch(incs: Incident[], rules: Rule[]): string {
  const lines = ["## 已有规则"];
  if (rules.length === 0) lines.push("(无)");
  rules.forEach((r, k) => lines.push(`r${k}: ${r.rule}  | 场景: ${r.trigger}  | 已命中 ${r.incidents.length} 次`));
  lines.push("\n## 新事件");
  incs.forEach((x, k) =>
    lines.push(`i${k}: AI 做错: ${x.mistake} | 提炼: ${x.rule} | 场景: ${x.trigger} | 原话: ${x.quote || x.text.slice(0, 80).replace(/\s+/g, " ")}`),
  );
  return lines.join("\n");
}

export function recount(r: Rule, byId: Map<string, Incident>): void {
  const incs = r.incidents.map((id) => byId.get(id)).filter((x): x is Incident => !!x);
  r.sessions = new Set(incs.map((x) => x.sessionId)).size;
  r.firstSeen = Math.min(...incs.map((x) => x.time), r.firstSeen || Infinity);
  r.lastSeen = Math.max(...incs.map((x) => x.time), r.lastSeen || 0);
  r.repeatSignals = incs.filter((x) => x.repeat).length;
}

/** 候选 → 待审: 跨会话出现过 2 次, 或用户明说过又犯, 或累计 3 次。 */
export function promote(r: Rule): void {
  if (r.status !== "candidate") return;
  if (r.sessions >= 2 || r.repeatSignals >= 1 || r.incidents.length >= 3) r.status = "proposed";
}

export interface CurateResult {
  assigned: number;
  created: number;
  revised: number;
  failedBatches: number;
}

export async function curate(rules: Rule[], fresh: Incident[], all: Incident[], cfg: LlmConfig = llmConfig(), concurrency = 8, onBatch?: () => void): Promise<CurateResult> {
  const res: CurateResult = { assigned: 0, created: 0, revised: 0, failedBatches: 0 };
  const byId = new Map(all.map((x) => [x.turnId, x]));
  const groups = new Map<string, Incident[]>();
  for (const x of fresh) {
    const k = `${x.category}|${scopeKey(x)}`;
    const g = groups.get(k);
    if (g) g.push(x);
    else groups.set(k, [x]);
  }
  // 同一组的批次必须串行 (后一批要看到前一批新建的规则); 不同组之间并行。
  const work = [...groups.entries()];
  await pool(work, concurrency, async ([key, incs]) => {
    const [category, scope] = key.split("|") as [Category, string];
    for (let s = 0; s < incs.length; s += BATCH) {
      const batch = incs.slice(s, s + BATCH);
      const existing = rules
        .filter((r) => r.category === category && r.scope === scope && r.status !== "rejected")
        .sort((a, b) => b.incidents.length - a.incidents.length)
        .slice(0, 40);
      let out: { assign?: { incident?: string; rule?: string }[]; new?: { rule?: string; trigger?: string; check?: string; hookable?: boolean; incidents?: string[] }[]; revise?: { rule?: string; text?: string }[] };
      try {
        out = (await chatJson(CURATE_SYSTEM, renderBatch(batch, existing), cfg)) as typeof out;
      } catch (e) {
        res.failedBatches++;
        process.stderr.write(`# curate 批次失败 ${key} @${s}: ${String(e).slice(0, 100)}\n`);
        continue;
      }
      process.stderr.write(`# curate ${key} @${s}+${batch.length}\n`);
      const placed = new Set<number>();
      const idx = (s: string | undefined, p: string) => (s && s.startsWith(p) ? Number(s.slice(1)) : NaN);
      for (const a of out.assign ?? []) {
        const i = idx(a.incident, "i");
        const r = existing[idx(a.rule, "r")];
        const inc = batch[i];
        if (!inc || !r || placed.has(i)) continue;
        placed.add(i);
        r.incidents.push(inc.turnId);
        res.assigned++;
      }
      for (const n of out.new ?? []) {
        const members = (n.incidents ?? []).map((x) => idx(x, "i")).filter((i) => batch[i] && !placed.has(i));
        if (members.length === 0 || !n.rule) continue;
        members.forEach((i) => placed.add(i));
        const first = batch[members[0] as number] as Incident;
        rules.push({
          id: ruleId(first.turnId + n.rule),
          rule: n.rule.trim(),
          trigger: (n.trigger ?? first.trigger).trim(),
          check: (n.check ?? first.check).trim(),
          category,
          scope,
          status: "candidate",
          incidents: members.map((i) => (batch[i] as Incident).turnId),
          sessions: 0,
          firstSeen: 0,
          lastSeen: 0,
          repeatSignals: 0,
          hookable: n.hookable === true,
        });
        res.created++;
      }
      for (const v of out.revise ?? []) {
        const r = existing[idx(v.rule, "r")];
        if (r && v.text && r.status !== "active") {
          // 已生效的规则不被机器改写, 只记建议, 由人决定。
          r.rule = v.text.trim();
          res.revised++;
        } else if (r && v.text) {
          r.note = `建议修订: ${v.text.trim()}`;
        }
      }
      onBatch?.();
      // 模型漏掉的事件各自成一条候选, 不丢。
      batch.forEach((inc, i) => {
        if (placed.has(i) || !inc.rule) return;
        rules.push({
          id: ruleId(inc.turnId),
          rule: inc.rule,
          trigger: inc.trigger,
          check: inc.check,
          category,
          scope,
          status: "candidate",
          incidents: [inc.turnId],
          sessions: 0,
          firstSeen: 0,
          lastSeen: 0,
          repeatSignals: 0,
        });
        res.created++;
      });
    }
  });
  for (const r of rules) {
    recount(r, byId);
    promote(r);
  }
  return res;
}
