// src/lessons/llm.ts — OpenAI 兼容 chat/completions, 零依赖。默认走本机 magpie 网关。
export interface LlmConfig {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
}

export function llmConfig(env = process.env): LlmConfig {
  return {
    baseUrl: (env.HX_LESSONS_BASE_URL?.trim() || "http://127.0.0.1:3425/v1").replace(/\/+$/, ""),
    model: env.HX_LESSONS_MODEL?.trim() || "numes-ai/deepseek/deepseek-v4.1-flash:free",
    apiKey: env.HX_LESSONS_API_KEY?.trim() || env.MAGPIE_GATEWAY_KEY?.trim() || "",
    timeoutMs: Number(env.HX_LESSONS_TIMEOUT_MS) > 0 ? Number(env.HX_LESSONS_TIMEOUT_MS) : 120_000,
  };
}

/** 从回复里抠出第一个 JSON 对象/数组 (模型常包 ```json)。 */
export function extractJson(text: string): unknown {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fence?.[1] ?? text).trim();
  const start = body.search(/[[{]/);
  if (start < 0) throw new Error("回复里没有 JSON");
  const open = body[start];
  const close = open === "[" ? "]" : "}";
  const end = body.lastIndexOf(close);
  return JSON.parse(body.slice(start, end + 1));
}

export async function chatJson(system: string, user: string, cfg = llmConfig(), retries = 2): Promise<unknown> {
  let last: unknown;
  for (let i = 0; i <= retries; i++) {
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
      const r = await fetch(cfg.baseUrl + "/chat/completions", {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(cfg.timeoutMs),
        body: JSON.stringify({
          model: cfg.model,
          temperature: 0,
          reasoning_effort: "low",
          max_tokens: 8000,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
      });
      const j = (await r.json()) as { choices?: { message?: { content?: string | null } }[]; error?: { message?: string } };
      const content = j.choices?.[0]?.message?.content;
      if (!r.ok || !content) throw new Error(j.error?.message ?? `HTTP ${r.status} 无正文`);
      return extractJson(content);
    } catch (e) {
      last = e;
      await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** 固定并发跑一批任务, 单个失败不影响别的。 */
export async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<(R | Error)[]> {
  const out: (R | Error)[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      try {
        out[i] = await fn(items[i] as T, i);
      } catch (e) {
        out[i] = e instanceof Error ? e : new Error(String(e));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, n) }, worker));
  return out;
}
