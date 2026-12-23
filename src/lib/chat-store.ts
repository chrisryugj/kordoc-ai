/**
 * AI 대화 기록 — 대화(세션)마다 요청·진행·결과와 모델에 이어 보낼 대화(events)를 이 PC 화면 저장소에 둔다.
 * 목록(제목·시각)과 본문을 따로 둬서 목록을 그릴 때 본문을 다 읽지 않는다. 본창·문서 카드 창이 같은 저장소를 쓴다.
 * 저장소를 못 쓰면(가득 참 등) 이번 실행 동안만 기억한다.
 */

import type { AgentTurn } from "../hooks/useWorkAgent";
import { trimHistory, type AgentEvent } from "./hwp-agent/loop";

export interface ChatMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** 우클릭 문서 카드 창에서 시작한 대화 */
  from?: "card";
}

export interface ChatBody {
  paths: string[];
  turns: AgentTurn[];
  events: AgentEvent[];
}

const INDEX = "kordoc-chats";
const BODY = (id: string) => `kordoc-chat:${id}`;
/** 깨진 목록 원문을 옮겨 두는 자리 */
const BROKEN = "kordoc-chats.broken";
const MAX_BROKEN_CHARS = 100_000;
/** 오래된 대화부터 지운다 */
export const MAX_CHATS = 60;
/** 제목 글자 수 (첫 요청을 줄여 쓴다) */
const TITLE_MAX = 40;

export function newChatId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** 첫 요청 → 대화 제목: 줄바꿈을 걷고 앞부분만 */
export function titleOf(request: string): string {
  const one = request.replace(/\s+/g, " ").trim();
  return one.length > TITLE_MAX ? `${one.slice(0, TITLE_MAX - 1)}…` : one || "새 대화";
}

const byRecent = (a: ChatMeta, b: ChatMeta) => b.updatedAt - a.updatedAt;
const isMeta = (c: unknown): c is ChatMeta => !!c && typeof c === "object" && typeof (c as ChatMeta).id === "string" && typeof (c as ChatMeta).title === "string" && Number.isFinite((c as ChatMeta).updatedAt);

/** 깨진 목록(JSON 아님·배열 아님·줄 꼴 틀림)에서 목록을 다시 세운다: id 가 있는 줄은 쓸 수 있는 값만 남기고,
 *  틀린 값과 목록에 없는 대화는 남아 있는 본문에서(제목은 첫 요청, 차례는 요청 시각). 읽지 못하는 본문은 넣지도 지우지도 않는다 */
function rebuild(rows: unknown[]): ChatMeta[] {
  const out = new Map<string, ChatMeta>();
  const add = (id: string, row: Partial<ChatMeta> = {}) => {
    if (!id || out.has(id)) return;
    const turns = loadChat(id)?.turns ?? [];
    const title = typeof row.title === "string" && row.title.trim() ? row.title : turns.length ? titleOf(String(turns[0].request ?? "")) : "";
    if (!title) return;
    const at = (v: unknown, from: number | undefined) => (Number.isFinite(v) ? (v as number) : Number.isFinite(from) ? from! : 0);
    out.set(id, { id, title, createdAt: at(row.createdAt, turns[0]?.startedAt), updatedAt: at(row.updatedAt, turns.at(-1)?.startedAt), ...(row.from === "card" ? { from: "card" as const } : {}) });
  };
  for (const r of rows) if (r && typeof r === "object" && typeof (r as ChatMeta).id === "string") add((r as ChatMeta).id, r as Partial<ChatMeta>);
  try {
    for (let i = 0; i < localStorage.length; i++) add(chatIdOf(localStorage.key(i)) ?? "");
  } catch { /* 본문을 훑지 못하면 살린 줄만 */ }
  return [...out.values()].sort(byRecent);
}

/** 목록을 읽는다. 깨져 있으면 다시 세운 목록과 깨진 원문(broken)을 돌려준다 */
function readIndex(): { list: ChatMeta[]; broken?: string } {
  let raw: string | null;
  try { raw = localStorage.getItem(INDEX); } catch { return { list: [] }; }
  if (raw === null) return { list: [] };
  let v: unknown = null;
  try { v = JSON.parse(raw); } catch { /* 아래에서 다시 세운다 */ }
  if (Array.isArray(v) && v.every(isMeta)) return { list: v.sort(byRecent) };
  return { list: rebuild(Array.isArray(v) ? v : []), broken: raw };
}

/** 깨진 목록은 옮겨 두고(kordoc-chats.broken) 다시 세운 목록으로 바꿔 쓴다: 그대로 두면 대화 목록이 비어 보이고
 *  그 뒤 어떤 대화도 저장되지 않았다(목록에 줄이 없어 지워서 고칠 길도 없다). 설정·받은 공문 목록의 깨짐 처리와 같은 생각 */
function healedIndex(): ChatMeta[] {
  const { list, broken } = readIndex();
  if (broken !== undefined) saveIndex(list, broken);
  return list;
}

export function loadChats(): ChatMeta[] {
  return healedIndex();
}

function saveIndex(list: ChatMeta[], broken?: string) {
  const sorted = [...list].sort(byRecent);
  try {
    // 깨진 원문은 가장 최근 것 하나만 남긴다 (자리가 없어 못 남겨도 새 목록은 쓴다)
    if (broken !== undefined) try { localStorage.setItem(BROKEN, broken.slice(0, MAX_BROKEN_CHARS)); } catch { /* 무시 */ }
    localStorage.setItem(INDEX, JSON.stringify(sorted.slice(0, MAX_CHATS)));
  } catch {
    return false;
  }
  for (const old of sorted.slice(MAX_CHATS)) removeBody(old.id);
  return true;
}

