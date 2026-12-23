/** 받은 공문 한 줄 + 펼친 자세히 보기 (요청 전체·문서 정보·기한 고치기·메모·열기·회신·빼기) */

import { memo, useEffect, useRef, useState } from "react";
import { Check, ChevronRight, ExternalLink, Reply, Scale, Trash2 } from "lucide-react";
import { useFileMenu } from "../common/file-menu";
import { useApp } from "../../state/app";
import { stem } from "../../lib/format";
import { rpc } from "../../lib/rpc";
import type { RpcResult } from "../../lib/contract";
import { useTask } from "../../hooks/useTask";
import { Button } from "../ui/Button";
import { ConfirmRemove } from "../ui/ConfirmRemove";
import { ErrorLine, Working } from "../common/Status";
import { LawResults } from "../workbench/tools/LawResults";
import { useReply } from "../workbench/reply";
import { autoDue, dueBadge, dueShift, dueText, dueTimeOf, dueToSave, dueWithTime, type InboxItem, type OffDays } from "./dday";

export type InboxPatch = { status?: "todo" | "done"; due?: string | null; note?: string };

/** 부르는 쪽은 공문마다 새 함수를 만들지 말고 id 를 받는 함수 하나를 넘긴다: 줄은 memo 라 받은 값이 같으면 다시 그리지 않는다
 *  (끝냄 하나를 누를 때마다 3,000줄을 모두 다시 그렸다) */
interface Props {
  item: InboxItem;
  open: boolean;
  today: string;
  /** 근무일 셈에서 뺄 공휴일 */
  off?: OffDays;
  onToggle: (id: string) => void;
  onUpdate: (id: string, patch: InboxPatch) => void;
  onRemove: (item: InboxItem) => void;
}

