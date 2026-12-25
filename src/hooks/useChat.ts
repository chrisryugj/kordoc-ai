import { useCallback, useRef, useState } from "react";
import type { ChatMessage, Citation } from "../lib/contract";
import { errorText, isAbort, rpc } from "../lib/rpc";
import { markWork } from "../lib/quit";

export interface ChatItem {
  role: "user" | "assistant";
  content: string;
  citations?: Citation[];
  /** 숫자가 있는데 근거 번호를 달지 않은 문장 */
  unsupported?: string[];
  redacted?: number;
  /** 문서가 길어 질문과 가까운 부분만 읽고 답했다 */
  partial?: boolean;
  /** 문서에 화면에 보이지 않는 글이 있다는 알림 (한 대화에 처음 한 번) */
  unseen?: string;
  error?: string;
  pending?: boolean;
}

/** 이어 보낼 앞 대화. 답이 실패·멈춘 질문 뒤에는 같은 역할 차례가 연달아 남는다 → 하나로 합친다
 *  (차례가 번갈아 와야 받는 서버가 거절하지 않게). 답을 못 받은 마지막 질문은 뺀다: 엔진이 새 질문을 사용자 차례로 붙인다 */
export function chatHistory(items: ChatItem[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const i of items) {
    if (i.error || i.pending || !i.content.trim()) continue;
    const prev = out[out.length - 1];
    if (prev?.role === i.role) out[out.length - 1] = { role: i.role, content: `${prev.content}\n\n${i.content}` };
    else out.push({ role: i.role, content: i.content });
  }
  if (out[out.length - 1]?.role === "user") out.pop();
  return out;
}

/** 문서와 대화 (ai_chat) — 토큰을 받는 대로 마지막 답에 이어 붙인다 */
export function useChat(paths: string[]) {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [busy, setBusy] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const patchLast = (fn: (it: ChatItem) => ChatItem) =>
    setItems((prev) => (prev.length ? [...prev.slice(0, -1), fn(prev[prev.length - 1])] : prev));

  /** 보냈으면 true — 답을 받는 중이거나 빈 질문이면 false (부른 쪽은 true 일 때만 입력칸을 비운다) */
  const send = useCallback(async (question: string): Promise<boolean> => {
    const q = question.trim();
    // 답을 받는 중 Enter 를 또 누르면 요청이 둘 돌고 토큰이 섞인다
    if (!q || !paths.length || ctrl.current) return false;
    const history = chatHistory(itemsRef.current);
    setItems((prev) => [...prev, { role: "user", content: q }, { role: "assistant", content: "", pending: true }]);
    const ac = new AbortController();
    ctrl.current = ac;
    setBusy(true);
    // 답을 받는 중에 완전 종료를 누르면 묻지 않고 꺼졌다: 요약·다듬기(useTask)처럼 도는 동안 이름을 적어 둔다
    const unmark = markWork("문서에 묻기");
    // 대화 지우기(reset) 뒤에 옛 요청의 늦은 글자·끝 처리가 새로 시작한 답에 섞이거나 busy 를 끄지 않게: 아직 이 요청일 때만 고친다
    const mine = () => ctrl.current === ac;
    try {
      const res = await rpc("ai_chat", { paths, question: q, history }, {
        signal: ac.signal,
        onToken: (t) => { if (mine()) patchLast((it) => ({ ...it, content: it.content + t })); },
      });
      if (mine()) patchLast(() => ({ role: "assistant", content: res.answer, citations: res.citations, unsupported: res.unsupported, redacted: res.redacted, partial: res.partial, unseen: itemsRef.current.some((i) => i.unseen === res.unseen) ? undefined : res.unseen }));
    } catch (e) {
      if (mine()) patchLast((it) => ({ ...it, pending: false, error: isAbort(e) ? "답을 멈췄습니다" : errorText(e) }));
    } finally {
      unmark();
      if (mine()) { ctrl.current = null; setBusy(false); }
    }
    return true;
  }, [paths]);

  const stop = useCallback(() => ctrl.current?.abort(), []);
  const reset = useCallback(() => { ctrl.current?.abort(); ctrl.current = null; setBusy(false); setItems([]); }, []);

  return { items, busy, send, stop, reset };
}
