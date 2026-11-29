// src/lessons/harvest.ts — 直接读 DSH 会话文件, 不依赖插件是否加载: 插件挂了也不丢数据。
// 会话格式: ~/.dsh/sessions/<cwd-slug>/<session>/session.v4.jsonl.zstd, 每行一个事件。
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as zlib from "node:zlib";
import type { AiTurn, Turn } from "./types.ts";

export const SESSIONS_DIR = process.env.HX_LESSONS_SESSIONS?.trim() || join(homedir(), ".dsh", "sessions");

const TEXT_TAIL = 1500;
const MAX_TOOLS = 30;
const EARLIER_KEEP = 8;

export function listSessionFiles(root = SESSIONS_DIR): string[] {
  const out: string[] = [];
  let dirs: string[] = [];
  try {
    dirs = readdirSync(root);
  } catch {
    return out;
  }
  for (const d of dirs) {
    let subs: string[] = [];
    try {
      subs = readdirSync(join(root, d));
    } catch {
      continue;
    }
    for (const s of subs) {
      const f = join(root, d, s, "session.v4.jsonl.zstd");
      try {
        if (statSync(f).isFile()) out.push(f);
      } catch {
        /* 没有该文件的目录跳过 */
      }
    }
  }
  return out;
}

export function fileStamp(f: string): string {
  const st = statSync(f);
  return `${st.size}:${Math.floor(st.mtimeMs)}`;
}

export function readSessionText(f: string): string {
  const buf = readFileSync(f);
  const z = zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer };
  if (typeof z.zstdDecompressSync === "function") {
    try {
      return z.zstdDecompressSync(buf).toString("utf8");
    } catch {
      /* 写到一半的文件: 退回命令行, 它能吐出已完整的帧 */
    }
  }
  const r = spawnSync("zstd", ["-dc", f], { maxBuffer: 1 << 30 });
  return (r.stdout ?? Buffer.alloc(0)).toString("utf8");
}

type Content = { type?: string; text?: string }[] | string | undefined;

function textOf(content: Content): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((c) => c && c.type === "text" && typeof c.text === "string" && !c.text.trimStart().startsWith("<system-reminder>"))
    .map((c) => c.text as string)
    .join("\n")
    .trim();
}

function toolLine(name: string, rawArgs: unknown): string {
  let args: Record<string, unknown> = {};
  if (typeof rawArgs === "string") {
    try {
      args = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      args = { raw: rawArgs };
    }
  } else if (rawArgs && typeof rawArgs === "object") args = rawArgs as Record<string, unknown>;
  const pick = args.command ?? args.cmd ?? args.path ?? args.file_path ?? args.filePath ?? args.url ?? args.query ?? args.prompt ?? args.raw;
  const detail = typeof pick === "string" ? pick : JSON.stringify(args);
  return `${name}: ${detail.replace(/\s+/g, " ").slice(0, 160)}`;
}

function emptyAi(): AiTurn {
  return { text: "", tools: [], interrupted: false };
}

/**
 * 把一个会话切成「用户消息 + 前后现场」。只收 source.kind=user 的消息; 插件注入、技能目录、系统提醒都不算。
 * 一轮 AI = 两条用户消息之间的全部助手正文与工具调用。
 */
export function parseSession(raw: string, file = ""): Turn[] {
  let sessionId = file.split("/").slice(-2, -1)[0] ?? "";
  let cwd = "";
  let preset = "";
  const turns: Turn[] = [];
  const earlier: string[] = [];
  const seen = new Set<string>();
  let cur: AiTurn = emptyAi();
  let open: Turn | null = null; // 等待填 next 的那条
  let waitingNextUser: Turn | null = null;

  const closeAi = () => {
    if (open) {
      open.next = { ...cur, tools: cur.tools.slice(-MAX_TOOLS) };
      waitingNextUser = open;
      open = null;
    }
  };

  for (const line of raw.split("\n")) {
    if (!line) continue;
    let o: { type?: string; seq?: number; time?: number; data?: Record<string, unknown>; id?: string; cwd?: string };
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    const d = (o.data ?? {}) as Record<string, any>;
    switch (o.type) {
      case "session":
        sessionId = (o.id as string) || sessionId;
        cwd = (o.cwd as string) || cwd;
        break;
      case "agent-preset/selected":
        preset = String(d.agentPreset ?? preset);
        break;
      case "assistant/message": {
        const m = (d.message ?? d) as { content?: Content };
        const t = textOf(m.content);
        if (t) cur.text = t.slice(-TEXT_TAIL);
        break;
      }
      case "tool/call":
        cur.tools.push(toolLine(String(d.name ?? "tool"), d.arguments));
        if (cur.tools.length > MAX_TOOLS * 2) cur.tools = cur.tools.slice(-MAX_TOOLS);
        break;
      case "turn/end": {
        const kind = (d.reason as { kind?: string } | undefined)?.kind;
        if (kind && kind !== "completed") cur.interrupted = true;
        break;
      }
      case "user/message": {
        const m = (d.message ?? d) as { content?: Content; source?: { kind?: string }; id?: string };
        const kind = m.source?.kind;
        if (kind !== undefined && kind !== "user") break;
        const text = textOf(m.content);
        if (!text) break;
        const key = m.id ?? text.slice(0, 200);
        if (seen.has(key)) break;
        seen.add(key);
        closeAi();
        const waiting = waitingNextUser as Turn | null; // 在 closeAi 闭包里赋值, TS 的窄化看不到
        if (waiting) {
          waiting.nextUser = text.slice(0, 600);
          waitingNextUser = null;
        }
        const t: Turn = {
          id: `${sessionId}#${o.seq ?? turns.length}`,
          sessionId,
          cwd,
          preset,
          time: o.time ?? 0,
          text: text.slice(0, 4000),
          prev: { ...cur, tools: cur.tools.slice(-MAX_TOOLS) },
          next: null,
          nextUser: "",
          earlierUser: earlier.slice(-EARLIER_KEEP),
        };
        turns.push(t);
        earlier.push(text.slice(0, 300));
        open = t;
        cur = emptyAi();
        break;
      }
      default:
        break;
    }
  }
  closeAi();
  return turns;
}
