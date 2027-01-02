/** 목록 입력: 한 줄에 한 사람(한 건). 줄을 더하고 빼거나 명부의 줄을 한꺼번에 가져온다. 양식 채우기 창과 서식함이 같이 쓴다 */

import { useId, useRef, useState } from "react";
import { Plus, Table2, X } from "lucide-react";
import { Button } from "../ui/Button";
import { ErrorLine } from "../common/Status";
import { useTask } from "../../hooks/useTask";
import { useFocusAfterRemove } from "../../lib/focus-after-remove";
import { FILTERS, pickFiles } from "../../lib/native";
import { rpc } from "../../lib/rpc";
import { filledRows, rowsFromRoster, type ListRow, type ListSpec, type ListValue } from "./list-rows";

/** 한 번에 그리는 줄 수: 수백 줄 명부를 모두 입력 칸으로 그리면 글자를 칠 때마다 느려진다 */
const PAGE = 50;
/** 열마다 가장 긴 값이 보이는 폭(px): 똑같이 나누면 이름 칸은 남고 전화번호 칸은 끝자리가 가린다 */
const widthOf = (rows: ListRow[], field: string) =>
  Math.min(200, rows.reduce((max, r) => Math.max(max, [...(r[field] ?? "")].reduce((w, c) => w + (c > "\u2e80" ? 12.5 : 7.8), 20)), 60));

export function ListRows({ list, value, onChange }: { list: ListSpec; value?: ListValue; onChange: (v: ListValue) => void }) {
  const titleId = useId();
  const rows = value?.rows ?? [];
  const count = filledRows(value).length;
  const [shown, setShown] = useState(PAGE);
  const [note, setNote] = useState("");
  const load = useTask<void>({ name: "명부 읽기" });
  const body = useRef<HTMLTableSectionElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const removed = useFocusAfterRemove(rows, () => body.current?.children, () => add.current);
  const latest = useRef(rows);
  latest.current = rows;

  const drawn = rows.slice(0, shown);
  const widths = list.fields.map((f) => widthOf(drawn, f));

  const edit = (i: number, field: string, v: string) => onChange({ rows: rows.map((r, n) => (n === i ? { ...r, [field]: v } : r)) });
  const addRow = () => {
    onChange({ rows: [...rows, Object.fromEntries(list.fields.map((f) => [f, ""]))] });
    setShown((n) => Math.max(n, rows.length + 1));
    setNote("");
    // 더한 줄의 첫 칸으로 (그려진 뒤에)
    requestAnimationFrame(() => body.current?.lastElementChild?.querySelector("input")?.focus());
  };
  const remove = (r: ListRow) => { removed(r); onChange({ rows: rows.filter((x) => x !== r) }); setNote(""); };
  const fromRoster = () => void load.run(async () => {
    setNote("");
    const [path] = await pickFiles({ multiple: false, filters: FILTERS.roster });
    if (!path) return;
    const got = rowsFromRoster(list, await rpc("roster_read", { path }));
    if (!got) throw new Error(`명부 첫 줄에 ${list.fields.map((f) => `'${f}'`).join(", ")} 열이 없습니다. 명부 첫 줄을 이 이름으로 고친 뒤 다시 가져오세요.`);
    if (!got.rows.length) throw new Error("명부에 값이 든 줄이 없습니다. 칸 이름 줄 아래에 한 줄 이상 적은 뒤 다시 가져오세요.");
    onChange({ rows: [...filledRows({ rows: latest.current }), ...got.rows] });
    setNote(`명부에서 ${got.rows.length}줄을 가져왔습니다${got.missing.length ? `. 명부에 없어 비워 둔 항목: ${got.missing.join(", ")}` : ""}`);
  });

  return (
    <section className="kd-inset flex flex-col gap-2 p-3" aria-labelledby={titleId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="kd-label">{list.name} <span className="kd-small kd-muted kd-num">{count ? `${count}줄` : "목록"}</span></h3>
        <Button variant="secondary" size="sm" onClick={fromRoster} disabled={load.busy || value?.none} data-tip="엑셀·CSV 명부에서 항목과 이름이 같은 열을 줄마다 가져옵니다">
          <span className="flex items-center gap-1.5"><Table2 size={13} /> {load.busy ? "명부 읽는 중" : "명부에서 줄 가져오기"}</span>
        </Button>
      </div>
      {rows.length > 0 && !value?.none && (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`${list.name} 입력 표`}>
          <table className="kd-table kd-table-rows">
            <caption className="sr-only">{list.name}: 한 줄이 문서의 한 줄</caption>
            <thead><tr>{list.fields.map((f) => <th key={f} scope="col">{f}</th>)}<th><span className="sr-only">줄 빼기</span></th></tr></thead>
            <tbody ref={body}>
              {drawn.map((r, i) => (
                <tr key={i}>
                  {list.fields.map((f, c) => (
                    <td key={f}><input className="kd-input" style={{ minWidth: widths[c] }} value={r[f] ?? ""} aria-label={`${list.name} ${i + 1}번째 줄 ${f}`} onChange={(e) => edit(i, f, e.target.value)} /></td>
                  ))}
                  <td><button type="button" className="kd-icon-btn" aria-label={`${i + 1}번째 줄 빼기`} onClick={() => remove(r)}><X size={13} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > shown && !value?.none && (
        <p className="kd-small kd-muted">
          앞 {shown}줄만 보입니다. 나머지 {rows.length - shown}줄도 문서에 들어갑니다. <button type="button" className="kd-link" onClick={() => setShown((n) => n + PAGE)}>{PAGE}줄 더 보기</button>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button ref={add} variant="ghost" size="sm" onClick={addRow} disabled={value?.none}><span className="flex items-center gap-1.5"><Plus size={13} /> 줄 더하기</span></Button>
        {rows.length > 1 && !value?.none && <button type="button" className="kd-link kd-small" onClick={() => { onChange({ rows: [] }); setNote(""); add.current?.focus(); }}>모두 비우기</button>}
        {count === 0 && (
          <label className="kd-small flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={!!value?.none} onChange={(e) => onChange({ rows: [], ...(e.target.checked ? { none: true } : {}) })} />
            넣을 줄 없음 (문서에서 이 목록 줄을 지웁니다)
          </label>
        )}
      </div>
      <ErrorLine message={load.error} />
      {note && <p className="kd-small kd-muted" role="status">{note}</p>}
    </section>
  );
}
