import { describe, expect, it } from "vitest";
import { parseSession } from "../../src/lessons/harvest.ts";
import { isCandidate, overlap } from "../../src/lessons/prefilter.ts";
import { renderBlock, spliceBlock, START, END } from "../../src/lessons/compile.ts";
import { normalizeVerdict } from "../../src/lessons/judge.ts";
import { extractJson } from "../../src/lessons/llm.ts";
import { promote } from "../../src/lessons/curate.ts";
import type { Rule, Turn } from "../../src/lessons/types.ts";

/*
 * hx-lessons 纯函数用例: 会话切分、宽召回、判官归一、升级门槛、AGENTS.md 拼接。
 * 决策记录: .agents/notes/implemented/feature/2026-11-29-hx-lessons-frustration-loop.md
 */
const ev = (o: unknown) => JSON.stringify(o);
const user = (seq: number, text: string, kind = "user") =>
  ev({ type: "user/message", seq, time: seq * 1000, data: { content: [{ type: "text", text }], source: { kind }, role: "user", id: `u${seq}` } });
const asst = (seq: number, text: string) => ev({ type: "assistant/message", seq, data: { message: { role: "assistant", content: [{ type: "reasoning", text: "想想" }, { type: "text", text }] } } });
const tool = (seq: number, name: string, args: unknown) => ev({ type: "tool/call", seq, data: { name, arguments: JSON.stringify(args) } });

const SESSION = [
  ev({ type: "session", id: "s1", cwd: "/repo/a" }),
  ev({ type: "agent-preset/selected", seq: 0, data: { agentPreset: "hark-secretary" } }),
  user(1, "把前端修一下"),
  user(2, "<system-reminder>注入</system-reminder>"),
  tool(3, "exec", { command: "sleep 30 && curl localhost" }),
  asst(4, "已完成, 全部通过 ✅"),
  ev({ type: "turn/end", seq: 5, data: { reason: { kind: "completed" } } }),
  user(6, "你他妈根本没测! 还是白屏"),
  asst(7, "抱歉, 我现在去实测"),
  user(8, "插件注入", "plugin"),
  user(9, "快点"),
].join("\n");

describe("harvest.parseSession", () => {
  const turns = parseSession(SESSION, "/x/s1/session.v4.jsonl.zstd");
  it("只收真实用户消息, 跳过系统提醒与插件注入", () => {
    expect(turns.map((t) => t.text)).toEqual(["把前端修一下", "你他妈根本没测! 还是白屏", "快点"]);
  });
  it("带上 AI 上一轮的工具调用、回复、下一轮回复与用户下一句", () => {
    const t = turns[1] as Turn;
    expect(t.prev.tools[0]).toContain("sleep 30");
    expect(t.prev.text).toBe("已完成, 全部通过 ✅");
    expect(t.next?.text).toBe("抱歉, 我现在去实测");
    expect(t.nextUser).toBe("快点");
    expect(t.preset).toBe("hark-secretary");
    expect(t.cwd).toBe("/repo/a");
    expect(t.earlierUser).toEqual(["把前端修一下"]);
  });
});

describe("prefilter", () => {
  const base = { prev: { text: "好的", interrupted: false }, earlierUser: [] as string[] };
  it("脏话、纠正句式、AI 宣称完成后的短句都进候选", () => {
    expect(isCandidate({ ...base, text: "你傻逼吗" })).toBe(true);
    expect(isCandidate({ ...base, text: "我不是说了不要改配置吗" })).toBe(true);
    expect(isCandidate({ text: "白屏", prev: { text: "已修复 ✅", interrupted: false }, earlierUser: [] })).toBe(true);
  });
  it("重复下令进候选", () => {
    expect(isCandidate({ ...base, text: "把导出按钮放到页面右上角那里", earlierUser: ["把导出按钮放到页面右上角去"] })).toBe(true);
  });
  it("平静的新需求不进候选", () => {
    expect(isCandidate({ ...base, text: "加一个导出 CSV 的功能" })).toBe(false);
  });
  it("overlap 按 bigram 计算", () => {
    expect(overlap("abcd", "abcd")).toBe(1);
    expect(overlap("abcd", "wxyz")).toBe(0);
  });
});

describe("judge.normalizeVerdict", () => {
  const t = parseSession(SESSION, "/x/s1/f")[1] as Turn;
  it("非纠正时 durable 恒为 false, 非法类别落 other", () => {
    const v = normalizeVerdict(t, { isCorrection: false, durable: true, category: "zzz" }, "m");
    expect(v.durable).toBe(false);
    expect(v.category).toBe("other");
  });
  it("extractJson 能剥 ```json 围栏", () => {
    expect(extractJson('好的\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
});

describe("curate.promote", () => {
  const r = (over: Partial<Rule>): Rule => ({ id: "L1", rule: "r", trigger: "t", check: "", category: "other", scope: "global", status: "candidate", incidents: ["a"], sessions: 1, firstSeen: 0, lastSeen: 0, repeatSignals: 0, ...over });
  it("单次单会话不升级, 跨会话或明说重犯才升", () => {
    const a = r({});
    promote(a);
    expect(a.status).toBe("candidate");
    const b = r({ sessions: 2, incidents: ["a", "b"] });
    promote(b);
    expect(b.status).toBe("proposed");
    const c = r({ repeatSignals: 1 });
    promote(c);
    expect(c.status).toBe("proposed");
  });
});

describe("compile", () => {
  const rule: Rule = { id: "L1", rule: "禁止 sleep 等待; 改为轮询状态", trigger: "需要等待异步结果时", check: "命令不含 sleep", category: "slow_or_wasteful", scope: "global", status: "active", incidents: ["a", "b"], sessions: 2, firstSeen: 0, lastSeen: 0, repeatSignals: 1 };
  it("替换已有标记段, 保留文件其余内容", () => {
    const block = renderBlock([rule], "T");
    const old = `# 我的规则\n\n${START}\n旧\n${END}\n\n尾巴\n`;
    const next = spliceBlock(old, block);
    expect(next).toContain("# 我的规则");
    expect(next).toContain("尾巴");
    expect(next).toContain("禁止 sleep 等待");
    expect(next).not.toContain("旧");
  });
  it("没有标记时追加到末尾", () => {
    expect(spliceBlock("abc\n", "X")).toBe("abc\n\nX\n");
  });
});
