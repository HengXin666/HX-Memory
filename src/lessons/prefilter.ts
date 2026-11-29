// src/lessons/prefilter.ts — 第一层: 宽召回, 只管不漏。准不准交给第二层带上下文的判官。

const ANGER = /(傻逼|傻屌|傻b|sb[^a-z]|蠢|操你|草你|妈的|妈逼|他妈|你妈|tmd|垃圾|废物|狗屎|放屁|滚|有病|脑子|弱智|智障|白痴|无语|离谱|气死|烦死|什么鬼|搞什么|搞些什么|搞什么飞机|你在干嘛|你在干什么|干嘛呢)/i;
const CORRECTION = /(我不是说|不是说了|我说了|我都说了|说了多少|说过|跟你说|强调|又是|又在|又来|又给|为什么又|怎么又|还是不|还是没|一直在|总是|别再|不要再|别给我|谁让你|谁叫你|谁允许|禁止|不准|不许|不要乱|乱改|瞎|听不懂|听不听|到底|根本|完全不|不对|错了|搞错|理解错|不是这个|不是这样|你确定|你自己不会|你自己去|你不会|凭什么|有什么根据|停下|停止|^停|别做|你为什么|为什么不|为什么要|没用|没有用|不行|不能用|还是不行|看不清|难看|丑|廉价)/;
const PUNCT = /(？？|\?\?|！！|!!|。。。)/;
const DONE_CLAIM = /(已完成|完成了|搞定|已修复|修好了|已经修|全部通过|通过了|✅|done|fixed|all green)/i;

export interface Signals {
  anger: boolean;
  correction: boolean;
  punct: boolean;
  repeatedAsk: boolean;
  afterDoneShort: boolean;
  interrupted: boolean;
}

function bigrams(s: string): Set<string> {
  const t = s.replace(/\s+/g, "");
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

export function overlap(a: string, b: string): number {
  const A = bigrams(a);
  const B = bigrams(b);
  if (A.size === 0 || B.size === 0) return 0;
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n / Math.min(A.size, B.size);
}

export function signals(t: { text: string; prev: { text: string; interrupted: boolean }; earlierUser: string[] }): Signals {
  const text = t.text;
  const head = text.slice(0, 1500);
  return {
    anger: ANGER.test(head),
    correction: CORRECTION.test(head),
    punct: PUNCT.test(head),
    repeatedAsk: text.length >= 12 && text.length <= 600 && t.earlierUser.some((e) => overlap(text, e) >= 0.6),
    afterDoneShort: text.length <= 60 && DONE_CLAIM.test(t.prev.text.slice(-600)),
    interrupted: t.prev.interrupted,
  };
}

/** 有没有资格送判官。长篇粘贴 (任务单/日志) 除非带脏话, 否则不送。 */
export function isCandidate(t: { text: string; prev: { text: string; interrupted: boolean }; earlierUser: string[] }): boolean {
  const s = signals(t);
  // 会话第一句没有「AI 上一步」可对照, 只有带脏话时才送 (多半在骂上一个会话)。
  if (!t.prev.text && !s.anger) return false;
  if (t.text.length > 2500 && !s.anger) return false;
  return s.anger || s.correction || s.punct || s.repeatedAsk || s.afterDoneShort || s.interrupted;
}
