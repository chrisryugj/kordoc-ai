/**
 * 영수증 → 지출조서: 읽은 값 표(칸마다 고칠 수 있고, 확실하지 않은 칸은 노란색) → 지출조서 미리보기 → 표 복사·HWPX 저장.
 * 서식 고르기: 공문에 붙일 지급조서·지출조서 서식(HWP·HWPX)을 고르면 그 서식의 표와 표 밖 칸(지급총액·작성일·부서 등)을 채운다(마지막 고른 서식을 기억).
 * 문서 카드(우클릭 "영수증으로 지출조서 만들기")와 여러 파일 한꺼번에(서무 도구) 결과가 같이 쓴다.
 * 미리보기·복사 글은 엔진(receipt_report save:false)이 만든 것 그대로라 저장 파일과 칸이 같다.
 */

import "./receipt.css";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ClipboardCheck, Copy, FileDown, FileInput, Sparkles, Trash2, X } from "lucide-react";
import type { ReceiptRead, ReceiptRow } from "../../lib/contract";
import { useApp } from "../../state/app";
import { rpc, errorText } from "../../lib/rpc";
import { copyTable } from "../../lib/clipboard";
import { baseName } from "../../lib/format";
import { FILTERS, pickFiles } from "../../lib/native";
import { readPref, writePref } from "../../lib/recent";
import { Button } from "../ui/Button";
import { askQuit, useAsk } from "../ui/useAsk";
import { onQuitGuard } from "../../lib/quit";
import { Note, SavedFile } from "../common/Status";
import { caretAfterDigits, digitsBefore } from "./caret";

/** 화면에서 고치는 칸 */
const EDIT = ["date", "vendor", "brn", "purpose", "amount", "payment", "note"] as const;
type EditKey = (typeof EDIT)[number];
const HEAD: Record<EditKey, string> = { date: "지출일자", vendor: "거래처", brn: "사업자등록번호", purpose: "적요(품목)", amount: "금액", payment: "결제", note: "비고" };
const LOW = 0.8;
/** 마지막으로 고른 서식 (지급조서 등) */
const FORM_KEY = "kordoc-receipt-form";

interface Line {
  key: string;
  path: string;
  page?: number;
  row: ReceiptRow;
  /** 확실하지 않은 칸 (비었거나 신뢰도 낮음) */
  low: Partial<Record<EditKey, boolean>>;
  /** 칸마다 근거 */
  tips: Partial<Record<EditKey, string>>;
  /** 사람이 고친 칸 (AI 제안으로 덮지 않는다) */
  touched: Set<EditKey>;
}

// 맨 앞 빼기 표시(취소·반품 전표 "-45,000"·"△12,000")는 지킨다: 숫자만 남기면 화면과 고친 값에서 부호가 사라졌다
// 괄호 말("(VAT 1,136 포함)")과 소수 둘째 자리까지(".00")는 먼저 뗀다: 숫자만 남기면 "12,500.00" 이 1,250,000, "12,500원(VAT 1,136 포함)" 이 125,001,136 이 됐다
const digits = (s: string) => { const d = s.replace(/\([^)]*\)/g, "").replace(/(\d)\.\d{1,2}(?!\d)/g, "$1").replace(/[^\d]/g, ""); return /^\s*[-−△▲]/.test(s) ? `-${d}` : d; };
const comma = (s: string) => { const d = digits(s); return d === "-" ? "-" : d ? Number(d).toLocaleString("en-US") : ""; };

function lineOf(r: ReceiptRead, i: number): Line {
  const f = r.fields;
  const pick = (v?: { value: string }) => v?.value ?? "";
  const row: ReceiptRow = {
    date: pick(f.date), vendor: pick(f.vendor), brn: pick(f.brn), purpose: r.purpose.value, amount: pick(f.total), payment: pick(f.payment), note: "",
    supply: pick(f.supply), vat: pick(f.vat), approval: pick(f.approval), owner: pick(f.owner), address: pick(f.address),
  };
  const src: Partial<Record<EditKey, { value: string; confidence: number; source?: string }>> = {
    date: f.date, vendor: f.vendor, brn: f.brn, purpose: r.purpose, amount: f.total, payment: f.payment,
  };
  const low: Line["low"] = {};
  const tips: Line["tips"] = {};
  for (const k of EDIT) {
    if (k === "note") continue;
    const v = src[k];
    low[k] = !v?.value || v.confidence < LOW;
    tips[k] = !v?.value ? "읽지 못했습니다. 영수증을 보고 적으세요"
      : `읽은 줄: ${v.source ?? ""} · 확실도 ${Math.round(v.confidence * 100)}%${v.confidence < LOW ? ". 영수증과 견줘 확인하세요" : ""}`;
  }
  if (r.items.length) tips.purpose = `${tips.purpose}\n품목: ${r.items.map((it) => `${it.name}${it.amount ? ` ${it.amount.toLocaleString("en-US")}원` : ""}`).join(", ")}`;
  return { key: `${r.path}#${r.page ?? 0}#${i}`, path: r.path, page: r.page, row, low, tips, touched: new Set() };
}

