/**
 * 명부로 여러 장 — 옵션(양식·명부·짝 미리보기)과 결과(줄마다 실패 이유·합치기·합본 PDF·한꺼번에 인쇄).
 * 짝은 엔진 mail_merge_plan 이 열마다 실제로 채워 보고 잰 것이라 실제 결과와 같다.
 */

import { useEffect, useState } from "react";
import { Combine, FileText, FileUp, Printer } from "lucide-react";
import type { RpcResult } from "../../lib/contract";

type MailMergePlan = RpcResult<"mail_merge_plan">;
import { rpc, errorText } from "../../lib/rpc";
import { FILTERS, pickFiles } from "../../lib/native";
import { baseName, joinPath, num } from "../../lib/format";
import { useTask } from "../../hooks/useTask";
import { Button } from "../ui/Button";
import { Check, Field, Seg, SelectField } from "../common/Field";
import { ErrorLine, Note, SavedFile, StatusLine, Working } from "../common/Status";
import { mergeByList, mergeDocsOf, mergeOrgOn, type BatchOpts } from "./tasks";
import { mergeFailed } from "./runners";

const BUILTIN: Record<string, string> = { gian: "일반 기안문", "gian-simple": "간이 기안문" };

export function MailMergeOptions({ opts, set }: { opts: BatchOpts; set: (p: Partial<BatchOpts>) => void }) {
  const [plan, setPlan] = useState<MailMergePlan | null>(null);
  const [planError, setPlanError] = useState("");
  const [planBusy, setPlanBusy] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [orgOpen, setOrgOpen] = useState(false);

  // 양식이나 명부가 바뀌면 짝을 다시 잰다
  useEffect(() => {
    setPlan(null);
    setPlanError("");
    if (opts.mergeRows) set({ mergeRows: 0, mergeDocs: 0 });
    if (!opts.dataPath) return;
    let stop = false;
    // 바뀌면(기관 정보 켜기를 두 번 바꿈 등) 앞 짝 맞추기를 엔진에서 멈춘다: 큰 양식이면 한 번에 수십 초라 그대로 쌓였다
    const ac = new AbortController();
    setPlanBusy(true);
    rpc("mail_merge_plan", { data_path: opts.dataPath, ...(opts.templatePath ? { template_path: opts.templatePath } : { template: opts.template }), org: mergeOrgOn(opts) }, { signal: ac.signal })
      .then((p) => {
        if (stop) return;
        setPlan(p);
        // 다른 명부로 바꿔서 없는 열이 된 파일 이름 열은 비운다 (순번). 만들 장수는 시작 전 확인에 쓴다
        const group = mergeByList(p) && p.columns.some((c) => c.name === opts.groupColumn) ? opts.groupColumn : "";
        set({ mergeRows: p.rows, mergeDocs: mergeDocsOf(p, group), ...(group !== opts.groupColumn ? { groupColumn: group } : {}), ...(opts.nameColumn && !p.columns.some((c) => c.name === opts.nameColumn) ? { nameColumn: "" } : {}) });
      }, (e) => { if (!stop) setPlanError(errorText(e)); })
      .finally(() => { if (!stop) setPlanBusy(false); });
    return () => { stop = true; ac.abort(); };
    // 양식·명부·기관 정보 채우기가 바뀔 때만 (이름 열은 그때의 값으로 본다)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.dataPath, opts.template, opts.templatePath, opts.mergeOrg]);

  const pickMine = async () => {
    const p = await pickFiles({ multiple: false, filters: FILTERS.hwpx });
    if (p[0]) { setCancelled(false); set({ templatePath: p[0] }); }
    else if (!opts.templatePath) setCancelled(true);
  };

  const byList = !!plan && mergeByList(plan);
  const docs = plan ? mergeDocsOf(plan, opts.groupColumn) : 0;
  const used = plan?.fields.filter((f) => f.column) ?? [];
  const items = byList ? plan.lists!.flatMap((l) => l.fields.map((f) => ({ list: l.name, ...f }))) : [];
  const fromOrg = plan?.fields.filter((f) => !f.column && f.org) ?? [];
  // 양식에 값이 적힌 칸: 개인정보로 보이면 엔진이 비우고(clears), 아니면 그대로 남는다(value)
  const blank = plan?.fields.filter((f) => !f.column && !f.org && !f.value) ?? [];
  const kept = plan?.fields.filter((f) => !f.column && !f.org && f.value) ?? [];
  const cleared = blank.filter((f) => f.clears);
  // 같은 이름 칸이 여러 곳(신청인·보호자)이면 명부 값은 앞 칸에만 들어간다: 나머지 칸에 적혀 있던 앞 사람 값을 따로 알린다
  const again = plan?.fields.filter((f) => f.column || f.org) ?? [];
  const againCleared = again.filter((f) => f.clears);
  const againKept = again.filter((f) => f.value);
  const short = (v: string) => (v.length > 20 ? `${v.slice(0, 20)}…` : v);
  const extra = plan?.columns.filter((c) => !c.fields.length && !c.list) ?? [];
  const wanted = [...(plan?.fields ?? []), ...(plan?.lists ?? []).flatMap((l) => l.fields)];
  const sampleOf = (col: string) => plan?.columns.find((c) => c.name === col)?.sample;

  return (
    <div className="flex flex-col gap-3">
      <Field label="양식" hint="내장 기안문을 쓰거나 우리 기관 HWPX 양식을 고르세요">
        <div className="flex flex-wrap items-center gap-2">
          <Seg label="양식" value={opts.templatePath ? "mine" : opts.template} onChange={(v) => (v === "mine" ? void pickMine() : (setCancelled(false), set({ template: v, templatePath: "" })))}
            options={[{ value: "gian", label: "일반 기안문" }, { value: "gian-simple", label: "간이 기안문" }, { value: "mine", label: "내 양식" }]} />
          {opts.templatePath && <span className="kd-path">{baseName(opts.templatePath)}</span>}
        </div>
      </Field>
      {cancelled && !opts.templatePath && (
        <Note tone="info">양식 파일을 고르지 않아 {BUILTIN[opts.template] ?? "내장 기안문"}을 그대로 씁니다. 우리 기관 양식을 쓰려면 내 양식을 다시 누르고 HWPX 파일을 고르세요.</Note>
      )}
      <Field label="명부" hint="엑셀·CSV 첫 줄이 칸 이름, 그 아래 한 줄이 문서 한 장(목록이 있는 양식은 여러 줄이 한 장)">
        <div className="kd-inset flex items-center gap-2 px-3 py-2">
          <span className="kd-path flex-1">{opts.dataPath ? baseName(opts.dataPath) : "아직 고르지 않았습니다"}</span>
          <Button variant="secondary" size="sm" onClick={() => void pickFiles({ multiple: false, filters: FILTERS.roster }).then((p) => p[0] && set({ dataPath: p[0] }))}><FileUp size={13} /> 명부 고르기</Button>
        </div>
      </Field>

      <Check label="명부에 없는 칸은 내 기관 정보로 채우기" checked={mergeOrgOn(opts)}
        desc={opts.templatePath
          ? "받는 사람마다 다른 문서라 기본은 비워 둡니다. 직위·연락처·일자 같은 칸에 내 정보가 들어가도 될 때만 켜세요"
          : "내장 서식의 기관명·기안자 칸은 보내는 쪽(내 기관) 정보라 기본으로 채웁니다"}
        onChange={(v) => set({ mergeOrg: v })} />
      {planBusy && <StatusLine tone="busy">명부 열과 양식 칸을 맞춰 보는 중</StatusLine>}
      <ErrorLine message={planError} />
      {plan && (
        <section className="kd-inset flex flex-col gap-2.5 p-3" aria-label="명부 열과 양식 칸 짝">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="kd-label">어느 열이 어느 칸에 들어가나</h3>
            <span className="kd-small kd-muted kd-num">명부 {num(plan.rows)}줄 → 문서 {num(docs)}장</span>
          </div>
          {(plan.hidden_rows ?? 0) > 0 && <Note tone="info">엑셀에서 숨긴 행 {plan.hidden_rows}줄은 문서로 만들지 않습니다. 넣으려면 엑셀에서 숨기기를 취소하고 명부를 다시 고르세요.</Note>}
          {!used.length && !byList ? (
            <Note tone="err">명부 열 이름이 양식 칸과 하나도 맞지 않습니다. 명부 첫 줄을 양식 칸 이름({wanted.slice(0, 4).map((f) => f.name).join(", ")} 등)으로 고친 뒤 명부를 다시 고르세요.</Note>
          ) : (
            <table className="kd-table">
              <caption className="sr-only">명부 열과 양식 칸 짝: 양식 칸마다 채울 값</caption>
              <thead><tr><th>양식 칸</th><th>채울 값</th></tr></thead>
              <tbody>
                {used.map((f) => (
                  <tr key={f.name}><td>{f.name}</td><td>명부 &apos;{f.column}&apos; 열{sampleOf(f.column!) ? <span className="kd-muted"> (예: {sampleOf(f.column!)})</span> : null}</td></tr>
                ))}
                {items.map((f) => (
                  <tr key={`${f.list}/${f.name}`}><td>{f.name} <span className="kd-muted">({f.list} 목록)</span></td><td>{f.column ? <>명부 &apos;{f.column}&apos; 열, 줄마다{sampleOf(f.column) ? <span className="kd-muted"> (예: {sampleOf(f.column)})</span> : null}</> : <span className="kd-muted">명부에 없어 비워 둡니다</span>}</td></tr>
                ))}
                {/* 기관 정보 칸은 많아서 접어 둔다 */}
                {(orgOpen ? fromOrg : []).map((f) => (
                  <tr key={f.name}><td>{f.name}</td><td>내 기관 정보 <span className="kd-muted">({f.org})</span></td></tr>
                ))}
              </tbody>
            </table>
          )}
          {byList && (
            <div style={{ maxWidth: 320 }}>
              <SelectField label="한 장에 모을 기준" hint="양식에 여러 줄이 들어가는 목록이 있어 명부 여러 줄을 한 장에 모읍니다" value={opts.groupColumn} onChange={(v) => set({ groupColumn: v, mergeDocs: mergeDocsOf(plan, v) })}
                options={[{ value: "", label: "명부 전체를 한 장에" }, ...plan.columns.map((c) => ({ value: c.name, label: `${c.name}마다 한 장${c.groups ? ` (${num(c.groups)}장)` : ""}` }))]} />
            </div>
          )}
          {(used.length > 0 || byList) && fromOrg.length > 0 && (
            <button type="button" className="kd-link kd-small self-start" aria-expanded={orgOpen} onClick={() => setOrgOpen((o) => !o)}>
              {orgOpen ? "내 기관 정보로 채우는 칸 접기" : `내 기관 정보로 채우는 칸 ${fromOrg.length}개 보기 (${fromOrg.slice(0, 3).map((f) => f.name).join(", ")} 등)`}
            </button>
          )}
          {blank.length > 0 && <p className="kd-small kd-muted">비워 두는 칸 {blank.length}개: {blank.map((f) => f.name).join(", ")}{cleared.length > 0 && ` (양식에 적혀 있던 개인정보 ${cleared.length}칸은 지웁니다)`}</p>}
          {kept.length > 0 && <Note tone="warn">양식에 적힌 값이 모든 문서에 그대로 남는 칸: {kept.map((f) => `${f.name}(${short(f.value!)})`).join(", ")}. 사람마다 다른 값이면 명부에 그 칸 이름의 열을 더하세요.</Note>}
          {againCleared.length > 0 && <p className="kd-small kd-muted">같은 이름 칸이 여러 곳이라 앞 칸에만 넣고, 나머지 칸에 적혀 있던 개인정보는 지웁니다: {againCleared.map((f) => f.name).join(", ")}</p>}
          {againKept.length > 0 && <Note tone="warn">같은 이름 칸이 여러 곳이라 앞 칸에만 넣고, 나머지 칸에는 양식에 적힌 값이 모든 문서에 그대로 남습니다: {againKept.map((f) => `${f.name}(${short(f.value!)})`).join(", ")}. 사람마다 다른 값이면 양식에서 칸 이름을 서로 다르게(예: 보호자 성명) 고쳐 저장한 뒤 다시 고르세요.</Note>}
          {(plan.same_left?.length ?? 0) > 0 && <Note tone="warn">같은 이름의 빈칸이 더 있어 앞 칸에만 넣는 열: {plan.same_left!.map((c) => `'${c}'`).join(", ")}. 나머지 칸은 다른 사람의 칸일 수 있어 비워 둡니다. 거기에도 넣으려면 양식에서 칸 이름을 서로 다르게(예: 보호자 성명) 고쳐 저장한 뒤 다시 고르세요.</Note>}
          {(plan.body_pii?.length ?? 0) > 0 && <Note tone="warn">양식 본문 문장에 개인정보로 보이는 글이 있어 모든 문서에 그대로 들어갑니다: {plan.body_pii!.map(short).join(", ")}. 양식에서 지운 뒤 다시 고르세요.</Note>}
          {extra.length > 0 && <Note tone="warn">양식에 같은 이름 칸이 없어 쓰지 않는 명부 열: {extra.map((c) => `'${c.name}'`).join(", ")}. 넣으려면 명부 첫 줄을 양식 칸 이름으로 고치세요.</Note>}
          {plan.rejected.length > 0 && <Note tone="warn">양식 여러 곳에 같은 이름 칸이 있어 다른 칸을 덮지 않으려고 넣지 않는 열: {plan.rejected.map((c) => `'${c}'`).join(", ")}</Note>}
          {(plan.label_cells?.length ?? 0) > 0 && <Note tone="warn">넣을 칸에 다른 칸 이름이나 고르기 표지가 적혀 있어 넣지 않는 열(넣으면 그 글이 지워집니다): {plan.label_cells!.map((c) => `'${c.key}'("${c.label}" 칸)`).join(", ")}. 한글에서 양식의 이름 칸 옆에 빈칸을 만들어 저장한 뒤 다시 고르세요.</Note>}
        </section>
      )}

      <div style={{ maxWidth: 260 }}>
        {plan ? (
          <SelectField label="파일 이름에 쓸 열" value={plan.columns.some((c) => c.name === opts.nameColumn) ? opts.nameColumn : ""} onChange={(v) => set({ nameColumn: v })}
            options={[{ value: "", label: byList && opts.groupColumn ? `${opts.groupColumn} (모은 기준)` : "순번 (1, 2, 3)" }, ...plan.columns.map((c) => ({ value: c.name, label: c.name }))]} />
        ) : (
          <Field label="파일 이름에 쓸 열" hint="예: 성명. 비우면 1, 2, 3 순번"><input className="kd-input" value={opts.nameColumn} onChange={(e) => set({ nameColumn: e.target.value })} aria-label="파일 이름에 쓸 열" /></Field>
        )}
      </div>
    </div>
  );
}

/** 결과 — 만든 폴더, 줄마다 실패 이유, 이어서 할 일 (한 파일로 합치기·합본 PDF·한꺼번에 인쇄) */
export function MailMergeResult({ message, result }: { message: string; result: RpcResult<"mail_merge"> }) {
  const { outputs, failed, output_dir: dir, rejected, label_cells: atLabel, same_left: again, mixed } = result;
  const merge = useTask<{ path: string; missed: number }>({ name: "명부 여러 장 만들기" });
  const pdf = useTask<{ output_path: string; page_count: number; failed?: Array<{ path: string }>; warnings?: string[] }>({ name: "명부 여러 장 PDF 합본" });
  const print = useTask<string>({ name: "명부 여러 장 인쇄" });
  const [printer, setPrinter] = useState<string | null>(null);
  // 목록을 읽지 못한 것은 프린터가 없는 것과 다르다: 기본 프린터로는 보낼 수 있다
  const [printerFailed, setPrinterFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const folder = baseName(dir);

  const loadPrinters = () => {
    setPrinterFailed(false);
    rpc("list_printers", {}).then((l) => setPrinter(l.find((p) => p.isDefault)?.name ?? l[0]?.name ?? ""), () => { setPrinter(""); setPrinterFailed(true); });
  };
  useEffect(() => {
    if (outputs.length) loadPrinters();
  }, [outputs.length]);

  return (
    <div className="flex flex-col gap-3">
      {dir ? <SavedFile path={dir} folder label={message} /> : <Note tone="warn">{message}</Note>}
      {failed.length > 0 && (
        <div className="kd-inset p-3">
          <h3 className="kd-label mb-1.5">만들지 못한 줄 {failed.length}개</h3>
          <ul className="flex flex-col gap-1">
            {/* 몇 번째 문서(순번 이름의 번호)와 명부 줄을 같이: 순번 이름이면 명부 줄만으로는 어느 파일이 빠졌는지 몰랐다 */}
            {failed.map((f) => <li key={f.row} className="kd-small"><b className="kd-num">{f.seq}번째(명부 {f.row}행)</b>: {f.error}</li>)}
          </ul>
        </div>
      )}
      {(rejected?.length ?? 0) > 0 && <Note tone="warn">양식 여러 곳에 같은 이름 칸이 있어 넣지 않은 열: {rejected!.map((c) => `'${c}'`).join(", ")}. 그 칸은 문서를 열어 직접 채우세요.</Note>}
      {(mixed?.length ?? 0) > 0 && <Note tone="warn">한 장에 모은 줄마다 값이 달라 목록 밖의 칸에는 넣지 않은 열: {mixed!.map((c) => `'${c}'`).join(", ")}. 그 칸은 문서를 열어 직접 채우세요.</Note>}
      {(atLabel?.length ?? 0) > 0 && <Note tone="warn">넣을 칸에 다른 칸 이름이나 고르기 표지가 적혀 있어 넣지 않은 열: {atLabel!.map((c) => `'${c.key}'("${c.label}" 칸)`).join(", ")}. 그 칸은 문서를 열어 직접 채우세요.</Note>}
      {(again?.length ?? 0) > 0 && <Note tone="warn">같은 이름의 빈칸이 더 있어 앞 칸에만 넣은 열: {again!.map((c) => `'${c}'`).join(", ")}. 나머지 칸은 다른 사람의 칸일 수 있어 비워 뒀습니다. 필요하면 문서를 열어 직접 채우세요.</Note>}

      {outputs.length > 1 && (
        <section className="flex flex-col gap-2" aria-label="이어서 할 일">
          <h3 className="kd-label">만든 {outputs.length}장으로 이어서</h3>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" disabled={merge.busy} onClick={() => void merge.run(async ({ signal, onProgress }) => {
              const out = joinPath(dir, `${folder}_합친 문서.hwpx`);
              // 같은 이름이 있으면 엔진이 (2) 를 붙인 경로를 돌려준다. 수백 장을 합치는 진행은 엔진 알림으로 (넘기지 않아 끝없는 막대만 보였다)
              const r = (await rpc("merge_files", { files: outputs, output_path: out, mode: "native" }, { signal, onProgress })) as { output_path?: string } | null;
              // 빠진 장이 있으면 알린다 (몇 장이 빠진 합본을 그대로 보내지 않게)
              return { path: r?.output_path || out, missed: mergeFailed(r).length };
            })}><Combine size={13} /> 한 파일로 합치기</Button>
            <Button variant="secondary" size="sm" disabled={pdf.busy} onClick={() => void pdf.run(({ signal, onProgress }) => rpc("bundle_pdf", { paths: outputs, output_path: joinPath(dir, `${folder}_합본.pdf`), page_numbers: false }, { signal, onProgress }))}>
              <FileText size={13} /> 합본 PDF
            </Button>
            <Button variant="secondary" size="sm" disabled={print.busy || printer === null || confirm} onClick={() => setConfirm(true)}><Printer size={13} /> 한꺼번에 인쇄</Button>
          </div>
          {confirm && (
            printer === "" && !printerFailed ? <Note tone="info">이 PC에 연결된 프린터가 없습니다. 합본 PDF로 만들어 다른 PC에서 인쇄하세요.</Note> : (
              <div className="kd-inset flex flex-wrap items-center gap-2 px-3 py-2">
                {printerFailed
                  ? <span className="kd-small flex-1">프린터 목록을 읽지 못했습니다. 보내기를 누르면 {outputs.length}장을 기본 프린터로 한 부씩 보냅니다. <button type="button" className="kd-link" onClick={loadPrinters}>다시 읽기</button></span>
                  : <span className="kd-small flex-1">{outputs.length}장을 {printer}(으)로 한 부씩 보냅니다.</span>}
                <Button size="sm" onClick={() => { setConfirm(false); void print.run(async ({ signal, onProgress }) => {
                  // 수십~수백 장을 한 번에 보낸다: 프린터를 잘못 골랐으면 멈출 수 있게 멈춤 신호와 진행 알림을 넘긴다
                  const r = await rpc("print_files", { files: outputs, ...(printer ? { printer } : {}) }, { signal, onProgress });
                  if (r.failed.length && !r.queued) throw new Error(r.failed[0].reason);
                  return `${r.queued}장을 보냈습니다${r.failed.length ? `, ${r.failed.length}장은 보내지 못했습니다(${r.failed[0].reason})` : ""}${r.warnings?.length ? `. ${r.warnings.join(" ")}` : ""}`;
                }); }}>보내기</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>취소</Button>
              </div>
            )
          )}
          {merge.busy && <Working label="한 파일로 합치는 중" progress={merge.progress} onCancel={merge.cancel} />}
          <ErrorLine message={merge.error} />
          {merge.result && <SavedFile path={merge.result.path} label={`한 파일로 합쳤습니다${merge.result.missed ? ` (${merge.result.missed}장은 넣지 못했습니다. 만든 폴더의 문서를 확인하세요)` : ""}`} />}
          {pdf.busy && <Working label="합본 PDF를 만드는 중" progress={pdf.progress} onCancel={pdf.cancel} />}
          <ErrorLine message={pdf.error} />
          {pdf.result && <SavedFile path={pdf.result.output_path} label={`${num(pdf.result.page_count)}쪽짜리 합본 PDF를 만들었습니다${pdf.result.failed?.length ? ` (${pdf.result.failed.length}장은 넣지 못했습니다. 만든 폴더의 문서를 확인하세요)` : ""}`} />}
          {pdf.result?.warnings?.map((w) => <Note key={w} tone="warn">{w}</Note>)}
          {print.busy && <Working label="프린터로 보내는 중" progress={print.progress} onCancel={print.cancel} />}
          <ErrorLine message={print.error} />
          {print.result && <Note tone="ok">{print.result}</Note>}
        </section>
      )}
    </div>
  );
}