export const InboxRow = memo(function InboxRow({ item, open, today, off, onToggle: toggleId, onUpdate: updateId, onRemove: removeItem }: Props) {
  const onToggle = () => toggleId(item.id);
  const onUpdate = (patch: InboxPatch) => updateId(item.id, patch);
  const onRemove = () => removeItem(item);
  const done = item.status === "done";
  const badge = item.due && !done ? dueBadge(item.due, today, off) : null;
  // 쉬는 날 기한의 실제 처리 기한은 글로 (말풍선에만 있었다)
  const shift = item.due && !done ? dueShift(item.due, today, off) : undefined;
  const first = item.requests[0];
  const more = item.requests.length - 1;
  const title = item.title || stem(item.name);
  // AI 가 꺼져 있으면 서식함의 표준 기안문으로 (AI 필요 화면으로 보내지 않는다)
  const { aiOn, start, tip } = useReply();
  const reply = () => start(item.path);
  // 펼친 칸·문서 보기 머리와 같은 말로
  const replyLabel = aiOn ? "회신 쓰기" : "서식으로 회신 쓰기";
  const menu = useFileMenu();
  // 우클릭 "목록에서 빼기…": 줄을 펼치고 묻는 줄을 띄운다 (메모·기한까지 지워지니 메뉴에서 바로 빼지 않는다)
  const [askRemove, setAskRemove] = useState(0);
  // 접었다 다시 펼칠 때 묻는 줄이 또 뜨지 않게
  useEffect(() => { if (!open) setAskRemove(0); }, [open]);
  // 인용 법령 확인은 누를 때만 (넣을 때마다 법제처에 묻지 않는다). 기준 날짜는 이 공문의 시행일.
  // 줄이 쥔다: 확인하는 동안 접었다 펴도 결과가 남는다. 줄이 사라지면(보기 바꿈·빼기) 도는 확인을 끊는다
  const law = useTask<RpcResult<"law_check">>();
  const checkLaw = () => void law.run(({ signal, onProgress }) => rpc("law_check", { path: item.path, ...(item.sent_date ? { as_of: item.sent_date } : {}) }, { signal, onProgress }));
  useEffect(() => law.cancel, [law.cancel]);
  const onMenu = (e: React.MouseEvent) => menu.open(e, item.path, {
    before: [
      { label: replyLabel, icon: <Reply size={14} />, onClick: reply },
      { label: done ? "할 일로 되돌리기" : "끝냄으로 표시", icon: <Check size={14} />, onClick: () => onUpdate({ status: done ? "todo" : "done" }) },
      { label: open ? "자세히 보기 접기" : "자세히 보기", icon: <ChevronRight size={14} />, onClick: onToggle },
    ],
    after: [{ label: "목록에서 빼기…", icon: <Trash2 size={14} />, danger: true, onClick: () => { if (!open) onToggle(); setAskRemove((n) => n + 1); } }],
  });

  return (
    <>
      {/* 줄 어디를 눌러도 펼친다 (단추·끝냄 칸은 제 할 일만). 키보드는 제목 단추로 */}
      <tr className="kd-inbox-row" data-done={done} data-open={open} onContextMenu={onMenu}
        onClick={(e) => { if (!(e.target as HTMLElement).closest("button, input, label, a")) onToggle(); }}>
        <td>
          {item.due ? (
            <span className="kd-inbox-due">
              {badge && <span className="kd-badge kd-num" data-tone={badge.tone} data-tip={badge.tip}>{badge.label}</span>}
              <span className="kd-small kd-num kd-muted">{dueWithTime(item.due, dueTimeOf(item), today)}</span>
              {shift && <span className="kd-small kd-num">{shift}</span>}
            </span>
          ) : <span className="kd-small kd-muted">기한 없음</span>}
        </td>
        <td>
          <button type="button" className="kd-inbox-toggle" aria-expanded={open} aria-controls={`inbox-${item.id}`} onClick={onToggle}>
            <ChevronRight size={14} className="kd-inbox-chev" aria-hidden="true" />
            <span className="kd-inbox-title">{title}</span>
          </button>
          <span className="kd-row-desc kd-inbox-from-inline">{item.sender ?? "보낸 곳 모름"}</span>
        </td>
        <td className="kd-inbox-c-from">
          <span className="block">{item.sender ?? "보낸 곳 모름"}</span>
          {item.doc_number && <span className="kd-row-desc block">{item.doc_number}</span>}
        </td>
        <td>
          {first ? (
            <>
              <span className="kd-inbox-req">{first.text}</span>
              {more > 0 && <span className="kd-row-desc block">외 {more}건</span>}
            </>
          ) : <span className="kd-small kd-muted">요청 문장을 찾지 못했습니다</span>}
        </td>
        <td>
          <label className="kd-check kd-inbox-check">
            <input type="checkbox" checked={done} onChange={(e) => onUpdate({ status: e.target.checked ? "done" : "todo" })} aria-label={`${title} 끝냄`} />
            <span>끝냄</span>
          </label>
        </td>
        <td className="text-right">
          <Button variant="secondary" size="sm" onClick={reply} data-tip={tip}><Reply size={13} /> {replyLabel}</Button>
        </td>
      </tr>
      {open && (
        <tr className="kd-inbox-detail" id={`inbox-${item.id}`}>
          <td colSpan={6}>
            <InboxDetail item={item} today={today} done={done} onUpdate={onUpdate} onRemove={onRemove} onReply={reply} replyLabel={replyLabel} replyTip={tip} askRemove={askRemove} law={law} checkLaw={checkLaw} />
          </td>
        </tr>
      )}
    </>
  );
});

