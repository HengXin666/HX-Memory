# hx-lessons 交接状态 (2026-11-30 01:25 +08)

目标: 把 HX-Memory 收缩为「挨骂 → 规则 → 不再犯」闭环。方案见 REDESIGN.md。全部改动未提交、未推送。

## 已完成 (代码)
- `src/lessons/` 新模块 (9 文件): types, store, harvest, prefilter, llm, judge, curate, compile, cli。
  - harvest: 直接读 `~/.dsh/sessions/*/session.v4.jsonl.zstd`, size+mtime 增量; 每条用户消息带 AI 上一轮回复尾部+工具调用、AI 下一轮回复、用户下一句、同会话更早消息、cwd、预设。
  - prefilter: 宽召回 (脏话/纠正句式/标点/重复下令/AI 刚说完成后的短句/上一轮被中断)。
  - judge: OpenAI 兼容接口带现场复判 → isCorrection/durable/category/「禁止X; 改为Y」/trigger/check/scope/repeat/quote。
  - curate: ACE 式增量合并 (批 8 条, 每批落盘); promote 门槛: 跨会话≥2 或明说重犯 或 ≥3 次。
  - compile: 写 `~/.dsh/AGENTS.md` 与 `<cwd>/AGENTS.md` 的 `<!-- hx-lessons:start/end -->` 段; 默认只打印, `--write` 才写; 上限全局 30 / 项目 15。
  - cli: harvest | judge | curate | run | import | review | accept | reject | retire | edit | compile [--write] | report | stats。`node --experimental-strip-types --no-warnings src/lessons/cli.ts <命令>`。
- `tests/lessons/lessons.test.ts` 11 条全绿; `tsc` 对 src/lessons 无错。
- 决策 note: `.agents/notes/implemented/feature/2026-11-29-hx-lessons-frustration-loop.md`, 锚点在 `src/lessons/cli.ts` 的 main 上方; 红线对新文件 0 错误 (54 条待审核是 adapters/dsh 既有 WIP)。
- 2026-11-30 用户指示: 250 条待审规则全部生效 (accept all), 已 `compile --write` 写入 ~/.dsh/AGENTS.md 与 12 个项目 AGENTS.md; 数据目录 ~/.dsh/hx-lessons。

## 全量历史实跑结果 (HX_LESSONS_HOME=.tmp/hxl-test)
- harvest: 2034 会话文件, 6454 条用户消息, 1815 候选; 对人工标注 633 条真纠正召回 616 (97.3%)。
- judge: 1812 条已判 (3 失败), 1384 纠正, 1361 长期, 625 明说重犯。与人工银标重叠 471 条: tp415 fp21 fn7 tn28, 一致 94%。
- 漏召回抽检: 150 条非候选里判官判 90 条为纠正, 但大多是普通指令 → 判官偏松, durable 几乎全 true, 靠 promote 门槛过滤。
- curate 用 flash 免费档太慢 (上游 120 秒截断), 首次全量改为: 4 个子 agent 合并 → `cons_all.json` 450 条 → `import` → 292 条待审 (全局 164, 其余按项目/预设)。
- 全局去重已完成 (231→177), 合并结果 `.tmp/hxl-test/cons_final.json` 已 import; 待审清单在 `.tmp/hxl-test/review.txt`。

## 数据位置
- 仓库 `.tmp/hxl-test/`: candidates.jsonl, verdicts.jsonl, rules.json, cons_all.json, 日志。含原始对话, 勿提交 (.tmp 已 gitignore)。
- 仓库 `.tmp/miss.ts`, `.tmp/t.ts`: 临时脚本, 收尾时删除。
- 沙箱 `/workspace/work/hxm/`: inc.jsonl, cons_*.out.json, cons_*_build.py, global_in.json。

## 接下来
1. (已完成) 待审清单: `.tmp/hxl-test/review.txt`。注意全局规则里有 4 对互相矛盾 (先确认再动手 vs 直接做; 提交前确认 vs 直接提交; 轮询 vs 一次等待; 文档为准 vs 代码为准), 审时二选一。
2. 把待审清单交用户逐条 y/n/e (`accept/reject/edit`); 未经用户确认不 `compile --write`。
3. 用户确认后 `compile --write`, 检查 `~/.dsh/AGENTS.md` 标记段。
4. 收紧判官 durable 口径 (现在几乎全 true); judge 默认模型改为可用端点 (magpie 的 woa 路由 15721 不通, 当前用 numes-ai free)。
5. 定时任务: 每天 `lessons run` 增量, 每周 `lessons report` 看重犯率 (需用户同意再建)。
6. 后置: pre-step 场景注入、hookable 规则生成 PreToolUse hook。
7. 未决: 旧代码是否归档; 是否提交/推送; 删除 .tmp 临时脚本。

## 已知问题
- magpie `woa/deepseek-v4.1-flash` 上游 127.0.0.1:15721 拒连; 面板 judge 配置同样指向它。
- 首次全量合并依赖外部子 agent, curate 只适合每日增量量级。
- 判官会把「开始任务」「yes」这类指令判为纠正。
