// src/lessons/judge.ts — 第二层: 带现场复判。喂的是「AI 上一轮干了什么 + 你这句 + AI 怎么改 + 你下一句」, 不是骂人那一句。
import { chatJson, llmConfig, type LlmConfig } from "./llm.ts";
import { CATEGORIES, type Category, type Turn, type Verdict } from "./types.ts";

export const JUDGE_SYSTEM = `你在审一位中文开发者和 coding agent 的对话记录, 找出「用户在纠正 AI 的行为」的时刻, 并把它提炼成下次能遵守的规则。

判断标准:
- isCorrection=true: 用户在表达不满或纠正 AI 刚才的做法 (包括只骂一句的, 要结合 AI 上一轮推断他在气什么)。
- isCorrection=false: 新需求、任务单、粘贴的日志/规格、骂别的东西 (手机/第三方服务)、平静的说明。
- durable=true: 这是 AI 下次在类似场景也该遵守的做事方式/约束 (如「禁止 sleep」「改完自己端到端测」「不要动我正在编辑的文件」「这个项目禁止新建代理组」)。
- durable=false: 只对本次任务有效的具体纠正 (如「是 5.5 不是 4.5」「颜色改成蓝色」), 除非用户说了「以后/永远/每次/记住」。
- rule: 写成「禁止 X; 改为 Y」, 一句, 具体到能判对错, 不要写「注意」「尽量」这类空话。用中文。
- trigger: 下次什么场景该想起这条 (一句, 写场景不写结论), 如「修改前端 UI 时」「用户在手动编辑配置文件时」「需要等待异步结果时」。
- check: 怎么判断 AI 是否遵守 (一句)。如果能用命令/正则/工具参数直接判定, 写具体判定方式。
- scope: global=跨项目通用; project=只对这个项目/仓库成立 (提到具体项目的组件库、服务、约束); preset=只在当前 agent 预设下成立 (如秘书/投递员预设的「只转述不动手」)。
- repeat: 用户是否表明这是又犯了 (又/我说了/说了多少次/总是/还是/一直)。
- quote: 用户原话里最能说明问题的一小段 (≤40 字, 原样摘)。
- category 从这些里选一个: ${CATEGORIES.join(", ")}。

只输出一个 JSON 对象: {"isCorrection":bool,"durable":bool,"category":"...","mistake":"AI 实际做错了什么","rule":"...","trigger":"...","check":"...","scope":"global|project|preset","repeat":bool,"quote":"..."}
isCorrection=false 时其余字段可为空字符串。`;

export function renderCase(t: Turn): string {
  const lines: string[] = [];
  lines.push(`项目目录: ${t.cwd || "(未知)"}    agent 预设: ${t.preset || "(默认)"}`);
  if (t.earlierUser.length) {
    lines.push("\n## 同会话更早的用户消息 (最近几条)");
    for (const e of t.earlierUser.slice(-4)) lines.push(`- ${e.replace(/\s+/g, " ").slice(0, 200)}`);
  }
  lines.push("\n## AI 上一轮的工具调用");
  lines.push(t.prev.tools.length ? t.prev.tools.slice(-15).map((x) => `- ${x}`).join("\n") : "(无)");
  if (t.prev.interrupted) lines.push("(这一轮被用户中断)");
  lines.push("\n## AI 上一轮的回复 (尾部)");
  lines.push(t.prev.text.slice(-1200) || "(无)");
  lines.push("\n## 用户这句话 (要判断的)");
  lines.push(t.text.slice(0, 2000));
  if (t.next) {
    lines.push("\n## AI 接下来的回复 (尾部)");
    lines.push(t.next.text.slice(-600) || "(无)");
  }
  if (t.nextUser) {
    lines.push("\n## 用户再下一句");
    lines.push(t.nextUser.slice(0, 400));
  }
  return lines.join("\n");
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function normalizeVerdict(t: Turn, raw: unknown, model: string): Verdict {
  const o = (raw ?? {}) as Record<string, unknown>;
  const cat = str(o.category) as Category;
  const scope = str(o.scope);
  const isCorrection = o.isCorrection === true;
  return {
    turnId: t.id,
    isCorrection,
    durable: isCorrection && o.durable === true,
    category: (CATEGORIES as readonly string[]).includes(cat) ? cat : "other",
    mistake: str(o.mistake).slice(0, 200),
    rule: str(o.rule).slice(0, 240),
    trigger: str(o.trigger).slice(0, 120),
    check: str(o.check).slice(0, 200),
    scope: scope === "project" || scope === "preset" ? scope : "global",
    repeat: o.repeat === true,
    quote: str(o.quote).slice(0, 80),
    model,
    at: Date.now(),
  };
}

export async function judge(t: Turn, cfg: LlmConfig = llmConfig()): Promise<Verdict> {
  const raw = await chatJson(JUDGE_SYSTEM, renderCase(t), cfg);
  return normalizeVerdict(t, raw, cfg.model);
}