function InboxDetail({ item, today, done, onUpdate, onRemove, onReply, replyLabel, replyTip, askRemove, law, checkLaw }: {
  item: InboxItem; today: string; done: boolean; onUpdate: (p: InboxPatch) => void; onRemove: () => void; onReply: () => void; replyLabel: string; replyTip: string; askRemove: number;
  law: ReturnType<typeof useTask<RpcResult<"law_check">>>; checkLaw: () => void;
}) {
  const { openDocs } = useApp();
  const auto = autoDue(item);
  const manual = (item.due ?? "") !== (auto ?? "");
  const [due, setDue] = useState(item.due ?? "");
  const [note, setNote] = useState(item.note ?? "");
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => setDue(item.due ?? ""), [item.due]);
  // 메모 칸에 초점이 있는 동안에는 저장한 답으로 칸을 덮지 않는다: 엔진은 앞뒤 빈칸을 떼어 적어, 낱말 사이에서 멈춘 사이 끝의 빈칸이 사라졌다
  const noteBox = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (document.activeElement === noteBox.current) return;
    setNote(item.note ?? "");
    noteSent.current = (item.note ?? "").trim();
  }, [item.note]);
  // 저장을 기다리는 날짜. 줄을 접거나 끝냄을 눌러 이 칸이 사라져도 버리지 않고 그때 저장한다 (고른 날짜가 조용히 사라지지 않게)
  const pendingDue = useRef<string | null>(null);
  const save = useRef(onUpdate);
  save.current = onUpdate;
  // 메모는 치다가 멈추면(0.8초) 저장하고, 칸을 벗어나거나 칸이 사라질 때 남은 글을 저장한다.
  // 칸을 벗어날 때만 저장하던 때는 초점을 둔 채 앱을 끄거나 단축키로 다른 화면에 갔다가 끄면 친 글이 사라졌다
  const noteTimer = useRef<number | undefined>(undefined);
  const noteNow = useRef(note);
  noteNow.current = note;
  /** 마지막으로 보낸 메모 (같은 글을 또 보내지 않게: 뺀 공문에 또 보내면 "바꾸지 못했습니다"가 뜬다) */
  const noteSent = useRef((item.note ?? "").trim());
  const saveNote = () => {
    window.clearTimeout(noteTimer.current);
    const v = noteNow.current;
    if (v.trim() === noteSent.current) return;
    noteSent.current = v.trim();
    save.current({ note: v });
  };
  const changeNote = (v: string) => {
    setNote(v);
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(saveNote, 800);
  };
  useEffect(() => () => {
    window.clearTimeout(timer.current);
    if (pendingDue.current !== null) save.current({ due: pendingDue.current });
    saveNote();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 기다리던 날짜를 버린다: 날짜를 고르고 0.6초 안에 "기한 지우기"·"뽑은 기한으로"를 누르면 그 일이 먼저 저장되고,
  // 기다리던 날짜가 뒤따라 저장돼 지운 기한이 되살아났다
  const dropPendingDue = () => {
    window.clearTimeout(timer.current);
    pendingDue.current = null;
  };
  // 날짜 칸은 다 고친 뒤 한 번만 저장 (무엇을 저장할지는 dueToSave)
  const changeDue = (v: string, partial: boolean) => {
    setDue(v);
    dropPendingDue();
    const next = dueToSave(v, partial, item.due);
    if (next !== null) {
      pendingDue.current = next;
      timer.current = window.setTimeout(() => { pendingDue.current = null; onUpdate({ due: next }); }, 600);
    }
  };

  return (
    <div className="kd-inbox-more">
      <section aria-label="요청 사항">
        <h3 className="kd-label">요청 사항</h3>
        {item.requests.length ? (
          <ol className="kd-inbox-reqs">
            {item.requests.map((r, i) => (
              <li key={i}>
                <span>{r.text}</span>
                {r.due && <span className="kd-small kd-muted kd-num"> ({dueWithTime(r.due, r.due_time, today)}까지)</span>}
              </li>
            ))}
          </ol>
        ) : <p className="kd-small kd-muted mt-1">요청 문장을 찾지 못했습니다. 기한은 오른쪽에서 직접 넣으세요.</p>}
        {/* 시행일을 못 읽은 공문의 연도 없는 기한("1. 5.까지")은 넣은 날 앞뒤로 짐작한 것이다: 늦게 넣은 공문은 다음 해로 잡힐 수 있어 알린다 */}
        {!item.sent_date && item.requests.some((r) => r.due) && (
          <p className="kd-small kd-muted mt-1" data-inbox-guess>시행일을 문서에서 찾지 못해 넣은 날 기준으로 계산했습니다. 연도 없이 적힌 기한이면 연도가 맞는지 확인하세요.</p>
        )}
      </section>

      <section aria-label="문서 정보">
        <h3 className="kd-label">문서</h3>
        <dl className="kd-dl kd-inbox-dl">
          <div><dt>보낸 곳</dt><dd>{item.sender ?? "모름"}</dd></div>
          <div><dt>문서번호</dt><dd>{item.doc_number ?? "모름"}</dd></div>
          <div><dt>시행일</dt><dd className="kd-num">{item.sent_date ? dueText(item.sent_date, today) : "모름"}</dd></div>
          <div><dt>파일</dt><dd className="kd-path">{item.name}</dd></div>
        </dl>
      </section>

      <section aria-label="기한과 메모" className="kd-inbox-edit">
        <label className="kd-label" htmlFor={`due-${item.id}`}>기한</label>
        {/* 상한이 없으면 연도 칸이 여섯 자리까지 받아 "20261224"를 이어 칠 때 202612년이 된다: 네 자리에서 월 칸으로 넘어가게 */}
        <input id={`due-${item.id}`} type="date" max="9999-12-31" className="kd-input kd-num" value={due} onChange={(e) => changeDue(e.target.value, e.target.validity.badInput)} />
        <span className="kd-small flex flex-wrap gap-x-3">
          {manual && <button type="button" className="kd-link" onClick={() => { dropPendingDue(); setDue(item.due ?? ""); onUpdate({ due: null }); }}>{auto ? `뽑은 기한(${dueText(auto, today)})으로` : "기한 없음으로"}</button>}
          {item.due && <button type="button" className="kd-link" onClick={() => { dropPendingDue(); setDue(item.due ?? ""); onUpdate({ due: "" }); }}>기한 지우기</button>}
          {!manual && !item.due && <span className="kd-muted">기한이 있으면 날짜를 고르세요</span>}
        </span>
        <label className="kd-label mt-2" htmlFor={`note-${item.id}`}>메모</label>
        <textarea ref={noteBox} id={`note-${item.id}`} className="kd-textarea" rows={2} value={note} placeholder="담당자, 진행 상황 등" maxLength={2000}
          onChange={(e) => changeNote(e.target.value)} onBlur={saveNote} />
        <span className="kd-field-hint">치다가 멈추면 저장합니다. 2,000자까지 적습니다.</span>
      </section>

      <div className="kd-inbox-acts">
        <Button variant="secondary" size="sm" onClick={() => openDocs([item.path])} data-tip="문서 보기에서 본문을 읽고 검토·내보내기를 합니다."><ExternalLink size={13} /> 열기</Button>
        <Button size="sm" onClick={onReply} data-tip={replyTip}><Reply size={13} /> {replyLabel}</Button>
        <Button variant="secondary" size="sm" onClick={() => onUpdate({ status: done ? "todo" : "done" })}>{done ? "할 일로 되돌리기" : "끝냄으로 표시"}</Button>
        <Button variant="secondary" size="sm" onClick={checkLaw} disabled={law.busy}
          data-tip={`공문이 인용한 법령을 법제처 원문과 맞춰 봅니다.${item.sent_date ? ` 시행일(${dueText(item.sent_date, today)}) 당시 조문과 지금 조문도 견줍니다.` : ""}`}><Scale size={13} /> 인용 법령 확인</Button>
        <span className="flex-1" />
        {/* 적어 둔 메모·고친 기한도 함께 사라지므로 한 번 묻는다 */}
        <ConfirmRemove ask="목록에서 뺄까요? 메모·기한도 지워집니다. 파일은 그대로입니다." verb="빼기" onConfirm={onRemove} openSignal={askRemove}>
          {(open) => <Button variant="ghost" size="sm" onClick={open} data-tip="접수함 목록에서만 뺍니다. 파일은 그대로 둡니다."><Trash2 size={13} /> 목록에서 빼기</Button>}
        </ConfirmRemove>
      </div>

      {(law.busy || law.result || law.error) && (
        <section className="kd-inbox-law" aria-label="인용 법령 확인">
          <h3 className="kd-label">인용 법령 확인</h3>
          {law.busy && <Working label="법령 인용을 확인하는 중" progress={law.progress} onCancel={law.cancel} />}
          <ErrorLine message={law.error} />
          {law.result && <LawResults result={law.result} compact />}
        </section>
      )}
    </div>
  );
}
