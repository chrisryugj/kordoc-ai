/** 쪽 수 제한 (AI 초안): 정한 쪽을 넘긴 초안을 AI 가 덜 중요한 줄부터 빼거나 줄인 결과. 무엇이 빠졌는지 보이고 되돌릴 수 있다 */

import { useState } from "react";
import { Undo2 } from "lucide-react";
import { Button } from "../ui/Button";
import { StatusLine } from "../common/Status";

export interface PageCut {
  /** 줄이기 전 글 */
  before: string;
  /** after 가 빈 글이면 뺀 줄 */
  changes: Array<{ before: string; after: string }>;
  pagesBefore: number;
  pages: number;
  goal: number;
  stuck: boolean;
}

export const PAGE_LIMITS = [
  { value: "0", label: "제한 없음" }, { value: "1", label: "1쪽 이내" }, { value: "2", label: "2쪽 이내" }, { value: "3", label: "3쪽 이내" },
];

const count = (c: PageCut) => {
  const cut = c.changes.filter((x) => !x.after).length;
  const short = c.changes.length - cut;
  return [cut && `${cut}줄 뺌`, short && `${short}줄 줄여 씀`].filter(Boolean).join(", ");
};

/** now: 지금 미리보기의 쪽 수 (아직 모르면 0). 줄인 뒤 서식 옵션을 바꾸거나 글을 고쳐 다시 넘쳐도 줄일 수 있게 결과가 없어도 보인다 */
export function PageLimit({ cut, goal, now, busy, onFit, onUndo }: {
  cut: PageCut | null; goal: number; now: number; busy: boolean; onFit: () => void; onUndo: () => void;
}) {
  const [open, setOpen] = useState(false);
  const changed = !!cut?.changes.length;
  // 제한을 풀어도(goal 0) 줄인 곳과 되돌리기는 남는다
  const over = goal > 0 && now > goal;
  if (!changed && !over) return null;
  const stuck = !!cut?.stuck && cut.goal === goal;
  return (
    <div className="kd-inset kd-fit" aria-live="polite">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {changed && <StatusLine tone="ok">{cut!.pagesBefore}쪽에서 {cut!.pages}쪽으로 줄임: {count(cut!)}</StatusLine>}
        {over && <StatusLine tone="warn">{stuck
          ? `표지·목차·표가 자리를 차지해 글을 줄여도 ${goal}쪽에 들어가지 않습니다. 서식 옵션이나 문서 갈래를 바꾸세요`
          : `${goal}쪽 이내로 정했는데 지금 ${now}쪽입니다`}</StatusLine>}
        <div className="ml-auto flex flex-wrap items-center gap-x-3">
          {changed && <button type="button" className="kd-link kd-small" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? "줄인 곳 접기" : "줄인 곳 보기"}</button>}
          {over && !stuck && <Button variant="ghost" size="sm" disabled={busy} onClick={onFit}>{busy ? "줄이는 중" : `${goal}쪽 안으로 줄이기`}</Button>}
          {changed && <Button variant="ghost" size="sm" onClick={onUndo}><Undo2 size={13} /> 줄이기 전으로</Button>}
        </div>
      </div>
      {/* 뺀 줄은 읽고 판단할 글이라 취소선을 긋지 않는다 */}
      {changed && open && (
        <ul className="kd-fit-list kd-cut-list">
          {cut!.changes.map((c, i) => (
            <li key={i}>
              <span className="kd-muted">{c.after ? "줄임" : "뺌"}</span>
              <span>{c.before}{c.after && <span className="block"><span className="kd-muted">고친 글: </span>{c.after}</span>}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
