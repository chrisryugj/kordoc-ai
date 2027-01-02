/**
 * FillWizard — 양식 자동 채우기 작업대 (KorDoc Studio Phase B).
 *
 * 좌: form_schema 기반 자동 생성 폼 (타입별 위젯 + 필수 표시 + 출처 배지)
 * 우: rhwp WASM SVG 미리보기 (프론트 WASM 실패 시 사이드카 render_preview 폴백)
 *
 * 채움은 사이드카 form_fill(kordoc fillHwpx — 원본 바이트 보존) 경유.
 * 값을 고치면 잠시 뒤(0.7초) dry_run 으로 미저장 채움 바이트를 받아 미리보기를 다시 그린다.
 * 값이 들어간 곳(filled[].target 표 칸)을 칸 목록에 적고, 칸을 고르면 미리보기에서 그 값을 짚는다.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  X, ClipboardList, Save, FolderOpen, ShieldCheck, AlertTriangle,
  Table2, CalendarDays, Phone, Mail, Banknote, CheckSquare, Type, IdCard,
  ChevronLeft, ChevronRight, Loader2,
} from "lucide-react";
import { open } from "@tauri-apps/plugin-dialog";
import { Button } from "../ui/Button";
import { useDialogKeys } from "../ui/useDialogKeys";
import { askQuit, useAsk } from "../ui/useAsk";
import { onQuitGuard } from "../../lib/quit";
import { b64ToBytes } from "../../lib/rhwp";
import { KordocPreview, type PageEngine } from "../../lib/kordoc-preview";
import { annotateLabels, annotateValues } from "../../lib/svg-annotate";
import type { ImportedFile } from "../../types/pipeline";
import { backupNotice, dirName, joinPath } from "../../lib/format";
import { pickSavePath } from "../../lib/native";
import { choicesOf, isChoiceCell, marksOf, pickChoice, toggleChoice } from "./choices";
import { clashGroups, placesByLabel, type Place } from "./places";
import { usePreviewLabelKeys } from "./preview-keys";
import { remainingOf } from "./remaining";
import { ListRows } from "./ListRows";
import { rowsToSend, type ListSpec, type ListValues } from "./list-rows";
import { errorText, isAbort } from "../../lib/rpc";

// ── 사이드카 응답 타입 (node-sidecar/src/core/fill과 동기) ──

type FieldType = "text" | "date" | "phone" | "email" | "amount" | "checkbox" | "idnum";

interface SchemaField {
  label: string;
  value: string;
  type: FieldType;
  required?: boolean;
  empty: boolean;
  /** 칸 자리(0부터)와 표 번호: 채우기에 같이 넘겨 엔진이 다른 줄 칸에 넣지 않게 한다 */
  row: number;
  col: number;
  table?: number;
  /** 글자로 적은 변수("{{성명}}"): value 글 · lines 한 줄에 하나 · condition 비우면 빠지는 글 · check 켜야 들어가는 글 */
  var?: "value" | "lines" | "condition" | "check";
}

interface FormSchemaRes {
  success: boolean;
  fields: SchemaField[];
  /** 줄마다 반복하는 목록("{{#명단}} … {{/명단}}") */
  lists?: ListSpec[];
  confidence: number;
  fillable: boolean;
  fillable_reason?: string;
  doc_b64?: string;
  /** 읽은 양식의 지문: 저장할 때 돌려보내 그새 바뀐 양식을 알아본다 */
  stamp?: string;
  error?: string;
}

/** 엔진 form_fill 이 그새 바뀐 양식에 쓰지 않고 멈춘 오류 (FORM_CHANGED_OUTSIDE) */
const FORM_CHANGED = /채우기 창을 연 뒤 다른 프로그램에서 고쳐 저장한 양식/;

interface FormFillRes {
  success: boolean;
  /** target: 값을 쓴 표 칸(0부터) · source clickhere: 누름틀, var: 글자로 적은 변수 자리 */
  filled: Array<{ label: string; value: string; target?: { table: number; row: number; col: number }; source?: "clickhere" | "var" }>;
  /** 줄을 넣은 목록 */
  filled_lists?: Array<{ name: string; rows: number }>;
  /** 값을 받지 못해 "{{이름}}" 글자가 남은 변수·목록 */
  left_vars?: string[];
  /** 서식의 변수 표기를 고쳐야 하는 곳 */
  var_notes?: string[];
  unmatched: string[];
  /** 같은 이름 칸이 여러 곳이라 넣지 않은 이름 */
  rejected?: string[];
  /** 다른 이름과 같은 칸을 가리켜 덮인 이름 */
  overwritten?: string[];
  /** 보낸 이름(key)과 다른 이름의 칸(label)에 넣은 값 */
  elsewhere?: Array<{ key: string; label: string }>;
  /** 칸 목록과 다른 줄의 칸에 들어가 넣지 않은 이름 */
  misplaced?: string[];
  /** 선택지 칸을 고른 자리 칸에만 넣고 같은 이름의 다른 칸은 그대로 둔 이름 */
  same_elsewhere?: string[];
  /** 넣을 칸에 다른 칸 이름(label)이 적혀 있어 넣지 않은 이름(key) */
  label_cells?: Array<{ key: string; label: string }>;
  /** 같은 이름의 빈칸이 더 있어 앞 칸에만 넣은 이름 */
  same_left?: string[];
  output_path: string;
  /** 저장 창에서 고른 있는 파일을 덮으며 남긴 앞 판 백업 */
  backup_path?: string;
  verification: { reparse_ok: boolean; changed_blocks: number };
  doc_b64?: string;
}

/** 값의 출처 — 출처 배지 표시용 */
interface ValueSource {
  kind: "manual" | "roster" | "existing";
  /** roster: "명부.xlsx · 성명 열 2행" */
  detail?: string;
}

const TYPE_META: Record<FieldType, { icon: React.ReactNode; hint: string }> = {
  text: { icon: <Type size={12} />, hint: "글자" },
  date: { icon: <CalendarDays size={12} />, hint: "날짜" },
  phone: { icon: <Phone size={12} />, hint: "전화번호" },
  email: { icon: <Mail size={12} />, hint: "전자우편" },
  amount: { icon: <Banknote size={12} />, hint: "금액/수량" },
  checkbox: { icon: <CheckSquare size={12} />, hint: "체크" },
  idnum: { icon: <IdCard size={12} />, hint: "주민등록번호" },
};

/** <input type=date> ISO → 한국 공문서 날짜 표기 */
function isoToKoreanDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  return `${m[1]}. ${parseInt(m[2], 10)}. ${parseInt(m[3], 10)}.`;
}

/** 변수 종류마다 입력 칸에 보일 쓰는 법 */
const VAR_HINT: Partial<Record<NonNullable<SchemaField["var"]>, string>> = {
  lines: "한 줄에 하나씩 적으세요",
  condition: "비우면 이 글이 문서에서 빠집니다",
};

/** 결과의 "칸 n개 채움 · 명단 3줄" */
const filledText = (r: FormFillRes) => [`칸 ${r.filled.length}개 채움`, ...(r.filled_lists ?? []).map((l) => `${l.name} ${l.rows ? `${l.rows}줄` : "줄 없음"}`)].join(" · ");