export function ReceiptEditor({ receipts, aiUsed = false, warnings = [], autoCopy = false, outputDir, actions, onEdited }: {
  receipts: ReceiptRead[];
  aiUsed?: boolean;
  warnings?: string[];
  /** 미리보기가 처음 나오면 표를 클립보드에 넣는다 (카드 창) */
  autoCopy?: boolean;
  /** 저장 폴더 (없으면 설정의 저장 폴더) */
  outputDir?: string;
  /** 아래 단추 줄에 더할 것 (본창에서 열기 등) */
  actions?: ReactNode;
  /** 사람이 고친 표가 아직 저장 전인지 알린다 (서무 도구가 새 요청으로 이 표를 지우기 전에 묻는다). 사라질 때 false */
  onEdited?: (edited: boolean) => void;
}) {
  const { ai, toast } = useApp();
  const [lines, setLines] = useState<Line[]>(() => receipts.filter((r) => r.ok).map(lineOf));
  /** 마지막으로 뺀 줄과 그 자리: 손으로 고친 금액·상호를 다시 치지 않게 되돌린다 */
  const [removed, setRemoved] = useState<{ line: Line; at: number } | null>(null);
  const failed = receipts.filter((r) => !r.ok);
  /** rows: 이 미리보기를 만든 줄들 (고친 뒤 아직 다시 안 만들었으면 지금 rows 와 다르다) */
  const [preview, setPreview] = useState<{ tsv: string; html: string; total: number; template?: string; warnings: string[]; rows: ReceiptRow[]; form: string } | null>(null);
  /** 이번에 채울 서식 (비면 등록한 기관 서식이나 기본 서식) */
  const [form, setForm] = useState(() => readPref<string>(FORM_KEY, ""));
  const formArg = useMemo(() => (form ? { form_path: form } : {}), [form]);
  const [copied, setCopied] = useState<"" | "auto" | "manual" | "failed">("");
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiDone, setAiDone] = useState(aiUsed);
  const autoTried = useRef(false);
  /** 저장·AI 적요 때 엔진이 알린 것 */
  const [later, setLater] = useState<string[]>([]);
  const rows = useMemo(() => lines.map((l) => l.row), [lines]);
  /** 사람이 표를 바꿨다(칸 고치기·빼기·AI 적요) · 마지막으로 저장한 줄들. 저장한 뒤로 안 바꿨으면 잃을 것이 없다 */
  const [changed, setChanged] = useState(false);
  const [savedRows, setSavedRows] = useState<ReceiptRow[] | null>(null);
  const unsaved = changed && savedRows !== rows;
  useEffect(() => { onEdited?.(unsaved); }, [unsaved, onEdited]);
  useEffect(() => () => onEdited?.(false), [onEdited]);
  // 트레이 "완전 종료" 전: 고친 표가 저장 전이면 묻는다. 카드 창(autoCopy)은 창 X 가 묻고, 닫히는 것은 그 창이다
  const { ask, dialog } = useAsk();
  useEffect(() => onQuitGuard(async () => !unsaved || askQuit(ask, "저장하지 않은 지출조서 표", `고친 지출조서 표를 아직 저장하지 않았습니다. ${autoCopy ? "창을 닫으면" : "앱을 끄면"} 고친 값은 사라집니다.`, autoCopy ? "버리고 닫기" : undefined)), [unsaved, ask, autoCopy]);

  // 고칠 때마다 (잠깐 멈추면) 미리보기·복사 글을 다시
  useEffect(() => {
    if (!rows.length) { setPreview(null); return; }
    let stop = false;
    const t = setTimeout(() => {
      rpc("receipt_report", { rows, save: false, ...formArg }).then((r) => { if (!stop) setPreview({ ...r, rows, form }); }, (e) => { if (!stop) toast(errorText(e), "error"); });
    }, 300);
    return () => { stop = true; clearTimeout(t); };
  }, [rows, toast, form, formArg]);

  const copy = useCallback(async (how: "auto" | "manual") => {
    if (!preview) return;
    try {
      // 고친 직후라 미리보기가 아직 옛 값이면 지금 값으로 다시 만들어 넣는다
      const p = preview.rows === rows && preview.form === form ? preview : await rpc("receipt_report", { rows, save: false, ...formArg });
      await copyTable(p.tsv, p.html);
      setCopied(how);
      if (how === "manual") toast("표를 복사했습니다. 한글·엑셀에 붙여 넣으세요", "success");
    } catch {
      setCopied("failed");
      if (how === "manual") toast("클립보드에 넣지 못했습니다. 창을 한 번 누른 뒤 다시 복사하세요", "error");
    }
  }, [preview, rows, toast, form, formArg]);

  useEffect(() => {
    if (!autoCopy || !preview || autoTried.current) return;
    autoTried.current = true;
    void copy("auto");
  }, [autoCopy, preview, copy]);

  // 고치거나 빼면 클립보드의 표는 옛 값이다: "넣었습니다" 알림을 내린다
  const staleCopy = () => setCopied((c) => (c === "auto" ? "" : c));
  const edit = (key: string, k: EditKey, v: string) => {
    setSaved("");
    staleCopy();
    setChanged(true);
    // 금액을 고치면 OCR 이 읽은 공급가액·부가세는 고친 금액과 맞지 않는다: 화면에서 못 고치는 그 값이 서식에 그대로 들어가 합이 어긋났다 → 비운다
    const stale = k === "amount" ? { supply: "", vat: "" } : {};
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, row: { ...l.row, [k]: v, ...(k === "amount" && v !== l.row.amount ? stale : {}) }, low: { ...l.low, [k]: false }, touched: new Set(l.touched).add(k) } : l)));
  };

  const save = async () => {
    setSaving(true);
    try {
      const r = await rpc("receipt_report", { rows, ...formArg, ...(outputDir ? { output_dir: outputDir } : {}) });
      if (r.output_path) {
        setSaved(r.output_path);
        // 저장하는 사이 고친 칸이 있으면 rows 가 달라져 여전히 저장 전으로 남는다
        setSavedRows(rows);
        void rpc("open_file", { path: r.output_path }).catch((e) => toast(`저장은 했지만 열지 못했습니다: ${errorText(e)}`, "error"));
      }
      // 경고는 화면에 남긴다 (저장하면 곧바로 한글이 앞에 떠서 잠깐 뜨는 알림은 못 본다: "기본 서식으로 만들었습니다" 등)
      setLater(r.warnings);
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setSaving(false);
    }
  };

  /** 서식 고르기·빼기: 저장한 파일·클립보드 표는 옛 서식 것이다 */
  const chooseForm = async (clear = false) => {
    const path = clear ? "" : (await pickFiles({ multiple: false, filters: FILTERS.hangul }))[0];
    if (path === undefined) return;
    setForm(path);
    writePref(FORM_KEY, path);
    setSaved("");
    setLater([]);
    staleCopy();
  };

  // 외부 AI 는 누를 때만 (영수증 글을 개인정보를 가린 뒤 보낸다)
  const aiSuggest = async () => {
    setAiBusy(true);
    try {
      const paths = [...new Set(lines.map((l) => l.path))];
      const r = await rpc("receipt_read", { paths, ai: true });
      setLater((x) => [...new Set([...x, ...r.warnings])]);
      if (!r.ai_used) return;
      const by = new Map(r.receipts.filter((x) => x.ok).map((x) => [`${x.path}#${x.page ?? 0}`, x.purpose]));
      setLines((ls) => ls.map((l) => {
        const p = by.get(`${l.path}#${l.page ?? 0}`);
        if (!p?.value || l.touched.has("purpose")) return l;
        return { ...l, row: { ...l.row, purpose: p.value }, low: { ...l.low, purpose: true }, tips: { ...l.tips, purpose: "AI 제안입니다. 맞는지 확인하세요" } };
      }));
      setChanged(true);
      setAiDone(true);
      toast("AI가 적요를 제안했습니다. 노란 칸을 확인하세요", "success");
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setAiBusy(false);
    }
  };

  const lowCount = lines.reduce((n, l) => n + Object.values(l.low).filter(Boolean).length, 0);
  // 같은 구매를 두 번 넣은 것 같은 줄 (카드 전표와 간이영수증, 같은 영수증 사진 두 장): 일자·금액·승인번호(없으면 사업자번호)가 같다.
  // 그대로 두면 지출조서 합계에 두 번 들어갔다
  const twins = useMemo(() => {
    const seen = new Map<string, number[]>();
    rows.forEach((r, i) => {
      const id = (r.approval || r.brn).replace(/\D/g, "");
      const amount = r.amount.replace(/\D/g, "");
      if (!r.date || !amount || !id) return;
      const k = `${r.date}|${amount}|${id}`;
      seen.set(k, [...(seen.get(k) ?? []), i + 1]);
    });
    return [...seen.values()].filter((g) => g.length > 1);
  }, [rows]);

  return (
    <div className="kd-receipt">
      {[...new Set([...warnings, ...(preview?.warnings ?? []), ...later])].map((w) => <Note key={w} tone="warn">{w}</Note>)}
      {twins.map((g) => <Note key={g.join(",")} tone="warn">{g.map((n) => `${n}번`).join("·")} 줄이 같은 영수증으로 보입니다(일자·금액·승인번호 또는 사업자번호가 같음). 같은 구매를 두 번 넣었으면 한 줄을 빼세요.</Note>)}
      {failed.length > 0 && (
        <Note tone="warn">
          <p>읽지 못한 파일 {failed.length}개</p>
          <ul className="kd-small mt-1">{failed.map((f) => <li key={`${f.path}#${f.page ?? 0}`}><b>{baseName(f.path)}</b>: {f.error}</li>)}</ul>
        </Note>
      )}
      {lines.length > 0 && (
        <>
          <div className="kd-receipt-bar">
            <p className="kd-receipt-sum">영수증 {lines.length}장 · 합계 <b className="kd-num">{preview ? preview.total.toLocaleString("en-US") : "…"}원</b></p>
            <p className="kd-small kd-muted">{lowCount ? `노란 칸 ${lowCount}곳은 읽은 값이 확실하지 않습니다. 영수증과 견줘 고치세요.` : "읽은 값을 확인하고 필요하면 칸을 눌러 고치세요."}</p>
          </div>
          <div className="kd-receipt-scroll">
            <table className="kd-receipt-table">
              <thead>
                <tr><th>영수증</th>{EDIT.map((k) => <th key={k} data-k={k}>{HEAD[k]}</th>)}<th aria-label="빼기" /></tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.key}>
                    <td className="kd-receipt-file" title={l.path}>{baseName(l.path)}{l.page ? ` (${l.page}쪽)` : ""}</td>
                    {EDIT.map((k) => (
                      <td key={k} data-k={k}>
                        <input className="kd-receipt-input" data-low={l.low[k] || undefined} value={k === "amount" ? comma(l.row[k] ?? "") : (l.row[k] ?? "")}
                          onChange={(e) => {
                            if (k !== "amount") { edit(l.key, k, e.target.value); return; }
                            const el = e.target;
                            const n = digitsBefore(el.value, el.selectionStart ?? el.value.length);
                            const v = digits(el.value);
                            edit(l.key, k, v);
                            // 쉼표를 다시 매기면 커서가 끝으로 튄다 → 친 자리로 되돌린다
                            requestAnimationFrame(() => { if (document.activeElement === el) { const p = caretAfterDigits(comma(v), n); el.setSelectionRange(p, p); } });
                          }}
                          aria-label={`${baseName(l.path)} ${HEAD[k]}`} title={l.tips[k]} inputMode={k === "amount" ? "numeric" : undefined}
                          placeholder={k === "date" ? "2026-11-04" : k === "note" ? "" : "읽지 못함"} />
                      </td>
                    ))}
                    <td>
                      <button type="button" className="kd-icon-btn" onClick={() => { staleCopy(); setChanged(true); setRemoved({ line: l, at: lines.indexOf(l) }); setLines((ls) => ls.filter((x) => x.key !== l.key)); }} aria-label={`${baseName(l.path)} 빼기`}
                        data-tip="이 영수증을 지출조서에서 뺍니다"><Trash2 size={14} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {removed && (
            <Note tone="info">
              <span className="flex items-center gap-2">
                {baseName(removed.line.path)}{removed.line.page ? ` (${removed.line.page}쪽)` : ""} 영수증을 뺐습니다.
                <button type="button" className="kd-link kd-small" onClick={() => {
                  const { line, at } = removed;
                  staleCopy(); setChanged(true); setRemoved(null);
                  setLines((ls) => (ls.some((x) => x.key === line.key) ? ls : [...ls.slice(0, at), line, ...ls.slice(at)]));
                }}>되돌리기</button>
              </span>
            </Note>
          )}

          <section className="kd-receipt-preview-wrap" aria-label="지출조서 미리보기">
            <div className="kd-receipt-form-row">
              <h3 className="kd-label">미리보기 · {form && preview?.template ? `고른 서식(${preview.template})` : preview?.template ? `기관 서식(${preview.template})` : "기본 지출조서"}</h3>
              <Button variant="ghost" size="sm" onClick={() => void chooseForm()}
                data-tip="공문에 붙일 지급조서·지출조서 서식(한글 파일)을 고르면 영수증마다 한 줄씩 넣고 지급총액·건수·기간·작성일·부서 칸도 채웁니다. 서식 원본은 그대로입니다">
                <FileInput size={14} /> {form ? "서식 바꾸기" : "서식 고르기"}
              </Button>
              {form && <Button variant="ghost" size="sm" onClick={() => void chooseForm(true)} aria-label="고른 서식 빼기" data-tip="고른 서식을 빼고 기본 지출조서(또는 설정에 등록한 기관 서식)로 만듭니다"><X size={14} /> 서식 빼기</Button>}
            </div>
            {/* 엔진이 칸 글을 모두 이스케이프한 표 */}
            {preview && <div className="kd-receipt-preview" dangerouslySetInnerHTML={{ __html: preview.html }} />}
          </section>

          {copied === "auto" && <Note tone="ok"><span className="flex items-center gap-1.5"><ClipboardCheck size={15} /> 표를 클립보드에 넣었습니다. 한글·엑셀에서 Ctrl+V로 붙여 넣으세요.</span></Note>}
          {copied === "failed" && <Note tone="info">표를 클립보드에 넣지 못했습니다. 아래 [표 복사]를 누르세요.</Note>}
          {saved && <SavedFile path={saved} label={form ? "서식을 채워 저장했습니다" : "지출조서를 저장했습니다"} />}

          <div className="kd-receipt-actions">
            <Button variant={copied === "failed" ? "primary" : "secondary"} onClick={() => void copy("manual")} disabled={!preview}
              data-tip="한글·워드에는 표로, 엑셀에는 칸마다 붙습니다. 고친 값이 그대로 들어갑니다"><Copy size={14} /> 표 복사</Button>
            <Button onClick={() => void save()} isLoading={saving} disabled={!preview}
              data-tip={form ? "고른 서식 사본에 채워 새 HWPX로 저장하고 엽니다. 서식 원본은 그대로입니다" : preview?.template ? "등록한 기관 서식 사본에 채워 새 HWPX로 저장하고 엽니다. 서식 원본은 그대로입니다" : "지출조서를 새 HWPX로 저장하고 엽니다. 영수증 원본은 그대로입니다"}>
              <FileDown size={14} /> HWPX 저장·열기
            </Button>
            {ai?.configured && ai.is_cloud && !aiDone && (
              <Button variant="ghost" onClick={() => void aiSuggest()} isLoading={aiBusy}
                data-tip="영수증 글의 개인정보를 가린 뒤 외부 AI로 보내 적요 한 줄을 받습니다. 금액·날짜는 바꾸지 않습니다"><Sparkles size={14} /> 외부 AI로 적요 제안</Button>
            )}
            {actions}
          </div>
        </>
      )}
      {!lines.length && !failed.length && <p className="kd-small kd-muted">지출조서에 넣을 영수증이 없습니다.</p>}
      {dialog}
    </div>
  );
}
