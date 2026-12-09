/** 한꺼번에 인쇄 — 프린터 고르기 (list_printers, 기본 프린터 먼저) */

import { useEffect, useState } from "react";
import type { RpcResult } from "../../lib/contract";
import { rpc, errorText } from "../../lib/rpc";
import { SelectField } from "../common/Field";
import { Note } from "../common/Status";

type Printers = RpcResult<"list_printers">;
const STATE: Record<Printers[number]["status"], string> = { ready: "", offline: " (꺼져 있음)", error: " (오류)" };

/** onDefault: 목록을 읽지 못했을 때 기본 프린터로 보낼지 (못 읽은 것은 프린터가 없는 것과 달리 기본 프린터로는 보낼 수 있다: 작업대 인쇄·명부 인쇄와 같게) */
export function PrintOptions({ value, onChange, onDefault }: { value: string; onChange: (name: string) => void; onDefault: (on: boolean) => void }) {
  const [list, setList] = useState<Printers | null>(null);
  const [error, setError] = useState("");
  /** 다시 찾기 — 못 읽었거나 없을 때 (이 화면은 숨겨진 채 남아 다시 열어도 새로 읽지 않는다) */
  const [round, setRound] = useState(0);
  const again = <button type="button" className="kd-link" onClick={() => { setError(""); setList(null); onDefault(false); setRound((n) => n + 1); }}>다시 찾기</button>;

  useEffect(() => {
    rpc("list_printers", {})
      .then((r) => {
        setList(r);
        onDefault(false);
        if (!value && r.length) onChange((r.find((p) => p.isDefault) ?? r[0]).name);
      })
      .catch((e) => { setError(errorText(e)); onDefault(true); });
    // 화면에 들어올 때 한 번, 다시 찾기를 누르면 또
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round]);

  // 엔진 문장이 이미 "프린터 목록을 읽지 못했습니다."로 시작한다 (앞말을 또 붙이면 같은 말이 두 번 나왔다)
  if (error) return <Note tone="warn">{error} 시작을 누르면 기본 프린터로 보냅니다. {again}</Note>;
  if (!list) return <p className="kd-small kd-muted">프린터를 찾는 중입니다.</p>;
  if (!list.length) return <Note tone="warn">연결된 프린터가 없습니다. 운영체제 설정에서 프린터를 추가한 뒤 {again}를 누르세요.</Note>;
  return (
    <div className="flex flex-col gap-2">
      <div style={{ maxWidth: 320 }}>
        <SelectField label="프린터" value={value} onChange={onChange}
          options={list.map((p) => ({ value: p.name, label: `${p.name}${p.isDefault ? " (기본)" : ""}${STATE[p.status]}` }))} />
      </div>
      <p className="kd-small kd-muted">인쇄 창 없이 바로 보냅니다. 한글 문서는 화면 모양 그대로 찍히고, 매수·양면은 프린터 기본값을 따릅니다.</p>
    </div>
  );
}