/** 0-based 열 → 엑셀 열 문자 (0→A) */
function colLetter(c: number): string {
  let s = "";
  let n = c;
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return s;
}

const norm = (s: string) => s.replace(/[\s:：()（）·*※★]/g, "");

/** 다시 읽어 확인했고 모든 값이 제 이름 칸에 들어갔다 (이름이 다른 칸에 넣은 값, 다른 줄이라 넣지 않은 값이 있으면 "다시 읽어 확인함"을 붙이지 않는다) */
const verified = (r: FormFillRes) => r.verification.reparse_ok && !r.elsewhere?.length && !r.misplaced?.length && !r.label_cells?.length;

/** 값이 들어간 곳을 사람 말로 — 표 칸은 1부터 */
function placeText(f: FormFillRes["filled"][number]): string {
  if (f.target) return `${f.target.table + 1}번 표 ${f.target.row + 1}행 ${f.target.col + 1}열 칸`;
  return f.source === "clickhere" ? "누름틀 칸" : f.source === "var" ? `{{${f.label}}} 자리` : "본문 줄";
}

/** 미리보기에서 찾을 값 (켜고 끄는 자리의 "☑" 는 문서에 나오지 않는다) */
const drawn = (r: FormFillRes) => r.filled.filter((f) => !(f.source === "var" && f.value === "☑")).map((f) => ({ label: f.label, value: f.value }));

interface FillWizardProps {
  file: ImportedFile;
  sidecarCall: (method: string, params?: Record<string, unknown>, opts?: { signal?: AbortSignal }) => Promise<unknown>;
  outputDir: string;
  /** 저장 창이 처음 열릴 폴더 (서식함 서식처럼 원본 옆이 앱 폴더일 때 넘긴다). 없으면 출력 폴더 → 원본 옆 */
  saveDir?: string;
  showToast: (msg: string, type: "success" | "error" | "info" | "loading") => void;
  onClose: () => void;
  onOpenFolder: (path: string) => void;
}

