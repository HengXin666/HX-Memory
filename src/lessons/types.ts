// src/lessons/types.ts — 挨骂闭环的数据形状。整条链路: harvest → prefilter → judge → curate → compile。

/** AI 在用户这句话之前那一轮干了什么 (发火的真正原因通常在这里, 不在骂人那句话里)。 */
export interface AiTurn {
  /** 该轮最后一条助手正文 (尾部截断)。 */
  text: string;
  /** 该轮工具调用摘要, 每条一行: `exec: git push ...` / `write: src/a.ts`。 */
  tools: string[];
  /** 该轮是否被中断 (turn/end reason 不是 completed)。 */
  interrupted: boolean;
}

/** 一条用户消息连同它前后的现场。 */
export interface Turn {
  /** `<sessionId>#<seq>`, 全局唯一, 用于增量去重。 */
  id: string;
  sessionId: string;
  cwd: string;
  /** DSH agent 预设 (如 hark-secretary); 规则作用域会用到。 */
  preset: string;
  /** 毫秒时间戳。 */
  time: number;
  text: string;
  prev: AiTurn;
  /** AI 对这句话的回应 (看它怎么改的, 能反推正确做法)。 */
  next: AiTurn | null;
  /** 用户再下一句 (平息了还是更火了)。 */
  nextUser: string;
  /** 同会话里更早的用户消息 (只取最近几条, 判「重复下令」用)。 */
  earlierUser: string[];
}

export const CATEGORIES = [
  "wrong_target", // 搞错对象/目标/换题
  "ignored_instruction", // 无视明确指令或已说过的约束
  "asked_instead_of_doing", // 该做却问/列选项/停太早
  "shallow_conclusion", // 没读完/没实测就下结论, 猜测
  "unverified_done", // 没端到端验证就说完成, 让用户替测
  "overstepped_scope", // 顺手多做/擅自重构/加功能
  "destructive", // 动了用户数据/正在编辑的文件/在用的进程
  "low_quality_output", // 产出/UI 质量差, 不参考组件库/范本
  "no_reference_first", // 没先读现成实现/上游/文档
  "slow_or_wasteful", // sleep/超时/反复跑测试/磨蹭
  "delegation", // 该委派没委派, 或该自己做却委派; 转述走样
  "dishonest", // 谎报成功/前后矛盾/编造
  "verbose", // 啰嗦/建议太多/格式不按要求
  "other",
] as const;
export type Category = (typeof CATEGORIES)[number];

/** 判官对一条候选消息的结论。 */
export interface Verdict {
  turnId: string;
  isCorrection: boolean;
  /** 长期规则 (下次同场景也该遵守) 还是只对这次任务有效。 */
  durable: boolean;
  category: Category;
  /** AI 实际做错了什么 (一句)。 */
  mistake: string;
  /** 「禁止 X, 改为 Y」。 */
  rule: string;
  /** 什么场景适用 (一句, 用于下次匹配)。 */
  trigger: string;
  /** 怎么判断是否遵守 (一句; 能写成命令/正则的写具体)。 */
  check: string;
  /** global | project | preset */
  scope: "global" | "project" | "preset";
  /** 用户是否表明这是重犯 (又/我说了/总是)。 */
  repeat: boolean;
  /** 用户原话里最能说明问题的一小段。 */
  quote: string;
  model: string;
  at: number;
}

/** 一次确认过的发火事件 (Verdict 中 isCorrection=true 的那些, 加上现场元数据)。 */
export interface Incident extends Verdict {
  sessionId: string;
  cwd: string;
  preset: string;
  time: number;
  text: string;
  /** 归到哪条规则 (curate 之后才有)。 */
  ruleId?: string;
}

export type RuleStatus = "candidate" | "proposed" | "active" | "rejected" | "retired";

export interface Rule {
  id: string;
  rule: string;
  trigger: string;
  check: string;
  category: Category;
  /** global | project:<cwd> | preset:<name> */
  scope: string;
  status: RuleStatus;
  incidents: string[];
  sessions: number;
  firstSeen: number;
  lastSeen: number;
  /** 用户明说过「又/我说了」的次数。 */
  repeatSignals: number;
  /** 变成 active 的时间; 之后再命中就算重犯。 */
  activatedAt?: number;
  /** 机器可校验时, 建议升级为 hook。 */
  hookable?: boolean;
  note?: string;
}
