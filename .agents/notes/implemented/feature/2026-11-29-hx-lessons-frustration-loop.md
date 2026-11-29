# Agent Note: hx-lessons —— 从「通用记忆层」收缩为「挨骂 → 规则 → 不再犯」闭环

Status: implemented

Decision-ID: hx-lessons-frustration-loop

## Code

- `src/lessons/cli.ts`

## Problem

用户要的不是通用记忆, 而是: 收集他每次对 AI 发火的点, 总结成规则, 让 AI 第二次遇到类似场景时不再踩同一个坑。现有实现做不到 (详见仓库根 REDESIGN.md):

- 线上挫折检测是词表打分, 留出召回 0.269, 四次发火漏三次;
- 沉淀的是骂人那一句, 不含 AI 上一轮干了什么 (用户原话: 「你不包含上下文, 那你沉淀个屁」);
- `~/.dsh/hx-memory/rules/` 里已沉淀的 19 条规则讲的是记忆系统自己, 不是用户骂过的点;
- 依赖插件常驻采集, 插件未选入后账本自 2026-10-11 停摆;
- 用户 244 个会话里 633 次真纠正, 26% 明说是重犯, 大部分是行为习惯 (先问后做、没验证说完成、搞错对象), 与当轮文本没有字面重叠, 检索式召回递不到。

## Decision

新增独立模块 `src/lessons/` (不接旧内核):

1. harvest 直接读 `~/.dsh/sessions/*/session.v4.jsonl.zstd`, 按文件 size+mtime 增量, 不依赖插件;每条用户消息带上 AI 上一轮的回复尾部与工具调用摘要、AI 下一轮回复、用户下一句、同会话更早的用户消息。
2. prefilter 宽召回 (脏话/纠正句式/标点/重复下令/AI 刚宣称完成后的短句/上一轮被中断), 只管不漏; 对 2026-11-29 人工标注的 633 条真纠正召回 616 条。
3. judge 用 OpenAI 兼容接口 (默认本机 magpie 网关) 带现场复判, 输出 isCorrection / durable / category / 「禁止 X; 改为 Y」/ trigger / check / scope(global|project|preset) / repeat / quote。
4. curate 按 (category, scope) 分组, ACE 式增量合并: 事件只能归入已有规则或新增, 已生效规则不被机器改写只留修订建议; 跨会话 ≥2 次、或明说重犯、或累计 ≥3 次才升为待审。
5. 人工闸门: review/accept/reject/edit; compile 把生效规则写进 DSH 每轮加载的 `~/.dsh/AGENTS.md` 与项目 `AGENTS.md` 的 `<!-- hx-lessons -->` 段 (默认只打印, `--write` 才写)。
6. report 只看一个数: 规则生效后同一规则又被纠正的次数; 可机判的规则标 hookable, 重犯即建议升级为 PreToolUse hook。

## Alternatives considered

**什么都不做, 继续修旧内核。** 最强理由: 1500+ 测试与大量已踩过的宿主坑都沉淀在旧代码里, 推倒有损失。否决: 六路评估已证明旧内核的「递什么」不看任务、检测召回 0.27、插件停摆 24 天; 这些不是局部 bug, 是方向 (通用检索记忆) 与目标 (行为纠正) 不符, 继续修只会再产出一批与目标无关的指标。

**复用现有 `src/frustration/` 链路, 只换检测器。** 最强理由: 它已有检测/评审/LessonStore/注入, 改动面最小。否决: 它依赖插件实时采集 (停摆即零数据), 存的是单句不含现场, 召回靠词面意图正则 (同类事故词面各异就召不回); 换检测器解决不了这三点。

**直接上 Mem0 / 向量检索类外部记忆。** 最强理由: 成熟、现成。否决: TellOnce (arXiv 2606.13174) 在真实 coding agent 纠正数据上测得 Mem0 遵守率 42.5%, 低于把规则直接放进上下文的 55%; 行为规则需要的是「场景 + 可检查标准」, 不是检索。

## Consequences

- 规则先通过 AGENTS.md 生效, 不需要插件; 场景命中注入 (pre-step) 与 hook 生成作为后续出口, 以重犯率决定是否值得做。
- judge/curate 依赖一个可用的 LLM 端点; 端点不可用时 harvest 仍正常, 候选积压到下次。
- 旧内核暂不删除, 待新闭环跑稳后再归档 (REDESIGN.md 第 7 节)。
