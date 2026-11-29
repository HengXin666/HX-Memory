// src/lessons/store.ts — 落盘: 全部是追加或原子整写, 单进程跑, 不做并发锁。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Rule, Verdict } from "./types.ts";

export const HOME = process.env.HX_LESSONS_HOME?.trim() || join(homedir(), ".dsh", "hx-lessons");

export interface HarvestState {
  /** 会话文件 -> 上次读到时的 `${size}:${mtimeMs}`; 没变就整份跳过。 */
  files: Record<string, string>;
}

export const paths = {
  state: join(HOME, "state.json"),
  turns: join(HOME, "candidates.jsonl"),
  verdicts: join(HOME, "verdicts.jsonl"),
  rules: join(HOME, "rules.json"),
};

export function ensureHome(): void {
  mkdirSync(HOME, { recursive: true });
}

export function readJson<T>(p: string, fallback: T): T {
  if (!existsSync(p)) return fallback;
  try {
    return JSON.parse(readFileSync(p, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(p: string, v: unknown): void {
  const tmp = p + ".tmp";
  writeFileSync(tmp, JSON.stringify(v, null, 2));
  renameSync(tmp, p);
}

export function readJsonl<T>(p: string): T[] {
  if (!existsSync(p)) return [];
  const out: T[] = [];
  for (const line of readFileSync(p, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      /* 半行 (上次被杀) 直接丢 */
    }
  }
  return out;
}

export function appendJsonl(p: string, rows: unknown[]): void {
  if (rows.length === 0) return;
  appendFileSync(p, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

export function loadVerdicts(): Map<string, Verdict> {
  const m = new Map<string, Verdict>();
  for (const v of readJsonl<Verdict>(paths.verdicts)) m.set(v.turnId, v);
  return m;
}

export function loadRules(): Rule[] {
  return readJson<Rule[]>(paths.rules, []);
}

export function saveRules(rules: Rule[]): void {
  writeJsonAtomic(paths.rules, rules);
}