export function FillWizard({ file, sidecarCall, outputDir, saveDir, showToast, onClose, onOpenFolder }: FillWizardProps) {
  // ── 스키마/값 상태 ──
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [fields, setFields] = useState<SchemaField[]>([]);
  /** 칸 이름마다 그 이름 칸들의 자리 (채우기에 같이 넘긴다) */
  const [places, setPlaces] = useState<Record<string, Place[]>>({});
  /** 줄마다 반복하는 목록과 넣을 줄 */
  const [lists, setLists] = useState<ListSpec[]>([]);
  const [listValues, setListValues] = useState<ListValues>({});
  /** 엔진이 같은 이름으로 찾는 칸이 여러 곳인 칸 이름 → 묶음 이름들 (값을 넣지 않는다) */
  const [clash, setClash] = useState<Map<string, string[]>>(() => new Map());
  const [values, setValues] = useState<Record<string, string>>({});
  const [sources, setSources] = useState<Record<string, ValueSource>>({});
  const [fillResult, setFillResult] = useState<FormFillRes | null>(null);
  const [busy, setBusy] = useState<"" | "preview" | "save">("");

  // ── 미리보기 상태 ──
  const docB64Ref = useRef<string | null>(null);          // 사이드카 폴백용
  const originalB64 = useRef<string | null>(null);         // 값을 모두 지우면 원본으로 되돌린다
  const previewSeq = useRef(0);                            // 늦게 온 앞 미리보기가 새 것을 덮지 않게
  const renderSeq = useRef(0);                             // 쪽을 빨리 넘길 때 늦게 온 앞 쪽이 지금 쪽을 덮지 않게
  // 창을 닫았다: 늦게 온 답(미리보기 반영·저장)이 일꾼을 새로 만들면 끄는 곳이 없다
  const closed = useRef(false);
  /** 돌고 있는 미리보기(form_fill dry_run). 새 미리보기·저장·닫기 때 멈춘다: 멈추지 않으면 칸을 고칠 때마다 쌓여 저장이 그 뒤에 밀렸다 */
  const previewCtrl = useRef<AbortController | null>(null);
  useEffect(() => { closed.current = false; return () => { closed.current = true; previewCtrl.current?.abort(); }; }, []);
  // 쪽 미리보기(kordoc 조판, 엔진이 짜 둔 쪽 SVG) 하나를 계속 쓴다 — 조판은 엔진 작업자에서 (화면이 멈추지 않게)
  const rhwpRef = useRef<PageEngine | null>(null);
  const rhwpReady = useRef(false);                         // 지금 문서가 일꾼에 열려 있다
  const [wasmOk, setWasmOk] = useState<boolean | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState(0);
  /** 지금 보는 쪽: 문서를 바꿔 넣은 바로 뒤의 그리기가 줄어든 쪽 수에 맞춘 쪽을 쓰게 */
  const pageRef = useRef(0);
  pageRef.current = page;
  const [svg, setSvg] = useState("");
  const [renderError, setRenderError] = useState("");
  const previewRef = useRef<HTMLDivElement>(null);
  const [focusedLabel, setFocusedLabel] = useState("");

  const labels = useMemo(() => fields.map((f) => f.label), [fields]);
  /** 목록에 보일 칸: 엔진이 같은 이름으로 찾는 칸 묶음은 앞 이름 하나만 */
  const shownFields = useMemo(() => fields.filter((f) => (clash.get(f.label)?.[0] ?? f.label) === f.label), [fields, clash]);
  /** 미리보기에 그려진 값 (칸을 고르면 그 값을 짚는다) */
  const shown = useRef<Array<{ label: string; value: string }>>([]);
  const annotate = useCallback((raw: string) => annotateValues(annotateLabels(raw, labels), shown.current), [labels]);
  // React 19 는 dangerouslySetInnerHTML 객체가 바뀌면 글이 같아도 쪽 그림을 다시 넣는다: 칸에 글자를 칠 때마다 칸 이름 표시가 사라졌다. 쪽 그림이 바뀔 때만 새 객체로
  const previewHtml = useMemo(() => ({ __html: svg }), [svg]);

  // ── 렌더 (프론트 WASM 우선, 실패 시 사이드카 RPC) ──
  const renderPage = useCallback(async (pageNum: number) => {
    if (closed.current) return;
    const my = ++renderSeq.current;
    setRenderError("");
    try {
      if (rhwpReady.current && rhwpRef.current) {
        const raw = await (await rhwpRef.current.render(pageNum)).text();
        if (my === renderSeq.current) setSvg(annotate(raw));
        return;
      }
      // 사이드카 폴백
      const res = await sidecarCall("render_preview", {
        ...(docB64Ref.current ? { doc_b64: docB64Ref.current } : { input_path: file.path }),
        pages: [pageNum],
      }) as { success: boolean; page_count: number; pages: Array<{ page: number; svg: string }> };
      if (my !== renderSeq.current) return;
      if (res.success && res.pages[0]) {
        setPageCount(res.page_count);
        setSvg(annotate(res.pages[0].svg));
      } else if (res.success && res.page_count > 0 && pageNum >= res.page_count) {
        // 쪽이 줄어 보던 쪽이 없어졌다: 마지막 쪽으로 (쪽이 바뀌면 다시 그린다)
        setPageCount(res.page_count);
        setPage(res.page_count - 1);
      }
    } catch (e) {
      if (my === renderSeq.current) setRenderError(`미리보기를 그리지 못했습니다(${errorText(e)}). 값 넣기와 저장은 그대로 됩니다.`);
    }
  }, [annotate, sidecarCall, file.path]);

  /** 새 문서 바이트로 미리보기 교체 (초기 로드 + dry_run 갱신). 일꾼이 제때(8초) 못 열면 사이드카 렌더로 */
  const loadPreviewDoc = useCallback(async (b64: string) => {
    // 창을 닫은 뒤 늦게 온 미리보기·저장 응답이 일꾼을 새로 만들면 아무도 끄지 않는다
    if (closed.current) return;
    docB64Ref.current = b64;
    const bytes = b64ToBytes(b64);
    // 일꾼은 받은 차례대로 일한다: 여는 사이 들어온 그리기 요청도 새 문서로 그린다
    rhwpRef.current ??= new KordocPreview();
    try {
      const meta = await rhwpRef.current.open(bytes.slice()); // 일꾼에 넘기는 사본 (넘긴 버퍼는 이쪽에서 못 쓴다)
      rhwpReady.current = true;
      setPageCount(meta.pageCount);
      // 값을 지우거나 줄여 쪽이 줄면 보던 쪽이 없다: 마지막 쪽으로 옮긴다. 그대로 두면 없는 쪽을 그리려다
      // 미리보기 자리에 "그리지 못했습니다"가 뜨고 쪽 표시가 "2 / 1"로 남았다
      const last = Math.max(0, meta.pageCount - 1);
      if (pageRef.current > last) { pageRef.current = last; setPage(last); }
      setWasmOk(true);
    } catch (e) {
      // 새 열기가 덮은 앞 열기의 거절("미리보기를 닫았습니다")은 지금 문서와 상관없다: 대체 렌더로 넘기지 않는다
      if (docB64Ref.current !== b64) return;
      console.warn("[FillWizard] rhwp 문서 열기 실패 — 사이드카 폴백:", e);
      rhwpReady.current = false;
      setWasmOk(false);
    }
  }, []);

  /** 칸 목록을 읽은 양식의 지문 */
  const stamp = useRef<string | undefined>(undefined);
  /** 지금 출처: 칸을 다시 읽는 사이(1초쯤) 넣은 값이 저장을 누를 때의 옛 목록에 없어 사라지지 않게 */
  const latestSources = useRef(sources);
  latestSources.current = sources;
  const latestValues = useRef(values);
  latestValues.current = values;
  /** 읽은 칸 목록을 화면에 (keep: 넣던 값을 지킨다). 돌려줌: 넣은 값이 있는데 새 목록에 없는 칸 이름 */
  const showFields = (res: FormSchemaRes, keep: boolean) => {
    // 같은 이름 칸이 여러 곳이면(위임인·수임인 줄의 "성명") 값 하나를 같이 쓰므로 입력 칸도 하나로 (둘이면 React 열쇠가 겹쳐 입력이 엉켰다)
    setFields(res.fields.filter((f, i) => res.fields.findIndex((g) => g.label === f.label) === i));
    setPlaces(placesByLabel(res.fields));
    setLists(res.lists ?? []);
    if (!keep) setListValues({});
    const clashing = clashGroups(res.fields);
    setClash(clashing);
    // 기존 값은 초기값 + 출처 '양식 기존 값'. 같은 이름 칸이 둘이면 입력 칸이 가리키는 앞 칸의 값만 (뒤 칸 값이 앞 칸 입력에 보였다)
    const init: Record<string, string> = {};
    const src: Record<string, ValueSource> = {};
    for (const f of res.fields.filter((f, i) => res.fields.findIndex((g) => g.label === f.label) === i)) {
      if (!f.empty && f.value.trim() && !clashing.has(f.label)) {
        init[f.label] = f.value.trim();
        src[f.label] = { kind: "existing" };
      }
    }
    // 다시 읽기(바깥에서 고친 양식): 넣던 값은 그대로 두고 칸 목록과 양식에 있던 값만 새로
    const mine = Object.entries(keep ? latestSources.current : {}).filter(([, s]) => s.kind !== "existing").map(([k]) => k);
    setValues((v) => ({ ...init, ...Object.fromEntries(mine.map((k) => [k, v[k] ?? ""])) }));
    setSources((s) => ({ ...src, ...Object.fromEntries(mine.map((k) => [k, s[k]])) }));
    stamp.current = res.stamp;
    originalB64.current = res.doc_b64 ?? null;
    return mine.filter((k) => latestValues.current[k]?.trim() && !res.fields.some((f) => f.label === k));
  };

  // ── 초기 로드: form_schema ──
  useEffect(() => {
    let cancelled = false;
    closed.current = false;
    (async () => {
      try {
        const res = await sidecarCall("form_schema", { input_path: file.path, include_doc: true }) as FormSchemaRes;
        if (cancelled) return;
        if (!res.success) { setLoadError(`${(res.error || "양식을 읽지 못했습니다").replace(/[.\s]+$/, "")}. 한글에서 열리는지 확인하고, HWP 면 HWPX 로 저장한 뒤 다시 고르세요.`); return; }
        if (!res.fillable) { setLoadError(`${(res.fillable_reason || "채우기를 지원하지 않는 형식입니다").replace(/[.\s]+$/, "")}. 한글 편집기로 열어 직접 채우세요.`); return; }
        showFields(res, false);
        if (res.doc_b64) await loadPreviewDoc(res.doc_b64);
      } catch (e) {
        if (!cancelled) setLoadError(errorText(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      closed.current = true;
      rhwpRef.current?.dispose();
      rhwpRef.current = null;
      rhwpReady.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.path]);

  // 페이지/문서 변경 시 렌더
  useEffect(() => {
    if (!loading && (rhwpReady.current || docB64Ref.current || file.path)) void renderPage(page);
  }, [page, loading, renderPage]);

  // ── 필드 포커스 → 미리보기 하이라이트 + 스크롤. 값이 들어간 칸이 보이면 그 자리를 상자로 짚는다 ──
  useEffect(() => {
    const root = previewRef.current;
    if (!root) return;
    root.querySelectorAll("[data-kd-hl]").forEach((e) => e.remove());
    const valueEls = [...root.querySelectorAll<SVGTextElement>("text[data-kd-value]")].filter((el) => el.getAttribute("data-kd-value") === focusedLabel);
    const els = root.querySelectorAll<SVGTextElement>("text[data-kd-label]");
    let scrolled = false;
    els.forEach((el) => {
      const hit = el.getAttribute("data-kd-label") === focusedLabel;
      el.style.fill = hit ? "var(--color-accent)" : "";
      el.style.fontWeight = hit ? "700" : "";
      // 고대비(강제 색)는 글자색을 지워 굵기만 남는다: 표지를 달아 강제 색 규칙이 윤곽선으로 짚는다 (app.css)
      el.toggleAttribute("data-kd-on", hit);
      if (hit && !scrolled && !valueEls.length) {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        scrolled = true;
      }
    });
    const svgEl = valueEls[0]?.ownerSVGElement;
    if (!svgEl) return;
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const el of valueEls) {
      const b = el.getBBox();
      x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y); x2 = Math.max(x2, b.x + b.width); y2 = Math.max(y2, b.y + b.height);
    }
    if (!Number.isFinite(x1)) return;
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("data-kd-hl", "1");
    rect.setAttribute("x", String(x1 - 3)); rect.setAttribute("y", String(y1 - 3));
    rect.setAttribute("width", String(x2 - x1 + 6)); rect.setAttribute("height", String(y2 - y1 + 6));
    rect.setAttribute("rx", "2");
    rect.setAttribute("style", "fill: var(--color-accent); fill-opacity: 0.16; stroke: var(--color-accent); stroke-width: 1.5; pointer-events: none");
    svgEl.appendChild(rect);
    rect.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusedLabel, svg]);

  // ── 역방향 점프: 미리보기 라벨 클릭(키보드는 Enter·Space) → 폼 필드 포커스 ──
  const jumpToField = useCallback((label: string) => {
    if (!label) return;
    setFocusedLabel(label);
    const input = [...document.querySelectorAll<HTMLElement>("[data-kd-field]")].find((el) => el.getAttribute("data-kd-field") === label);
    input?.focus();
    input?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, []);
  const previewKeys = usePreviewLabelKeys(previewRef, [svg, shownFields], jumpToField, setFocusedLabel);
  /** 아직 빈 칸(필수·그 밖)과 서명·날인 칸: 저장 전에 무엇이 남았는지 (묶어 넣지 않는 칸은 따로 알린다) */
  const left = useMemo(() => remainingOf(shownFields, values, (l) => clash.has(l)), [shownFields, values, clash]);
  /** 남은 칸 줄. 채움 결과 상자 안에만 두면 값을 하나도 넣지 않았을 때(와 모두 지웠을 때) 꼭 채울 칸이 보이지 않았다 */
  const leftNotes = (left.required.length > 0 || left.empty.length > 0 || left.sign.length > 0) && (
    <>
      {(left.required.length > 0 || left.empty.length > 0) && (
        <p className="kd-small" data-kd-left style={{ color: left.required.length ? "var(--color-error)" : "var(--color-warning)" }}>
          {left.required.length > 0 ? `꼭 채울 칸 ${left.required.length}곳` : ""}
          {left.required.length > 0 && left.empty.length > 0 ? " · " : ""}
          {left.empty.length > 0 ? `빈칸 ${left.empty.length}곳` : ""}이 남았습니다:{" "}
          {[...left.required, ...left.empty].map((l, i) => (
            <span key={l}>{i > 0 && ", "}<button type="button" className="kd-link" onClick={() => jumpToField(l)}>{l}</button></span>
          ))}
        </p>
      )}
      {left.sign.length > 0 && (
        <p className="kd-small kd-muted">
          직접 서명하거나 도장을 찍을 칸: {left.sign.join(", ")}. 인쇄한 뒤 손으로 채우세요.
        </p>
      )}
    </>
  );

  /** 값을 고친 횟수 — 저장이 끝났을 때 저장을 시작한 뒤 또 고쳤는지 본다 */
  const edits = useRef(0);
  const setValue = useCallback((label: string, value: string, source: ValueSource = { kind: "manual" }) => {
    setValues((v) => ({ ...v, [label]: value }));
    setSources((s) => ({ ...s, [label]: source }));
    if (source.kind !== "existing") { setUnsaved(true); edits.current++; }
  }, []);
  /** 넣은 값(손으로 넣은 것·명부에서 가져온 것)이 저장 전이다 (닫기·Esc·완전 종료에서 한 번 묻는다) */
  const [unsaved, setUnsaved] = useState(false);
  const [askClose, setAskClose] = useState(false);
  const requestClose = useCallback(() => { if (unsaved) setAskClose(true); else onClose(); }, [unsaved, onClose]);
  // 묻는 줄이 뜨면 초점을 "계속 채우기"로 (Esc 로 물었는데 초점이 입력 칸에 남아 Tab 으로 한참 찾아야 했다).
  // 버리기 단추에 두면 Esc 뒤 Enter 한 번에 넣은 값이 사라진다. 바로 앞 Tab 이 "버리고 닫기".
  // "계속 채우기"로 줄이 사라지면 물을 때 있던 자리로 되돌린다
  const keepRef = useRef<HTMLButtonElement>(null);
  const askFrom = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!askClose) return;
    askFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    keepRef.current?.focus();
  }, [askClose]);
  const keepFilling = () => {
    setAskClose(false);
    const back = askFrom.current;
    askFrom.current = null;
    requestAnimationFrame(() => back?.isConnected && back.focus());
  };
  // 트레이 "완전 종료" 전에도 같은 것을 묻는다 (닫기만 묻고 끄기는 말없이 값을 버렸다)
  const { ask, dialog } = useAsk();
  useEffect(() => onQuitGuard(async () => !unsaved || askQuit(ask, "저장하지 않은 값", `${file.name}에 넣은 값을 아직 저장하지 않았습니다. 앱을 끄면 넣은 값은 사라집니다.`)), [unsaved, ask, file.name]);

  /** 채울 값만 추출 (빈 문자열 제외 — 코어가 빈 값 비우기를 지원하지 않음). 다시 읽은 양식에 없는 칸(places 에 없음)의 값은 보내지 않는다:
   *  화면에 보이지 않는 "성명" 값이 이름 앞부분이 같은 다른 칸에 들어갈 수 있다 */
  const fillValues = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(values)) {
      if (v.trim() && sources[k]?.kind !== "existing" && !clash.has(k) && places[k]) out[k] = v;
    }
    return out;
  }, [values, sources, clash, places]);
  const fillRows = useMemo(() => rowsToSend(lists, listValues), [lists, listValues]);
  const nothing = Object.keys(fillValues).length === 0 && Object.keys(fillRows).length === 0;
  /** 채우기에 보낼 목록 (목록이 없는 양식은 보내지 않는다) */
  const rowsParam = Object.keys(fillRows).length ? { rows: fillRows } : {};
  /** 보낼 값의 칸 자리: 엔진이 칸 목록과 다른 줄 칸에 넣으면 넣지 않고 알린다 */
  const fillPlaces = useMemo(() => Object.fromEntries(Object.keys(fillValues).filter((k) => places[k]).map((k) => [k, places[k]])), [fillValues, places]);

  // ── 명부(xlsx) 가져오기 — 출처 배지의 핵심 경로 ──
  const handleRosterImport = useCallback(async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [{ name: "명부 (엑셀·CSV)", extensions: ["xlsx", "xls", "csv"] }],
      });
      if (!selected) return;
      const rosterPath = Array.isArray(selected) ? selected[0] : selected;
      const rosterName = rosterPath.split(/[/\\]/).pop() ?? rosterPath;
      // 여러 장 만들기와 같은 명부 읽기(roster_read): 엑셀에 보이는 글(010-1234-5678·50%)·제목 줄 아래 머리 줄·작성요령·숨긴 시트 건너뛰기.
      // 예전엔 convert(json) 의 첫 표 원래 값을 넣어 1012345678·0.5 가 들어갔고 제목 줄이 있으면 "같은 열이 없습니다"로 끝났다
      const roster = await sidecarCall("roster_read", { path: rosterPath }) as { header: string[]; rows: Array<{ row: number; cells: string[] }> };
      if (!roster.rows.length) { showToast("명부에 값이 든 행이 없습니다(칸 이름 줄 아래 1행 이상 필요)", "error"); return; }

      // 헤더 → 필드 라벨 매핑, 첫 데이터 행 값 사용
      // 이름이 꼭 맞는 짝을 먼저 정하고, 앞부분만 맞는 짝은 남은 칸·남은 열끼리만. 처음 맞는 칸을 바로 잡으면
      // 성명(한자) 열이 성명 칸을 덮고 주소 열이 주소지 칸에 들어갔다. 손으로 넣은 값은 덮지 않는다
      let mapped = 0;
      const unpicked: string[] = [];
      const first = roster.rows[0];
      const heads = roster.header.map((h) => norm(h));
      const typed = (label: string) => sources[label]?.kind === "manual" && !!values[label]?.trim();
      const pairs = new Map<number, (typeof fields)[number]>();
      const taken = new Set<string>();
      heads.forEach((h, c) => {
        const f = h ? fields.find((x) => norm(x.label) === h && !taken.has(x.label) && !clash.has(x.label)) : undefined;
        if (f) { pairs.set(c, f); taken.add(f.label); }
      });
      heads.forEach((h, c) => {
        if (!h || pairs.has(c)) return;
        const f = fields.find((x) => { const fl = norm(x.label); return !taken.has(x.label) && !clash.has(x.label) && (fl.startsWith(h) || h.startsWith(fl)); });
        if (f) { pairs.set(c, f); taken.add(f.label); }
      });
      for (const [c, field] of pairs) {
        const val = first.cells[c]?.trim();
        if (!val || typed(field.label)) continue;
        // 선택지 칸은 값과 같은 선택지를 고른다. 같은 것이 없으면 넣지 않고 알린다(글을 넣으면 "□ 남 □ 여" 가 지워진다)
        const choice = field.type === "checkbox" && isChoiceCell(field.value) ? pickChoice(field.value, val) : val;
        if (choice === null) { unpicked.push(field.label); continue; }
        setValue(field.label, choice, {
          kind: "roster",
          detail: `${rosterName} ${colLetter(c)}${first.row}`,
        });
        mapped++;
      }
      const note = unpicked.length ? `명부 값과 같은 선택지가 없거나 다른 선택지가 이미 표시되어 넣지 않은 칸: ${unpicked.join(", ")}. 직접 고르세요` : "";
      showToast(mapped > 0 ? `명부에서 값 ${mapped}개를 가져왔습니다${note ? `. ${note}` : ""}` : note || "칸 이름과 같은 열이 없습니다", mapped > 0 ? "success" : "info");
    } catch (e) {
      showToast(`명부를 가져오지 못했습니다: ${errorText(e)}`, "error");
    }
  }, [fields, clash, values, sources, setValue, sidecarCall, showToast]);

  // ── 미리보기 반영 (dry_run, 값을 고치면 저절로) / 저장 ──
  const preview = useCallback(async () => {
    const seq = ++previewSeq.current;
    previewCtrl.current?.abort();
    const ac = new AbortController();
    previewCtrl.current = ac;
    if (nothing) {
      // 값을 모두 지우면 원본 그대로 보인다
      setFillResult(null);
      shown.current = [];
      if (originalB64.current && docB64Ref.current !== originalB64.current) {
        await loadPreviewDoc(originalB64.current);
        if (seq === previewSeq.current) await renderPage(pageRef.current);
      }
      return;
    }
    setBusy((b) => b || "preview");
    try {
      const res = await sidecarCall("form_fill", { input_path: file.path, values: fillValues, ...rowsParam, places: fillPlaces, dry_run: true }, { signal: ac.signal }) as FormFillRes;
      if (seq !== previewSeq.current) return;
      setFillResult(res);
      shown.current = drawn(res);
      if (res.doc_b64) {
        await loadPreviewDoc(res.doc_b64);
        if (seq === previewSeq.current) await renderPage(pageRef.current);
      }
    } catch (e) {
      if (seq === previewSeq.current && !isAbort(e)) setRenderError(`미리보기에 반영하지 못했습니다: ${errorText(e)}`);
    } finally {
      if (previewCtrl.current === ac) previewCtrl.current = null;
      setBusy((b) => (b === "preview" ? "" : b));
    }
    // rowsParam·nothing 은 fillRows·fillValues 에서 나온다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillValues, fillRows, fillPlaces, file.path, sidecarCall, loadPreviewDoc, renderPage]);

  // 값을 고치고 0.7초 쉬면 미리보기에 반영
  const firstValues = useRef(true);
  useEffect(() => {
    if (loading || loadError) return;
    if (firstValues.current) { firstValues.current = false; return; }
    const t = setTimeout(() => void preview(), 700);
    return () => clearTimeout(t);
    // 값이 바뀔 때만
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillValues, fillRows, loading]);

  const save = useCallback(async () => {
    if (nothing) {
      showToast("채울 값을 넣으세요", "info");
      return;
    }
    const name = `${file.name.replace(/\.[^.]+$/, "")}_채움.hwpx`;
    const dir = saveDir ?? (outputDir || dirName(file.path));
    const target = await pickSavePath(dir ? joinPath(dir, name) : name, [{ name: "HWPX 문서", extensions: ["hwpx"] }]);
    if (!target) return;
    setBusy("save");
    previewSeq.current++; // 저장 결과가 미리보기의 주인
    previewCtrl.current?.abort(); // 돌던 미리보기가 엔진을 잡고 있지 않게
    const startedAt = edits.current;
    const write = (expect?: string) => sidecarCall("form_fill", { input_path: file.path, values: fillValues, ...rowsParam, places: fillPlaces, output_path: target.path, overwrite: target.overwrite, ...(expect ? { expect_stamp: expect } : {}) }) as Promise<FormFillRes>;
    try {
      // 창을 연 사이 한글에서 같은 양식을 고쳐 저장했으면 먼저 묻는다: 신청인·대리인 구분만 맞바꾼 양식에 그대로 저장하면 값이 다른 사람 줄에 들어갔다
      let res: FormFillRes;
      try { res = await write(stamp.current); } catch (e) {
        if (!FORM_CHANGED.test(errorText(e))) throw e;
        const a = await ask({
          title: "양식 파일이 바뀌었습니다",
          body: <p className="kd-text" style={{ overflowWrap: "anywhere" }}>이 창을 연 뒤 다른 프로그램에서 같은 양식({file.name})을 고쳐 저장했습니다. 줄이나 칸 이름이 바뀌었으면 넣은 값이 다른 사람 칸에 들어갈 수 있습니다. 칸을 다시 확인해도 넣은 값은 그대로 남습니다.</p>,
          choices: [{ id: "cancel", label: "취소", variant: "ghost" }, { id: "save", label: "그대로 저장", variant: "secondary" }, { id: "check", label: "칸 다시 확인" }],
        });
        if (a === "check") {
          const now = await sidecarCall("form_schema", { input_path: file.path, include_doc: true }) as FormSchemaRes;
          if (!now.success || !now.fillable) throw new Error(now.error || now.fillable_reason || "바뀐 양식을 읽지 못했습니다");
          const gone = showFields(now, true);
          if (now.doc_b64) await loadPreviewDoc(now.doc_b64);
          showToast(`바뀐 양식으로 칸을 다시 읽었습니다. 미리보기에서 값이 들어간 자리를 확인한 뒤 다시 저장하세요${gone.length ? `. 바뀐 양식에 없는 칸이라 넣지 않는 값: ${gone.join(", ")}` : ""}`, "info");
        }
        if (a !== "save") return;
        res = await write();
      }
      setFillResult(res);
      shown.current = drawn(res);
      if (res.doc_b64) {
        await loadPreviewDoc(res.doc_b64);
        await renderPage(pageRef.current);
      }
      if (res.backup_path) showToast(backupNotice(res.backup_path, res.output_path), "info");
      if (res.success) {
        // 저장하는 사이(경로 고른 뒤 채우기·다시 읽기 1~2초) 또 고친 값은 파일에 없다: 저장 전으로 남겨 닫을 때 묻게 한다
        if (edits.current === startedAt) setUnsaved(false);
        setAskClose(false);
        showToast(`저장했습니다${res.output_path ? ` (${res.output_path.split(/[\\/]/).pop()})` : ""}: ${filledText(res)}${verified(res) ? " · 다시 읽어 확인함" : res.elsewhere?.length ? " · 이름이 다른 칸에 넣은 값은 자리를 확인하세요" : res.misplaced?.length || res.label_cells?.length ? " · 넣지 않은 값이 있습니다" : ""}${left.required.length ? ` · 꼭 채울 칸 ${left.required.length}곳이 비었습니다` : ""}${res.left_vars?.length ? ` · {{ }} 글자가 남은 곳 ${res.left_vars.length}개` : ""}`, "success");
      }
    } catch (e) {
      showToast(`저장하지 못했습니다: ${errorText(e)}`, "error");
    } finally {
      setBusy("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillValues, fillRows, fillPlaces, file, outputDir, saveDir, sidecarCall, showToast, loadPreviewDoc, renderPage, left.required.length]);

  /** 칸 이름 → 값이 들어간 곳 */
  const placeOf = useMemo(() => new Map((fillResult?.filled ?? []).map((f) => [norm(f.label), f])), [fillResult]);

  const filledSet = useMemo(() => new Set(fillResult?.filled.map((f) => norm(f.label)) ?? []), [fillResult]);

  // ── 대화상자: Esc 닫기 · Tab 은 안에서만 · 연 단추로 포커스 되돌리기 ──
  const titleId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  useDialogKeys(boxRef, true, requestClose);
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    boxRef.current?.focus();
    return () => prev?.focus();
  }, []);

  // ── 렌더 ──
  return (
    <div ref={boxRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId}
      className="fixed inset-0 z-50 flex flex-col outline-none" style={{ backgroundColor: "var(--color-bg-primary)" }}>
      {/* 헤더 */}
      <div className="flex items-center gap-3 px-5 py-3 shrink-0" style={{ borderBottom: "1px solid var(--color-border)" }}>
        <div className="w-8 h-8 rounded-md flex items-center justify-center" style={{ backgroundColor: "var(--color-accent-subtle)", color: "var(--color-accent)" }}>
          <ClipboardList size={16} />
        </div>
        <div className="flex-1 min-w-0">
          <h2 id={titleId} className="kd-h3 truncate">양식 채우기: {file.name}</h2>
          <p className="kd-small kd-muted">
            원본 모양은 그대로 두고 값만 넣습니다
            {wasmOk === false && " · 미리보기는 간단한 그림으로 보입니다"}
          </p>
        </div>
        {askClose && (
          <span className="flex items-center gap-2 shrink-0" role="alert">
            <span className="kd-small" style={{ color: "var(--color-warning)" }}>넣은 값을 아직 저장하지 않았습니다</span>
            <button type="button" className="kd-link kd-small" onClick={onClose}>버리고 닫기</button>
            <button ref={keepRef} type="button" className="kd-link kd-small" onClick={keepFilling}>계속 채우기</button>
          </span>
        )}
        <button onClick={requestClose} type="button" className="kd-icon-btn" aria-label="닫기">
          <X size={16} style={{ color: "var(--color-text-muted)" }} />
        </button>
      </div>

      {loading ? (
        <div className="flex-1 flex items-center justify-center gap-2" style={{ color: "var(--color-text-muted)" }}>
          <Loader2 size={18} className="animate-spin" /> <span className="kd-text">양식의 칸을 찾는 중</span>
        </div>
      ) : loadError ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 px-8 text-center">
          <AlertTriangle size={28} style={{ color: "var(--color-warning)" }} />
          <p className="kd-text">{loadError}</p>
          <Button variant="secondary" size="sm" onClick={onClose}>닫기</Button>
        </div>
      ) : (
        <div className="flex-1 flex overflow-hidden">
          {/* ── 좌: 자동 생성 폼 ── */}
          <div className="flex flex-col overflow-hidden" style={{ width: 380, borderRight: "1px solid var(--color-border)" }}>
            <div className="flex items-center justify-between px-4 py-2.5 shrink-0">
              <span className="kd-label kd-num">
                입력 항목 {shownFields.length}개{lists.length > 0 && ` · 목록 ${lists.length}개`}
              </span>
              {(shownFields.length > 0 || !lists.length) && (
                <Button variant="secondary" size="sm" onClick={handleRosterImport} data-tip="엑셀·CSV 명부에서 칸 이름과 같은 열의 값을 가져옵니다">
                  <span className="flex items-center gap-1.5"><Table2 size={13} /> 명부에서 가져오기</span>
                </Button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto px-4 pb-4 space-y-3">
              {fields.length === 0 && lists.length === 0 && (
                <p className="kd-small px-3 py-2 rounded-md" style={{ backgroundColor: "var(--color-warning-subtle)", color: "var(--color-warning)" }}>
                  채울 칸을 찾지 못했습니다. 표에 이름 칸과 값 칸이 있거나 "성명:"처럼 쓴 양식인지 확인하세요.
                </p>
              )}
              {shownFields.map((f) => {
                const meta = TYPE_META[f.type];
                const src = sources[f.label];
                const wasFilled = filledSet.has(norm(f.label));
                const group = clash.get(f.label);
                if (group) {
                  // 엔진이 같은 이름으로 찾는 칸이 여러 곳: 어느 줄 칸에 들어갈지 몰라 넣지 않는다 (신고인 "성 명" 값이 사망자 "성명" 칸에 들어갔다)
                  return (
                    <div key={`${f.label}-${f.type}`} data-kd-clash={group.join("|")}>
                      <p className="kd-label flex items-center gap-1.5 mb-1">
                        <span style={{ color: "var(--color-text-muted)" }}>{meta.icon}</span>
                        {group.join(" · ")}
                        <span className="kd-badge" data-tone="warn">넣지 않음</span>
                      </p>
                      <p className="kd-small" style={{ color: "var(--color-warning)" }}>
                        이름이 띄어쓰기·괄호만 다른 칸이 여러 곳에 있어 값을 넣지 않습니다. 어느 칸인지 정할 수 없으니 저장한 문서를 한글 편집기에서 열어 직접 넣으세요.
                      </p>
                    </div>
                  );
                }
                return (
                  <div key={`${f.label}-${f.type}`}>
                    <label className="kd-label flex items-center gap-1.5 mb-1">
                      <span style={{ color: "var(--color-text-muted)" }}>{meta.icon}</span>
                      {f.label}
                      {f.required && <span style={{ color: "var(--color-error)" }}>*</span>}
                      {f.empty && !values[f.label]?.trim() && (
                        <span className="kd-badge" data-tone="warn">빈칸</span>
                      )}
                      {wasFilled && (
                        <span className="kd-badge" data-tone="ok">채움</span>
                      )}
                    </label>

                    {f.type === "checkbox" && isChoiceCell(f.value) ? (
                      // "□예 □아니오"·"[ ] 책임 [ ] 참여" 처럼 상자가 든 칸: 선택지마다 체크를 두고, 고른 상자만 바꾼 칸 글 전체를 보낸다
                      // (체크 하나로 "☑" 만 보내 칸에 선택지 글이 지워지고 "☑" 하나만 남았다. 엔진은 그 칸의 상자 글자만 바꾼다)
                      <div className="kd-small flex flex-wrap items-center gap-3 px-3 py-2 rounded-md" style={{ minHeight: 36, backgroundColor: "var(--color-bg-secondary)", border: "1px solid var(--color-border)", color: "var(--color-text-primary)" }}>
                        {choicesOf(f.value).map((label, i) => {
                          // 넣은 값에 상자가 없으면(글로 들어온 값) 칸 글에서 다시 고른다: 그 글에 체크를 눌러도 아무것도 바뀌지 않았다
                          const cur = marksOf(values[f.label] ?? "").length ? values[f.label] : f.value;
                          const marks = marksOf(cur);
                          return (
                            <label key={i} className="flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                data-kd-field={i === 0 ? f.label : undefined}
                                checked={!!marks[i]}
                                onFocus={() => setFocusedLabel(f.label)}
                                onChange={(e) => setValue(f.label, toggleChoice(cur, i, e.target.checked))}
                              />
                              {label || `선택 ${i + 1}`}
                            </label>
                          );
                        })}
                      </div>
                    ) : f.type === "checkbox" ? (
                      <label className="kd-small flex items-center gap-2 px-3 py-2 rounded-md cursor-pointer" style={{ minHeight: 36, backgroundColor: "var(--color-bg-secondary)", border: "1px solid var(--color-border)", color: "var(--color-text-primary)" }}>
                        <input
                          type="checkbox"
                          data-kd-field={f.label}
                          checked={values[f.label] === "☑"}
                          onFocus={() => setFocusedLabel(f.label)}
                          onChange={(e) => setValue(f.label, e.target.checked ? "☑" : "")}
                        />
                        {f.var === "check" ? "이 글을 문서에 넣기" : "체크 표시"}
                      </label>
                    ) : f.var === "lines" ? (
                      <textarea
                        data-kd-field={f.label}
                        rows={3}
                        placeholder={VAR_HINT.lines}
                        value={values[f.label] ?? ""}
                        className="kd-textarea w-full"
                        aria-label={f.label}
                        onFocus={() => setFocusedLabel(f.label)}
                        onChange={(e) => setValue(f.label, e.target.value)}
                      />
                    ) : f.type === "date" ? (
                      // 들어갈 값을 글자 칸에 그대로 보인다(명부에서 온 날짜·양식에 있던 날짜가 안 보이고 지울 수도 없던 것).
                      // 달력은 고르는 보조 수단: 고르면 글자 칸에 "2026. 11. 20." 꼴로 들어간다. 시각·기간은 글자 칸에 직접 적는다
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          data-kd-field={f.label}
                          placeholder={f.value.trim() || "예: 2026. 11. 20."}
                          value={values[f.label] ?? ""}
                          className="kd-input flex-1 min-w-0"
                          onFocus={() => setFocusedLabel(f.label)}
                          onChange={(e) => setValue(f.label, e.target.value)}
                        />
                        <input
                          type="date"
                          // 상한이 없으면 연도 칸이 여섯 자리까지 받는다: 네 자리에서 월 칸으로 넘어가게
                          max="9999-12-31"
                          className="kd-input flex-none"
                          style={{ width: 132 }}
                          aria-label={`${f.label} 달력에서 고르기`}
                          onFocus={() => setFocusedLabel(f.label)}
                          // 연-월-일 꼴일 때만 넣는다 (연도가 네 자리를 넘은 "20261-11-20" 이 값 칸에 그대로 들어갔다)
                          onChange={(e) => { if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) setValue(f.label, isoToKoreanDate(e.target.value)); }}
                        />
                      </div>
                    ) : (
                      <input
                        type="text"
                        data-kd-field={f.label}
                        placeholder={f.value.trim() || (f.var && VAR_HINT[f.var]) || meta.hint}
                        value={values[f.label] ?? ""}
                        className="kd-input w-full"
                        onFocus={() => setFocusedLabel(f.label)}
                        onChange={(e) => setValue(f.label, e.target.value)}
                      />
                    )}

                    {/* 출처 배지 — "성명=홍길동 ← 명부.xlsx B2" · 값이 들어간 곳 */}
                    {src && values[f.label]?.trim() && (
                      <p className="kd-small kd-muted mt-1">
                        {src.kind === "roster" && `← ${src.detail}`}
                        {src.kind === "existing" && "← 양식 기존 값"}
                        {src.kind === "manual" && "← 직접 입력"}
                        {placeOf.get(norm(f.label)) && src.kind !== "existing" && (
                          <button type="button" className="ml-2" style={{ color: focusedLabel === f.label ? "var(--color-accent)" : "inherit", textDecoration: "underline", textUnderlineOffset: 2 }}
                            onClick={() => setFocusedLabel(f.label)}>
                            넣은 곳: {placeText(placeOf.get(norm(f.label))!)}
                          </button>
                        )}
                      </p>
                    )}
                    {/* 원래 들어 있던 값을 지웠다: 빈 값은 문서에 넣지 못해 옛 값이 그대로 남는다 (칸이 비어 보인다고 지워진 줄 알지 않게) */}
                    {!f.empty && f.value.trim() && !values[f.label]?.trim() && (
                      <p className="kd-small mt-1" style={{ color: "var(--color-warning)" }}>
                        칸을 비워도 문서에 원래 있던 값은 지워지지 않고 그대로 남습니다. 지우려면 저장한 문서를 한글 편집기에서 열어 고치세요.
                      </p>
                    )}
                  </div>
                );
              })}

              {lists.map((l) => (
                <ListRows key={l.name} list={l} value={listValues[l.name]} onChange={(v) => { setListValues((all) => ({ ...all, [l.name]: v })); setUnsaved(true); edits.current++; }} />
              ))}

              {/* 채움 결과가 아직 없을 때의 남은 칸 줄 (결과가 있으면 그 상자 안에). 꼭 채울 칸이 있는 양식만: 없으면 모든 칸이 빈칸이라 알릴 것이 없다 */}
              {!fillResult && left.required.length > 0 && (
                <div className="rounded-md px-3 py-2.5 space-y-1.5" style={{ backgroundColor: "var(--color-bg-secondary)", border: "1px solid var(--color-border)" }}>{leftNotes}</div>
              )}
              {/* 채움 결과 리포트 */}
              {fillResult && (
                <div className="rounded-md px-3 py-2.5 space-y-1.5" style={{ backgroundColor: "var(--color-bg-secondary)", border: "1px solid var(--color-border)" }}>
                  <div className="kd-label flex items-center gap-1.5" style={{ color: verified(fillResult) ? "var(--color-success)" : "var(--color-warning)" }}>
                    <ShieldCheck size={13} />
                    {verified(fillResult)
                      ? `다시 읽어 확인함 · ${filledText(fillResult)} · 바뀐 곳 ${fillResult.verification.changed_blocks}곳`
                      : !fillResult.verification.reparse_ok
                        ? "다시 읽어 확인하지 못했습니다. 저장한 파일을 열어 확인하세요"
                        : fillResult.elsewhere?.length
                          ? `칸 ${fillResult.filled.length}개 채움 · 이름이 다른 칸에 넣은 값이 있어 아래 자리를 미리보기에서 확인하세요`
                          : `칸 ${fillResult.filled.length}개 채움 · 넣지 않은 값이 있어 아래를 확인하세요`}
                  </div>
                  {(fillResult.left_vars?.length ?? 0) > 0 && (
                    <p className="kd-small" style={{ color: "var(--color-warning)" }}>
                      값을 넣지 않아 문서에 글자 그대로 남는 자리: {fillResult.left_vars!.map((v) => `{{${v}}}`).join(", ")}. 값을 넣거나, 저장한 문서를 편집기에서 열어 지우세요.
                    </p>
                  )}
                  {(fillResult.var_notes?.length ?? 0) > 0 && (
                    <p className="kd-small" style={{ color: "var(--color-warning)" }}>
                      서식에서 고칠 곳: {fillResult.var_notes!.join(" ")}
                    </p>
                  )}
                  {(fillResult.misplaced?.length ?? 0) > 0 && (
                    <p className="kd-small" style={{ color: "var(--color-warning)" }}>
                      칸 목록과 다른 줄의 칸에 들어가려 해 넣지 않았습니다: {fillResult.misplaced!.join(", ")}. 편집기에서 직접 넣으세요.
                    </p>
                  )}
                  {(fillResult.label_cells?.length ?? 0) > 0 && (
                    <p className="kd-small" style={{ color: "var(--color-warning)" }}>
                      넣을 칸에 다른 칸 이름이나 고르기 표지가 적혀 있어 넣지 않았습니다(넣으면 그 글이 지워집니다): {fillResult.label_cells!.map((c) => `${c.key} → "${c.label}" 칸`).join(", ")}. 편집기에서 직접 넣으세요.
                    </p>
                  )}
                  {(fillResult.elsewhere?.length ?? 0) > 0 && (
                    <p className="kd-small" style={{ color: "var(--color-warning)" }}>
                      이름이 다른 칸에 넣었습니다: {fillResult.elsewhere!.map((e) => `${e.key} → ${e.label} 칸`).join(", ")}. 자리가 틀렸으면 그 값을 지우고 편집기에서 직접 넣으세요.
                    </p>
                  )}
                  {fillResult.unmatched.length > 0 && (
                    <p className="kd-small" style={{ color: "var(--color-warning)" }}>
                      들어갈 칸을 못 찾음: {fillResult.unmatched.join(", ")}
                    </p>
                  )}
                  {(fillResult.overwritten?.length ?? 0) > 0 && (
                    <p className="kd-small" style={{ color: "var(--color-warning)" }}>
                      다른 칸과 같은 자리를 가리켜 뒤 값에 덮였습니다: {fillResult.overwritten!.join(", ")}. 필요하면 편집기에서 직접 넣으세요.
                    </p>
                  )}
                  {(fillResult.rejected?.length ?? 0) > 0 && (
                    <p className="kd-small" style={{ color: "var(--color-warning)" }}>
                      같은 이름 칸이 여러 곳에 있어 넣지 않았습니다: {fillResult.rejected!.join(", ")}. 다른 칸을 덮지 않으려는 것이니 편집기에서 직접 넣으세요.
                    </p>
                  )}
                  {(fillResult.same_elsewhere?.length ?? 0) > 0 && (
                    <p className="kd-small" style={{ color: "var(--color-warning)" }}>
                      같은 이름 칸이 여러 곳에 있어 고른 칸에만 넣었습니다: {fillResult.same_elsewhere!.join(", ")}. 다른 칸(다른 사람 줄 등)도 고르려면 편집기에서 직접 고르세요.
                    </p>
                  )}
                  {(fillResult.same_left?.length ?? 0) > 0 && (
                    <p className="kd-small" style={{ color: "var(--color-warning)" }}>
                      같은 이름의 빈칸이 더 있어 앞 칸에만 넣었습니다: {fillResult.same_left!.join(", ")}. 다른 사람의 칸일 수 있어 비워 뒀으니, 필요하면 편집기에서 직접 넣으세요.
                    </p>
                  )}
                  {leftNotes}
                  {fillResult.output_path && (
                    <button type="button" className="kd-link kd-small" onClick={() => onOpenFolder(fillResult.output_path)}>
                      <FolderOpen size={12} /> 폴더에서 보기
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* 푸터 버튼 */}
            <div className="flex items-center gap-2 px-4 py-3 shrink-0" style={{ borderTop: "1px solid var(--color-border)" }}>
              <span className="kd-small kd-muted flex-1" aria-live="polite">
                {busy === "preview" ? "미리보기에 넣는 중" : "고치면 미리보기에 바로 보입니다"}
              </span>
              <Button size="sm" onClick={() => void save()} disabled={busy === "save"} data-tip="값을 넣은 새 HWPX 파일로 저장합니다. 원본 양식은 그대로입니다">
                <span className="flex items-center justify-center gap-1.5">
                  {busy === "save" ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} HWPX 저장
                </span>
              </Button>
            </div>
          </div>

          {/* ── 우: rhwp SVG 미리보기 ── */}
          <div className="flex-1 flex flex-col overflow-hidden" style={{ backgroundColor: "var(--color-bg-secondary)" }}>
            <div className="flex items-center justify-center gap-3 py-2 shrink-0">
              <button onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} className="kd-icon-btn" aria-label="앞 쪽">
                <ChevronLeft size={15} />
              </button>
              <span className="kd-small kd-muted kd-num">
                {pageCount > 0 ? `${page + 1} / ${pageCount}` : "쪽 읽는 중"}
              </span>
              <button onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))} disabled={page >= pageCount - 1} className="kd-icon-btn" aria-label="다음 쪽">
                <ChevronRight size={15} />
              </button>
            </div>
            <div ref={previewRef} className="flex-1 overflow-auto px-6 pb-6" {...previewKeys}>
              {renderError ? (
                <p className="kd-small text-center mt-8" style={{ color: "var(--color-error)" }}>{renderError}</p>
              ) : svg ? (
                <div
                  className="kd-preview mx-auto rounded shadow-lg"
                  style={{ maxWidth: 900, backgroundColor: "var(--color-paper)" }}
                  // rhwp WASM이 생성한 SVG (로컬 신뢰 소스) — 라벨 어노테이션만 후처리
                  dangerouslySetInnerHTML={previewHtml}
                />
              ) : (
                <div className="flex items-center justify-center gap-2 mt-12" style={{ color: "var(--color-text-muted)" }}>
                  <Loader2 size={16} className="animate-spin" /> <span className="kd-small">그리는 중</span>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {dialog}
    </div>
  );
}