function removeBody(id: string) {
  try { localStorage.removeItem(BODY(id)); } catch { /* 무시 */ }
}

/** 저장소 키 → 대화 id (본문 키가 아니면 null) */
export function chatIdOf(key: string | null): string | null {
  return key?.startsWith("kordoc-chat:") ? key.slice("kordoc-chat:".length) : null;
}

/** liveSince: 이 시각 뒤에 시작한 요청은 다른 창(문서 카드·본창)에서 도는 중이라 그대로 둔다 */
export function loadChat(id: string, liveSince = Infinity): ChatBody | null {
  try {
    const raw = localStorage.getItem(BODY(id));
    if (!raw) return null;
    const b = JSON.parse(raw) as ChatBody;
    // 앱이 꺼질 때 돌던 요청은 멈춘 것으로 보인다
    const turns = (b.turns ?? []).map((t) => (t.state === "running" && !(t.startedAt >= liveSince) ? { ...t, state: "stopped" as const, text: t.text || "앱이 꺼져서 멈췄습니다." } : t));
    return { paths: b.paths ?? [], turns, events: b.events ?? [] };
  } catch {
    return null;
  }
}

/** 본문과 목록을 함께 쓴다. 목록은 매번 저장소에서 다시 읽어 다른 창이 쓴 대화를 덮지 않는다 */
/** 한 대화에 남길 요청 수와 크기 상한 — 오래 쓴 대화 하나가 저장소를 다 차지해 다른 대화까지 지워지지 않게 (모델에 보내는 대화는 loop 의 HISTORY_CHARS 로 따로 줄인다) */
export const MAX_TURNS = 60;
const MAX_BODY_CHARS = 600_000;
const MAX_TEXT = 20_000;

/** 저장하는 도구 결과 한 건의 글자 상한 (문서 읽기 결과는 문서 전문이라 수십만 자가 된다) */
const MAX_TOOL_OUT = 4_000;

/** 모델에 이어 보낼 대화의 저장본 — 도구 결과는 앞부분만, 길이는 다음 요청에 실제로 이어 보낼 만큼만(loop 의 trimHistory 와 같은 기준).
 *  이것을 줄이지 않으면 큰 문서를 한 번 읽은 대화가 저장소를 다 차지해, 화면에 보이는 요청이 잘려 나가거나 다른 대화가 지워진다 */
function fitEvents(events: AgentEvent[]): AgentEvent[] {
  const copy = events.map((e): AgentEvent => (e.role === "tool"
    ? { ...e, results: e.results.map((r) => (r.output.length > MAX_TOOL_OUT ? { ...r, output: `${r.output.slice(0, MAX_TOOL_OUT)}…(줄임)` } : r)) }
    : { ...e }));
  trimHistory(copy);
  return copy;
}

/** 오래된 요청부터 덜고, 아주 긴 답 글은 앞부분만 남긴다 */
export function fitBody(body: ChatBody): ChatBody {
  const turns = body.turns.slice(-MAX_TURNS).map((t) => (t.text.length > MAX_TEXT ? { ...t, text: `${t.text.slice(0, MAX_TEXT)}…` } : t));
  const out = { ...body, turns, events: fitEvents(body.events) };
  // 그래도 크면 화면에 보이는 요청보다 모델 기억을 먼저 버린다 (기억은 다음 요청에서 다시 쌓인다)
  if (JSON.stringify(out).length <= MAX_BODY_CHARS) return out;
  out.events = [];
  // 요청 한 건을 덜 때마다 전체를 다시 직렬화하지 않고 그 요청과 뒤 쉼표의 길이만 뺀다.
  let chars = JSON.stringify(out).length;
  let first = 0;
  while (chars > MAX_BODY_CHARS && first < turns.length - 1) chars -= JSON.stringify(turns[first++]).length + 1;
  return { ...out, turns: turns.slice(first) };
}

/** 용량 부족으로 쓰지 못해도 다른 대화를 지우지 않는다. 목록 갱신이 실패하면 방금 쓴 본문도 되돌린다. */
export function saveChat(meta: ChatMeta, body: ChatBody): boolean {
  const key = BODY(meta.id);
  if ((body.turns.at(-1)?.request.length ?? 0) > MAX_BODY_CHARS) return false;
  const { list, broken } = readIndex();
  try {
    const value = JSON.stringify(fitBody(body));
    if (value.length > MAX_BODY_CHARS) return false;
    const previous = localStorage.getItem(key);
    localStorage.setItem(key, value);
    if (saveIndex([meta, ...list.filter((c) => c.id !== meta.id)], broken)) return true;
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  } catch {
    // 저장소에 접근할 수 없으면 화면에서 알리고 대화는 메모리에 남긴다
  }
  return false;
}

export function renameChat(id: string, title: string) {
  const t = title.replace(/\s+/g, " ").trim();
  if (!t) return;
  const { list, broken } = readIndex();
  saveIndex(list.map((c) => (c.id === id ? { ...c, title: t } : c)), broken);
}

export function deleteChat(id: string) {
  // 목록을 먼저 읽는다: 깨진 목록이면 본문으로 다시 세우는데, 지울 본문을 먼저 지우면 다른 대화만 남는다
  const { list, broken } = readIndex();
  removeBody(id);
  saveIndex(list.filter((c) => c.id !== id), broken);
}

/** 목록 묶음: 오늘·어제·지난 7일·지난 30일·그 전 */
export function groupOf(at: number, now = Date.now()): string {
  const day = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const diff = Math.round((day(now) - day(at)) / 86_400_000);
  if (diff <= 0) return "오늘";
  if (diff === 1) return "어제";
  if (diff < 7) return "지난 7일";
  if (diff < 30) return "지난 30일";
  return "그 전";
}
