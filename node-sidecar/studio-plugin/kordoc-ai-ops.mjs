/**
 * 편집기 AI 의 문서 연산 — rhwp HwpDocument(공개 WASM API)만 받아 읽고 고치는 순수 함수들.
 * 편집기 안에서는 kordoc-ai-plugin.mjs 가 읽기는 host.read, 고치기는 host.transaction(실행 취소 한 단계)으로 감싼다.
 * Node 시험은 같은 함수를 엔진에 바로 건다.
 *
 * 자리 표기 (모델이 보는 것):
 *   문단 "0.12"      = 구역 0 의 12번째 본문 문단
 *   표   "0.5.0"     = 구역 0, 5번 문단의 0번 컨트롤(표)
 *   칸   (행, 열)    = 0부터. 병합 칸은 왼쪽 위 칸 자리로
 * 고치기 연산은 실패해도 문서를 바꾸기 전에 멈추도록 먼저 모두 확인하고, 이유를 문장으로 돌려준다(throw new OpError).
 */

import { outOfNumber } from './whole-cut.mjs';

export class OpError extends Error {}

const j = (s) => (typeof s === 'string' ? JSON.parse(s) : s);
const fail = (msg) => { throw new OpError(msg); };
/** 사용자 서식 칸 이름 가운데 앱 내부용 (보이지 않게) */
const INTERNAL_FIELD = /^__kordoc_/;
const CTRL_CHAR = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;
/** 문서에 쓸 글: \r\n·\r 은 줄바꿈(\n)으로 보고(줄바꿈 검사가 받는다), 탭 밖의 제어 글자는 뺀다.
 *  \u000b·\u0002 가 든 글을 그대로 넣으면 HWP 로 저장했다 다시 열 때 그 뒤 글이 잘렸고("A\u000bB" → "A"), \r 은 문단 안 줄바꿈이 됐다 */
const clean = (s) => (typeof s === 'string' ? s.replace(/\r\n?/g, '\n').replace(CTRL_CHAR, '') : s);
/** 스타일·글꼴 이름 글자 수 상한 (10만 자 이름이 그대로 문서 스타일·글꼴 목록에 들어갔다) */
const NAME_CHARS = 50;
const nameOk = (what, s) => { if ([...s].length > NAME_CHARS) fail(`${what}은 ${NAME_CHARS}자까지 쓸 수 있습니다.`); return s; };
/** 0 이상 정수인가 (모델이 "1"·1.5 를 줄 수 있다) */
const isIndex = (v) => Number.isInteger(v) && v >= 0;
/** 자리 번호 상한: 엔진(WASM)은 번호를 32비트로 받아 2^32+N 이 N 으로 잘린다(0.4294967301.0 이 0.5.0 표를 고쳤다).
 *  문서에 이만한 구역·문단·칸·개체는 없으니 2^31 이상은 자리 표기 어디서든 없는 자리로 거절한다 */
const MAX_INDEX = 2 ** 31;
const tooBig = (nums) => nums.some((n) => !(n < MAX_INDEX));

// ── 자리 ──

export function parsePara(id) {
  // 숫자로 온 자리는 받지 않는다: JSON 숫자 0.10 은 0.1 이 되어 다른 문단을 지웠다
  if (typeof id !== 'string') fail(`문단 자리 ${JSON.stringify(id)} 는 "0.12" 처럼 따옴표 친 글로 주세요 (숫자 0.10 은 0.1 이 됩니다).`);
  const m = /^(\d+)\.(\d+)$/.exec(id.trim());
  if (!m) fail(`문단 자리 "${id}" 를 읽지 못했습니다. read_document 가 준 "구역.문단" 꼴(예: 0.12)로 주세요.`);
  const p = { sec: Number(m[1]), para: Number(m[2]) };
  if (tooBig([p.sec, p.para])) fail(`문단 ${id.trim()} 이 없습니다. read_document 로 다시 확인하세요.`);
  return p;
}

/** 문단 자리 목록 (겹친 것은 하나로) */
function uniqueParas(ids) {
  const seen = new Set();
  return (ids ?? []).map(parsePara).filter((p) => { const k = `${p.sec}.${p.para}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/**
 * 표 자리: 본문 표 "구역.문단.번호", 칸 안의 표는 그 뒤에 ">칸.칸문단.번호" 를 잇는다 (예: 0.5.0>13.4.0).
 * inner: 바깥에서 안쪽으로 [{ cell, cellPara, ctrl }] — 칸 cell 의 문단 cellPara 에 든 번호 ctrl 의 표
 */
export function parseTable(id) {
  const raw = String(id ?? '').trim();
  const m = /^(\d+)\.(\d+)\.(\d+)((?:>\d+\.\d+\.\d+)*)$/.exec(raw);
  if (!m) fail(`표 자리 "${id}" 를 읽지 못했습니다. read_document·read_table 이 준 "구역.문단.번호" 꼴(예: 0.5.0, 칸 안의 표는 0.5.0>3.0.0)로 주세요.`);
  const inner = m[4] ? m[4].slice(1).split('>').map((x) => { const [cell, cellPara, ctrl] = x.split('.').map(Number); return { cell, cellPara, ctrl }; }) : [];
  const t = { sec: Number(m[1]), para: Number(m[2]), ctrl: Number(m[3]), inner };
  if (tooBig([t.sec, t.para, t.ctrl, ...inner.flatMap((x) => [x.cell, x.cellPara, x.ctrl])])) fail(`표 ${raw} 이 없습니다. read_document·read_table 로 다시 확인하세요.`);
  return t;
}

const tableId = (t) => [`${t.sec}.${t.para}.${t.ctrl}`, ...t.inner.map((x) => `${x.cell}.${x.cellPara}.${x.ctrl}`)].join('>');

/** 칸 안의 표의 칸 문단까지 가는 경로 (엔진의 ByPath API 꼴) */
function cellPath(t, cellIdx, cellPara) {
  const ctrls = [t.ctrl, ...t.inner.map((x) => x.ctrl)];
  const steps = [...t.inner.map((x) => [x.cell, x.cellPara]), [cellIdx, cellPara]];
  return JSON.stringify(steps.map(([cellIndex, cellParaIndex], i) => ({ controlIndex: ctrls[i], cellIndex, cellParaIndex })));
}

/** 표 칸 읽기·쓰기 (본문 표는 평면 API, 칸 안의 표는 경로 API) */
function cellApi(doc, t) {
  if (!t.inner?.length) {
    const a = (c) => [t.sec, t.para, t.ctrl, c];
    return {
      dims: () => j(doc.getTableDimensions(t.sec, t.para, t.ctrl)),
      info: (c) => j(doc.getCellInfo(t.sec, t.para, t.ctrl, c)),
      paras: (c) => doc.getCellParagraphCount(...a(c)),
      len: (c, cp) => doc.getCellParagraphLength(...a(c), cp),
      text: (c, cp, n) => doc.getTextInCell(...a(c), cp, 0, n),
      del: (c, cp, off, n) => doc.deleteTextInCell(...a(c), cp, off, n),
      ins: (c, cp, off, s) => doc.insertTextInCell(...a(c), cp, off, s),
      merge: (c, cp) => doc.mergeParagraphInCell(...a(c), cp),
      split: (c, cp, off) => doc.splitParagraphInCell(...a(c), cp, off),
      prefix: (c, cp) => [{ controlIndex: t.ctrl, cellIndex: c, cellParaIndex: cp }],
    };
  }
  const p = (c, cp) => cellPath(t, c, cp);
  return {
    dims: () => j(doc.getTableDimensionsByPath(t.sec, t.para, p(0, 0))),
    info: (c) => j(doc.getCellInfoByPath(t.sec, t.para, p(c, 0))),
    paras: (c) => doc.getCellParagraphCountByPath(t.sec, t.para, p(c, 0)),
    len: (c, cp) => doc.getCellParagraphLengthByPath(t.sec, t.para, p(c, cp)),
    text: (c, cp, n) => doc.getTextInCellByPath(t.sec, t.para, p(c, cp), 0, n),
    del: (c, cp, off, n) => doc.deleteTextInCellByPath(t.sec, t.para, p(c, cp), off, n),
    ins: (c, cp, off, s) => doc.insertTextInCellByPath(t.sec, t.para, p(c, cp), off, s),
    merge: (c, cp) => doc.mergeParagraphInCellByPath(t.sec, t.para, p(c, cp)),
    split: (c, cp, off) => doc.splitParagraphInCellByPath(t.sec, t.para, p(c, cp), off),
    prefix: (c, cp) => JSON.parse(p(c, cp)),
  };
}

/** 칸 c 의 문단들에 든 개체 (번호 순): 표면 그 자리, 그 밖은 'object' */
function cellObjects(doc, t, api, c) {
  const out = [];
  const n = api.paras(c);
  for (let cp = 0; cp < n; cp++) {
    for (let k = 0; k < 20; k++) {
      try {
        const d = j(doc.getTableDimensionsByPath(t.sec, t.para, JSON.stringify([...api.prefix(c, cp), { controlIndex: k, cellIndex: 0, cellParaIndex: 0 }])));
        out.push({ cellPara: cp, ctrl: k, rows: d.rowCount, cols: d.colCount });
      } catch (e) {
        if (/범위 초과/.test(String(e))) break; // 이 문단엔 더 없다
        // 단·구역 정의(cold·secd)는 글자 자리를 차지하지 않는 정의라 개체가 아니다: "표나 그림이 있어" 로 거절해 결재 점검표의
        // "□" 칸 30곳을 못 채웠다(코퍼스 250문서 2,099칸). 도형·그림이 아니고 문단에 글자 아닌 자리가 없으면 정의로 본다.
        // 수식처럼 글자 자리를 차지하는 개체는 종전대로 개체
        // 누름틀도 글자 자리를 차지하지 않으니 누름틀이 든 칸은 그대로 개체(누름틀 채우기로 안내). 칸 안의 표는 누름틀을 알 수 없어 종전대로
        if (!t.inner?.length && !isDrawing(doc, t, api, c, cp, k) && plainPara(api, c, cp) && !cellFieldNames(doc, t, c).length) continue;
        out.push({ cellPara: cp, ctrl: k, kind: 'object' }); // 표가 아닌 개체 (그림 등)
      }
    }
  }
  return out;
}

/** 칸 문단의 k 번째 컨트롤이 도형·그림인가 */
function isDrawing(doc, t, api, c, cp, k) {
  const path = JSON.stringify(api.prefix(c, cp));
  for (const ask of [() => doc.getCellShapePropertiesByPath(t.sec, t.para, path, k), () => doc.getCellPicturePropertiesByPath(t.sec, t.para, path, k)]) {
    try { ask(); return true; } catch { /* 그 갈래가 아니다 */ }
  }
  return false;
}

/** 칸 문단이 글자만으로 된다 (길이 = 글자 수, 제어 글자 없음) */
function plainPara(api, c, cp) {
  const len = api.len(c, cp);
  const txt = len ? api.text(c, cp, len) : '';
  return [...txt].length === len && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(txt);
}

function checkPara(doc, { sec, para }) {
  if (sec >= doc.getSectionCount() || para >= doc.getParagraphCount(sec)) fail(`문단 ${sec}.${para} 이 없습니다. read_document 로 다시 확인하세요.`);
}

const paraText = (doc, sec, para) => {
  const len = doc.getParagraphLength(sec, para);
  return len ? doc.getTextRange(sec, para, 0, len) : '';
};

/** 본문 문단마다 든 컨트롤 { "구역.문단": [{ctrlId, controlIndex}] }.
 *  getControls 의 list 0 이 본문이고, 그 문단 번호는 구역을 넘어 이어진다(구역마다 문단 수를 빼서 구역 문단으로) */
function bodyControls(doc) {
  const counts = Array.from({ length: doc.getSectionCount() }, (_, s) => doc.getParagraphCount(s));
  const out = new Map();
  for (const c of j(doc.getControls())) {
    if ((c.list ?? 0) !== 0) continue;
    let sec = 0;
    let para = c.para;
    while (sec < counts.length && para >= counts[sec]) { para -= counts[sec]; sec++; }
    const key = `${sec}.${para}`;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push({ ctrlId: String(c.ctrlId ?? '').trim(), controlIndex: c.controlIndex });
  }
  return out;
}

/** 글을 고쳐도 다치지 않는 컨트롤 (구역·단 정의, 쪽 번호 위치, 감추기, 머리말·꼬리말, 새 번호) */
const HARMLESS = new Set(['secd', 'cold', 'pgnp', 'pghd', 'head', 'foot', 'nwno']);
const hasObjects = (doc, sec, para, ctl = bodyControls(doc)) => (ctl.get(`${sec}.${para}`) ?? []).some((c) => !HARMLESS.has(c.ctrlId));

// ── 읽기 ──

/** 문서 개요: 본문 문단 글과 그 문단의 표. 문단 글은 자르지 않는다: 앞 400자만 주면 모델이 끝까지 읽을 길이 없어 본 만큼으로 고쳐 썼다
 *  (실문서 본문 문단 11,323개 가운데 400자 넘는 것은 1% 안쪽. 한 차례에 다 못 싣는 결과는 ai_agent_step 이 줄 단위로 자르고 알린다) */
export function outline(doc, { from = 0, count = 120 } = {}) {
  // 음수 from 은 앞에서부터 읽은 것을 from=-50 으로 알려 이어 읽을 번호가 어긋났다
  from ??= 0; // 작은 모델은 안 준 값을 null 로 채운다
  if (!isIndex(from)) fail('from 은 0 이상의 정수(몇 번째 문단부터)로 주세요.');
  const controls = bodyControls(doc);
  const blocks = [];
  let total = 0;
  for (let sec = 0; sec < doc.getSectionCount(); sec++) {
    const n = doc.getParagraphCount(sec);
    for (let para = 0; para < n; para++, total++) {
      if (total < from || blocks.length >= count) continue;
      const text = paraText(doc, sec, para).replace(CTRL_CHAR, '');
      const tables = (controls.get(`${sec}.${para}`) ?? []).filter((c) => c.ctrlId === 'tbl').map(({ controlIndex: ctrl }) => {
        const d = j(doc.getTableDimensions(sec, para, ctrl));
        return { id: `${sec}.${para}.${ctrl}`, rows: d.rowCount, cols: d.colCount };
      });
      blocks.push({ id: `${sec}.${para}`, text, ...(tables.length ? { tables } : {}) });
    }
  }
  return { total, from, blocks };
}

/** 표 한 개: 행·열 격자 (병합 칸은 왼쪽 위 자리에 글, 나머지 자리는 null) */
/** 표 읽기. from_row·row_count 로 줄 범위만 (긴 표를 나눠 읽게: 193줄 표 2만 4천 자가 작은 모델 몫 1천여 자로 잘렸다) */
export function readTable(doc, { table, from_row = 0, row_count }) {
  const t = parseTable(table);
  // 음수·0 줄 수는 빈 칸 목록을 "from_row 5, to_row 4" 처럼 돌려 표가 비었다고 읽혔다
  from_row ??= 0;
  if (!isIndex(from_row)) fail('from_row 는 0 이상의 정수(몇 번째 줄부터)로 주세요.');
  if (row_count !== undefined && row_count !== null && !(Number.isInteger(row_count) && row_count >= 1)) fail('row_count 는 1 이상의 정수(몇 줄)로 주세요.');
  const d = dims(doc, t, table);
  const api = cellApi(doc, t);
  const from = Math.max(0, Math.min(Number(from_row) || 0, d.rowCount));
  const to = row_count === undefined || row_count === null ? d.rowCount : Math.min(d.rowCount, from + Math.max(0, Number(row_count) || 0));
  const grid = Array.from({ length: d.rowCount }, () => Array(d.colCount).fill(null));
  // 줄 범위로 읽으면 표 맨 위 줄들(제목·열 머리)도 같이 준다: 열 머리가 없으면 모델이 어느 열인지 모르고, 외부 AI 로 보낼 때 전화·카드 열을 못 가렸다
  const headRows = Math.min(from, 3);
  const nested = [];
  for (const c of cells(doc, t)) {
    if (c.row < from || c.row >= to) {
      if (c.row < headRows) grid[c.row][c.col] = cellText(doc, t, c.cellIdx);
      continue;
    }
    grid[c.row][c.col] = cellText(doc, t, c.cellIdx);
    // 칸 안의 표: 자리를 알려 read_table·fill_cells 로 이어 갈 수 있게
    for (const o of cellObjects(doc, t, api, c.cellIdx)) {
      if (!o.kind) nested.push({ row: c.row, col: c.col, table: `${tableId(t)}>${c.cellIdx}.${o.cellPara}.${o.ctrl}`, rows: o.rows, cols: o.cols });
    }
  }
  const part = from > 0 || to < d.rowCount;
  return { table: tableId(t), rows: d.rowCount, cols: d.colCount, ...(part ? { from_row: from, to_row: to - 1 } : {}), ...(headRows ? { head: grid.slice(0, headRows) } : {}), cells: part ? grid.slice(from, to) : grid, ...(nested.length ? { nested } : {}) };
}

function dims(doc, t, table) {
  let d = null;
  // 구역·문단은 엔진에 묻기 전에 JS 에서 문서의 수와 견준다 (문단 자리의 checkPara 처럼: 엔진 오류에만 기대지 않는다)
  if (t.sec < doc.getSectionCount() && t.para < doc.getParagraphCount(t.sec)) {
    try { d = cellApi(doc, t).dims(); } catch { /* 표가 아닌 자리 */ }
  }
  if (!d?.rowCount) fail(`표 ${table} 이 없습니다. read_document·read_table 로 다시 확인하세요.`);
  return d;
}

/** 칸 문단에 표·그림 같은 개체가 있나 (칸 경로로 물어 "범위 초과"면 없음) */
const cellHasObjects = (doc, t, cellIdx) => cellObjects(doc, t, cellApi(doc, t), cellIdx).length > 0;
/** 본문 표(칸 안 표 아님) 칸에 든 누름틀 이름 */
const cellFieldNames = (doc, t, cellIdx) => (t.inner.length ? [] : j(doc.getFieldList())
  .filter((f) => f.name && !INTERNAL_FIELD.test(f.name) && f.location?.sectionIndex === t.sec && f.location.paraIndex === t.para
    && f.location.path?.length === 1 && f.location.path[0].controlIndex === t.ctrl && f.location.path[0].cellIndex === cellIdx)
  .map((f) => f.name));

/** 표의 칸 목록: 칸 수와 칸마다 행·열·합침. 그려진 칸 상자(getTableCellBboxes)로 만들면 쪽에 걸친 표·1×1 상자 표에서 칸이 빠지거나
 *  다른 칸 글을 그 자리에 보였고, 그 자리를 채우면 엉뚱한 칸이 지워졌다(실태조사서 (0,6) ↔ (1,0)) */
function cells(doc, t) {
  const api = cellApi(doc, t);
  const n = api.dims().cellCount;
  const out = [];
  for (let c = 0; c < n; c++) {
    const i = api.info(c);
    out.push({ cellIdx: c, row: i.row, col: i.col, rowSpan: i.rowSpan ?? 1, colSpan: i.colSpan ?? 1 });
  }
  return out;
}

const batchDepth = new WeakMap();
/** 엔진 묶음 모드: 고치기마다 쪽을 다시 나누지 않고 끝에 한 번. 5천 문단 문서 모두 바꾸기 265곳이 19초, 표 200×20 넣기가 240초 걸렸다
 *  (트랜잭션의 쪽 나누기 미루기로는 줄지 않았다). 안에서 또 불러도 한 번만 연다 */
export function inBatch(doc, fn) {
  const d = batchDepth.get(doc) ?? 0;
  if (d === 0 && typeof doc.beginBatch === 'function') doc.beginBatch();
  batchDepth.set(doc, d + 1);
  try {
    return fn();
  } finally {
    batchDepth.set(doc, d);
    if (d === 0 && typeof doc.endBatch === 'function') doc.endBatch();
  }
}

function cellText(doc, t, cellIdx) {
  const api = cellApi(doc, t);
  const n = api.paras(cellIdx);
  const lines = [];
  for (let cp = 0; cp < n; cp++) {
    const len = api.len(cellIdx, cp);
    lines.push(len ? api.text(cellIdx, cp, len).replace(CTRL_CHAR, '') : '');
  }
  return lines.join('\n');
}

/** 찾기 결과의 경로 → 그 칸이 든 표 자리 ("구역.문단.번호>칸.칸문단.번호…") */
function nestedTableId(h) {
  const path = h.cellPath;
  return [`${h.sec}.${h.para}.${path[0].controlIndex}`, ...path.slice(1).map((x, i) => `${path[i].cellIndex}.${path[i].cellParaIndex}.${x.controlIndex}`)].join('>');
}

/** 글 찾기 (본문·표 칸) */
/** 찾기 결과 가운데 글로 고칠 수 있는 것: 수식 스크립트 안에서 찾은 것은 뺀다 (그 자리는 문단 글 위치가 아니다) */
// 대소문자 구분: 구분하지 않으면 "IT" 바꾸기가 security·Digital 안까지 바꾸고 몇 번째 자리도 어긋났다
const textHits = (doc, text) => j(doc.searchAllText(text, true, true)).filter((h) => h.equationControl === undefined);

export function find(doc, { text }) {
  if (!text) fail('찾을 글이 비었습니다.');
  const hits = textHits(doc, text);
  const shown = hits.slice(0, 30);
  // 글상자 안 글도 칸 자리(cellContext)로 온다: 표 칸처럼 알리면 그 자리로 표 읽기·칸 채우기를 불러 실패했다
  const isTable = (sec, para, ctrl) => { try { doc.getTableDimensions(sec, para, ctrl); return true; } catch { return false; } };
  const isPathTable = (h) => { try { doc.getTableDimensionsByPath(h.sec, h.para, JSON.stringify(h.cellPath)); return true; } catch { return false; } };
  return {
    count: hits.length,
    ...(hits.length > shown.length ? { note: `앞 ${shown.length}곳만 보입니다. 더 길게 적어 찾으면 좁혀집니다.` } : {}),
    matches: shown.map((h, i) => ({ n: i + 1, ...(h.cellPath
      // 칸 안의 표: 그 안쪽 표 자리와 칸 번호. 칸 안의 글상자도 경로로 와서, 표가 아니면 글상자로 알린다(안쪽 표 자리로 알려 read_table 이 실패했다)
      ? (isPathTable(h) ? { at: nestedTableId(h), cell: h.cellPath.at(-1).cellIndex, offset: h.charOffset } : { at: `${h.sec}.${h.para}`, textbox: true, offset: h.charOffset })
      : h.cellContext && !isTable(h.sec, h.cellContext.parentPara, h.cellContext.ctrlIdx)
        // 글상자: 글상자가 놓인 본문 문단 자리 (고치기는 replace 로)
        ? { at: `${h.sec}.${h.cellContext.parentPara}`, textbox: true, offset: h.charOffset }
        : {
          at: h.cellContext ? `${h.sec}.${h.cellContext.parentPara}.${h.cellContext.ctrlIdx}` : `${h.sec}.${h.para}`,
          ...(h.cellContext ? { cell: h.cellContext.cellIdx } : {}),
          offset: h.charOffset,
        }), ...around(doc, h) })),
  };
}

/** 번지까지 적은 주소: 시·군·구 이름이 잘리거나 [ ] 로 떨어지면 남은 "자양로 117, 101동" 이 가리기 규칙에 안 걸린다 */
const ADDRESS = /(?:[가-힣]{1,10}(?:시|도|군|구|읍|면)\s+){1,4}[가-힣\d.·]{1,15}(?:로|길|동|리|가)\s*(?:산\s*)?\d[\d-]*(?:\s*,?\s*(?:지하\s*)?[\dA-Za-z]+\s*(?:동|호|층))*/g;
/** 글 s 를 n 에서 자를 자리: 번호·전자우편·주소 덩이 바깥 */
function outside(s, n, dir) {
  const p = outOfNumber(s, n, dir);
  // 주소는 길어도 100자 안이다 (긴 문단 전체를 찾은 곳마다 훑지 않는다)
  const base = Math.max(0, p - 100);
  for (const m of s.slice(base, p + 100).matchAll(ADDRESS)) {
    const at = base + m.index;
    if (at < p && p < at + m[0].length) return dir < 0 ? at : at + m[0].length;
  }
  return p;
}

/** 찾은 자리 앞뒤 글 (모델이 몇 번째인지 고를 수 있게) */
function around(doc, h) {
  let text;
  try {
    if (h.cellPath) {
      // 칸 안의 표도 앞뒤 글을 준다: 없으면 같은 글이 여럿일 때 몇 번째인지 고를 수 없었다
      const path = JSON.stringify(h.cellPath);
      const n = doc.getCellParagraphLengthByPath(h.sec, h.para, path);
      text = n ? doc.getTextInCellByPath(h.sec, h.para, path, 0, n) : '';
    } else if (h.cellContext) {
      const c = h.cellContext;
      const api = cellApi(doc, { sec: h.sec, para: c.parentPara, ctrl: c.ctrlIdx, inner: [] });
      text = api.text(c.cellIdx, c.cellPara, api.len(c.cellIdx, c.cellPara));
    } else text = paraText(doc, h.sec, h.para);
  } catch { return {}; }
  const cs = [...String(text ?? '').replace(CTRL_CHAR, ' ')];
  // 앞뒤를 자르는 자리와 [ ] 를 번호·전자우편·주소 덩이 바깥에 둔다: "900101-123456…"·"[010-]2345-6789" 는 가리기 규칙에 안 걸려 외부 AI 로 나갔다
  const s = cs.join('');
  const at = (n) => cs.slice(0, Math.max(0, n)).join('').length;
  const a = outside(s, at(h.charOffset), -1);
  const b = outside(s, at(h.charOffset + h.length), 1);
  const from = outside(s, Math.min(a, at(h.charOffset - 15)), -1);
  const to = outside(s, Math.max(b, at(h.charOffset + h.length + 15)), 1);
  return { context: `${from > 0 ? '…' : ''}${s.slice(from, a)}[${s.slice(a, b)}]${s.slice(b, to)}${to < s.length ? '…' : ''}` };
}

/** 찾은 자리(h)의 글자 o 에 든 누름틀 정보 */
function fieldInfoAt(doc, h, o) {
  try {
    const c = h.cellContext;
    const raw = h.cellPath ? doc.getFieldInfoAtByPath(h.sec, h.para, JSON.stringify(h.cellPath), o)
      : c ? doc.getFieldInfoAtInCell(h.sec, c.parentPara, c.ctrlIdx, c.cellIdx, c.cellPara, o, false)
        : doc.getFieldInfoAt(h.sec, h.para, o);
    return j(raw);
  } catch { return null; }
}

/** 글자 o 가 든 누름틀 id (없으면 -1) */
function fieldIdAt(doc, h, o) {
  const f = fieldInfoAt(doc, h, o);
  return f?.inField && o >= f.startCharIdx && o < f.endCharIdx ? f.fieldId : -1;
}

/** 바꿀 자리가 누름틀 경계를 넘는가: 글자마다 든 누름틀(없으면 -1)이 모두 같지 않으면 넘는다.
 *  넘는 채로 바꾸면 밖의 글(": ")이 누름틀 값 안으로 들어가 저장본에도 남았다 */
function crossesField(doc, h) {
  const info = (o) => fieldInfoAt(doc, h, o);
  const at = (o) => fieldIdAt(doc, h, o);
  const first = at(h.charOffset);
  for (let o = h.charOffset + 1; o < h.charOffset + h.length; o++) {
    if (at(o) !== first) return true;
    // 빈 누름틀(시작 = 끝)이 찾은 글 사이에 있다: 바꾸면 밖의 글이 그 누름틀 값이 됐다
    const f = info(o);
    if (f?.inField && f.startCharIdx === f.endCharIdx && f.startCharIdx === o) return true;
  }
  return false;
}

export function styles(doc) {
  return j(doc.getStyleList()).map((s) => ({ id: s.id, name: s.name, englishName: s.englishName, kind: s.type === 1 ? 'char' : 'para' }));
}

function styleByName(doc, name) {
  const all = styles(doc);
  const s = all.find((x) => x.name === name || x.englishName === name);
  if (!s) fail(`"${name}" 스타일이 없습니다. 있는 스타일: ${all.map((x) => x.name).join(', ')}`);
  return s;
}

/** 스타일 모양 요약 (모델이 읽을 만큼) */
export function readStyle(doc, { name }) {
  const s = styleByName(doc, name);
  const d = j(doc.getStyleDetail(s.id));
  const c = d.charProps ?? {};
  const p = d.paraProps ?? {};
  return {
    name: s.name, kind: s.kind,
    font: c.fontFamily, size_pt: c.fontSize ? c.fontSize / 100 : undefined, bold: c.bold, italic: c.italic, underline: c.underline, color: c.textColor,
    ...(s.kind === 'para' ? { align: p.alignment, line_spacing: p.lineSpacing, indent_pt: pt(p.indent), left_pt: pt(p.marginLeft), right_pt: pt(p.marginRight), before_pt: pt(p.spacingBefore), after_pt: pt(p.spacingAfter) } : {}),
  };
}

/** 엔진이 돌려주는 문단 길이 값(px, 96dpi) → pt */
const pt = (px) => (typeof px === 'number' ? Math.round(px * 0.75 * 10) / 10 : undefined);

export function fields(doc) {
  return j(doc.getFieldList()).filter((f) => f.name && !INTERNAL_FIELD.test(f.name)).map((f) => ({ name: f.name, value: f.value ?? '', ...(f.guide ? { guide: f.guide } : {}) }));
}

// ── 고치기 (부른 쪽이 트랜잭션 하나로 감싼다) ──

/** 찾아 바꾸기: occurrence 번째 하나(1부터) 또는 all. 본문·표 칸 모두 */
function replaceOp(doc, { find: text, replace: by = '', occurrence, all = false }) {
  if (!text) fail('바꿀 글이 비었습니다.');
  by = clean(by);
  if (/\n/.test(by)) fail('바꿀 글에 줄바꿈을 넣지 마세요. 새 문단은 insert_paragraphs 로 넣습니다.');
  const hits = textHits(doc, text);
  if (!hits.length) fail(`"${text}" 를 찾지 못했습니다. 본문과 표 칸만 찾습니다(머리말·꼬리말·각주 글은 편집기에서 직접 고치세요). read_document 로 글을 확인하세요.`);
  let targets;
  if (all) targets = hits;
  else if (occurrence !== undefined && occurrence !== null) {
    if (!Number.isInteger(occurrence) || occurrence < 1 || occurrence > hits.length) fail(`"${text}" 는 ${hits.length}곳에 있습니다. occurrence 는 1~${hits.length} 사이로 주세요.`);
    targets = [hits[occurrence - 1]];
  } else if (hits.length > 1) fail(`"${text}" 가 ${hits.length}곳에 있습니다. occurrence 로 몇 번째인지 정하거나 all 로 모두 바꾸세요.`);
  else targets = hits;
  if (targets.some((h) => crossesField(doc, h))) fail(`"${text}" 가 누름틀(입력 칸) 경계를 넘습니다. 누름틀 값은 fill_field 로, 밖의 글은 누름틀 앞뒤 글만 따로 바꾸세요.`);
  // 찾은 글과 바꿀 글의 같은 앞뒤는 두고 다른 가운데만 바꾼다("신청인: " → "신청인 : " 는 빈칸 하나 넣기): 누름틀 바로 앞뒤 글을
  // 통째로 지우고 다시 넣으면 경계에서 넣은 글이 누름틀 값 안으로 들어갔다. 서식도 덜 흔든다. 대리 쌍 글자가 있으면 통째로
  const bmp = !/[\uD800-\uDFFF]/.test(text + by);
  let pre = 0;
  while (bmp && pre < text.length && pre < by.length && text[pre] === by[pre]) pre++;
  let suf = 0;
  while (bmp && suf < text.length - pre && suf < by.length - pre && text[text.length - 1 - suf] === by[by.length - 1 - suf]) suf++;
  const mid = by.slice(pre, by.length - suf);
  // 찾은 글이 없던 누름틀 값이 바뀌면(경계에 붙은 글이 값으로 들어감) 거절한다: 트랜잭션이 되돌린다
  const fieldValues = () => j(doc.getFieldList()).map((f) => String(f.value ?? ''));
  const before = fieldValues();
  // 뒤에서부터: 앞 자리를 바꿔도 뒤 자리의 위치가 그대로다
  for (const h of [...targets].reverse()) {
    const at = h.charOffset + pre;
    const len = h.length - pre - suf;
    if (h.cellPath) {
      // 칸 안의 표: 경로 API 로
      const path = JSON.stringify(h.cellPath);
      if (len) doc.deleteTextInCellByPath(h.sec, h.para, path, at, len);
      if (mid) doc.insertTextInCellByPath(h.sec, h.para, path, at, mid);
    } else if (h.cellContext) {
      const c = h.cellContext;
      if (len) doc.deleteTextInCell(h.sec, c.parentPara, c.ctrlIdx, c.cellIdx, c.cellPara, at, len);
      if (mid) doc.insertTextInCell(h.sec, c.parentPara, c.ctrlIdx, c.cellIdx, c.cellPara, at, mid);
    } else if (len || mid) {
      doc.replaceText(h.sec, h.para, at, len, mid);
    }
  }
  const after = fieldValues();
  if (after.length !== before.length || after.some((v, i) => v !== before[i] && !before[i].includes(text))) fail(`"${text}" 가 누름틀(입력 칸) 바로 앞이나 뒤에 붙어 있어 바꾸면 그 글이 누름틀 값으로 들어갑니다. 누름틀과 떨어진 글까지 넓혀 찾거나, 누름틀 값은 fill_field 로 바꾸세요.`);
  // 바꿀 글에 찾을 글이 들었으면 다시 바꾸면 겹친다("광진" → "광진구" 를 또 하면 "광진구구")
  return { replaced: targets.length, ...(by.includes(text) ? { note: `바꾼 글에 "${text}" 가 들어 있어 같은 바꾸기를 다시 하면 겹칩니다. 다시 부르지 마세요.` } : {}) };
}

/** 요청에 붙는 문서 문맥이 문단마다 싣는 글자 수 (src/lib/hwp-agent/tools.ts CONTEXT_CHARS 와 같은 값, 시험이 맞춰 본다) */
const SEEN_CHARS = 160;
const squash = (s) => String(s ?? '').replace(/\s+/g, '');
/** 문단 끝 글 가운데 그 문단에서 한 번만 나오는 가장 짧은 것(빈칸 빼고 12자부터). "…지급한다." 처럼 되풀이되는 끝맺음은 앞부분만 보고도
 *  베낄 수 있어 끝까지 봤다는 근거가 못 된다 */
function ownTail(body) {
  let n = Math.min(12, body.length);
  while (n < body.length && body.indexOf(body.slice(-n)) < body.length - n) n += 4;
  return body.slice(-n);
}

/** 문단 글 통째로 바꾸기 (서식은 문단 첫 글자 것을 따른다). 표·그림이 든 문단은 거절.
 *  end: 지금 문단의 끝 글. 문맥에 다 실리지 않는 긴 문단은 끝까지 본 것을 이것(또는 새 글에 그대로 남은 끝 글)으로 확인한다 */
export function setParagraph(doc, { id, text, end }) {
  text = clean(text);
  const p = parsePara(id);
  checkPara(doc, p);
  if (hasObjects(doc, p.sec, p.para)) fail(`문단 ${id} 에는 표·그림·각주·누름틀·책갈피 같은 개체가 있어 통째로 바꿀 수 없습니다. replace_text 로 글만 바꾸세요.`);
  if (/\n/.test(text)) fail('문단 하나에 줄바꿈을 넣을 수 없습니다. 여러 문단은 insert_paragraphs 로 넣으세요.');
  const len = doc.getParagraphLength(p.sec, p.para);
  // 문맥은 문단 앞 160자만 싣고, 길이가 모자라는지로는 앞부분만 보고 쓴 것을 가릴 수 없다(400자 넘고 60%보다 짧을 때만 막았더니 340자 → 160자,
  // 593자 → 392자가 통과해 뒷문장이 말없이 사라졌다). 무엇을 읽었는지 세는 대신 끝 글로 확인한다: 읽은 결과가 맥락에 맞춰 잘렸거나
  // 그새 사용자가 뒤를 더 썼어도 걸린다
  const raw = paraText(doc, p.sec, p.para).replace(CTRL_CHAR, '');
  const tail = ownTail(squash(raw));
  if (len > SEEN_CHARS && !squash(end).endsWith(tail) && !squash(text).includes(tail)) {
    let from = p.para;
    for (let s = 0; s < p.sec; s++) from += doc.getParagraphCount(s);
    // 적을 글자 수는 빈칸까지 세어 알린다: 빈칸을 뺀 길이로 알렸더니 띄어쓰기가 많거나 끝에 빈칸이 긴 문단은 시킨 대로 적어도 거듭 거절됐다
    const cs = [...raw];
    let need = 0;
    for (let left = [...tail].length; left > 0; need++) if (/\S/.test(cs[cs.length - 1 - need])) left--;
    fail(`문단 ${id} 는 ${len}자인데 끝까지 봤는지 확인하지 못해 바꾸지 않았습니다(앞부분만 보고 고쳐 쓰면 뒷글이 사라집니다). read_document 를 from=${from} 으로 불러 끝까지 읽은 뒤 end 에 지금 문단의 마지막 ${Math.ceil(need / 10) * 10 + 20}자를 그대로 적어 다시 부르세요. 일부만 바꿀 땐 replace_text 를 쓰세요.`);
  }
  if (len) doc.deleteText(p.sec, p.para, 0, len);
  if (text) doc.insertText(p.sec, p.para, 0, text);
  return { id };
}

/** 각주: 본문 문단의 글 after 바로 뒤(없으면 문단 끝)에 각주 번호를 달고 각주 글을 넣는다 */
export function insertFootnote(doc, { id, after, text }) {
  text = clean(text);
  const p = parsePara(id);
  checkPara(doc, p);
  if (typeof text !== 'string' || !text.trim()) fail('각주 글(text)이 없습니다.');
  if (/\n/.test(text)) fail('각주 글에 줄바꿈을 넣지 마세요. 한 문단으로 씁니다.');
  if (text.length > 500) fail('각주 글은 500자까지 넣을 수 있습니다.');
  const body = paraText(doc, p.sec, p.para);
  // 엔진 글자 자리는 코드 포인트로 센다 (확장 한자 같은 두 단위 글자)
  const chars = (str) => [...str].length;
  let offset = chars(body);
  if (after !== undefined && after !== '') {
    const at = body.indexOf(String(after));
    if (at < 0) fail(`문단 ${id} 에서 "${after}" 를 찾지 못했습니다. read_document 로 문단 글을 확인하세요.`);
    if (body.indexOf(String(after), at + 1) >= 0) fail(`문단 ${id} 에 "${after}" 가 여러 곳 있습니다. 더 길게 적어 한 곳을 가리키세요.`);
    offset = chars(body.slice(0, at)) + chars(String(after));
  }
  const r = j(doc.insertFootnote(p.sec, p.para, offset));
  if (!r?.ok) fail('각주를 넣지 못했습니다.');
  const at = r.paraIdx ?? p.para;
  // 새 각주의 첫 문단은 엔진이 넣은 앞 칸·자동 번호 자리로 시작한다: 그 뒤(문단 끝)에 글을 넣어야 번호 뒤에 붙는다
  const lead = j(doc.getFootnoteInfo(p.sec, at, r.controlIdx))?.texts?.[0] ?? '';
  doc.insertTextInFootnote(p.sec, at, r.controlIdx, 0, chars(lead), text);
  return { id, number: r.footnoteNumber };
}

/** 문단 끝의 캐럿 자리: 글자 수에 글자 자리를 차지하는 컨트롤(구역·단 정의·각주·표 등) 수를 더한다.
 *  splitParagraph 는 캐럿 축이라 글자 수만 주면 끝보다 앞에서 갈라져, 끝 글자가 새 문단으로 넘어가 지워지고("추진한다" → "추진한")
 *  문단 끝의 각주·표가 새 문단으로 옮겨졌다. 끝을 넘는 값은 엔진이 끝으로 맞춘다(실측) */
function paraEnd(doc, sec, para) {
  let ctrls = 0;
  try { ctrls = j(doc.getControlTextPositions(sec, para))?.length ?? 0; } catch { /* 못 읽으면 글자 수만 */ }
  return doc.getParagraphLength(sec, para) + ctrls;
}

/** 문단 끝에서 갈라 빈 새 문단을 만든다. 새 문단에 무엇이 넘어왔으면 거절(트랜잭션째 되돌린다): 지우면 앞 문단의 글·개체를 잃는다 */
function splitAtEnd(doc, sec, para) {
  const next = para + 1;
  // 빈 누름틀로 끝나는 문단("신청인: [  ]")은 끝에서 가르면 엔진이 누름틀을 새 문단으로 옮긴다 → 다음 문단 앞에서 가른다
  const len = doc.getParagraphLength(sec, para);
  const fieldAtEnd = j(doc.getFieldList()).some((f) => f.location?.sectionIndex === sec && f.location.paraIndex === para && !f.location.path?.length && f.endCharIdx >= len);
  if (fieldAtEnd && next < doc.getParagraphCount(sec)) doc.splitParagraph(sec, next, 0);
  else doc.splitParagraph(sec, para, paraEnd(doc, sec, para));
  let moved = 0;
  try { moved = j(doc.getControlTextPositions(sec, next))?.length ?? 0; } catch { /* 없음 */ }
  if (doc.getParagraphLength(sec, next) || moved) fail('문단 끝을 찾지 못해 넣지 않았습니다. 그 문단 끝에 커서를 두고 Enter 로 새 문단을 만든 뒤 다시 시도하세요.');
  // "문단 앞에서 쪽 나눔" 은 새 문단에 잇지 않는다: 그런 제목 뒤에 두 문단을 넣으면 문단마다 새 쪽이 됐다(2쪽 → 4쪽)
  try { if (j(doc.getParaPropertiesAt(sec, next))?.pageBreakBefore) doc.applyParaFormat(sec, next, JSON.stringify({ pageBreakBefore: false })); } catch { /* 모양을 못 읽으면 그대로 */ }
  return next;
}

/** 문단 뒤에 새 문단들 (앞 문단 모양을 이어받는다) */
function insertParagraphsOp(doc, { after, texts }) {
  if (Array.isArray(texts)) texts = texts.map(clean);
  const p = parsePara(after);
  checkPara(doc, p);
  if (!Array.isArray(texts) || !texts.length) fail('넣을 문단 글이 없습니다.');
  if (texts.some((t) => /\n/.test(t))) fail('문단 글 하나에 줄바꿈을 넣지 마세요. 문단마다 배열 항목 하나입니다.');
  let at = p.para;
  for (const t of texts) {
    at = splitAtEnd(doc, p.sec, at);
    if (t) doc.insertText(p.sec, at, 0, t);
  }
  return { first: `${p.sec}.${p.para + 1}`, count: texts.length };
}

/** 문단 지우기 (뒤에서부터). 표·그림이 든 문단은 거절 */
function deleteParagraphsOp(doc, { ids }) {
  const ps = uniqueParas(ids);
  if (!ps.length) fail('지울 문단이 없습니다.');
  const ctl = bodyControls(doc);
  for (const p of ps) {
    checkPara(doc, p);
    if (hasObjects(doc, p.sec, p.para, ctl)) fail(`문단 ${p.sec}.${p.para} 에는 표·그림·각주·누름틀·책갈피 같은 개체가 있어 지우지 않았습니다. 편집기에서 직접 지우세요.`);
    if (p.para === 0) fail(`문단 ${p.sec}.0 은 구역의 첫 문단이라 지우지 않았습니다. 글만 비우려면 rewrite_paragraph 로 빈 글을 주세요.`);
    // 글을 고칠 땐 괜찮은 조판 설정(머리말·꼬리말·새 쪽 번호·단 정의)도 문단째 지우면 함께 사라져 뒤쪽 쪽 번호·머리말·단이 조용히 바뀐다
    if ((ctl.get(`${p.sec}.${p.para}`) ?? []).length) fail(`문단 ${p.sec}.${p.para} 에는 머리말·쪽 번호 같은 조판 설정이 있어 지우지 않았습니다. 글만 비우려면 rewrite_paragraph 로 빈 글을 주세요.`);
  }
  ps.sort((a, b) => b.sec - a.sec || b.para - a.para);
  for (const p of ps) {
    if (doc.getParagraphCount(p.sec) <= 1) { const len = doc.getParagraphLength(p.sec, p.para); if (len) doc.deleteText(p.sec, p.para, 0, len); continue; }
    doc.deleteParagraph(p.sec, p.para);
  }
  return { deleted: ps.length };
}

/** 칸 채우기: 글을 바꾼다(줄바꿈은 칸 안 문단으로) */
function fillCellsOp(doc, { table, cells: wanted }) {
  const t = parseTable(table);
  const d = dims(doc, t, table);
  const all = cells(doc, t);
  const at = (row, col) => all.find((c) => row >= c.row && row < c.row + c.rowSpan && col >= c.col && col < c.col + c.colSpan);
  const plan = (wanted ?? []).map((raw) => {
    // 행·열은 숫자로 (문자열 "1" 이 오면 "(1, 0) 칸은 (1, 0) 에서 시작하는 합친 칸에 덮여" 같은 앞뒤 안 맞는 거절이 났다),
    // 글이 빠진 항목은 거절 (칸 글을 말없이 지웠다)
    const w = { ...raw, row: Number(raw?.row), col: Number(raw?.col) };
    if (!Number.isInteger(w.row) || !Number.isInteger(w.col)) fail(`표 ${table} 의 칸 자리(row·col)는 0부터 세는 숫자로 주세요.`);
    if (typeof raw.text !== 'string') fail(`표 ${table} 의 (${w.row}, ${w.col}) 칸에 넣을 글(text)이 없습니다. 비우려면 text 를 "" 로 주세요.`);
    const c = at(w.row, w.col);
    if (!c) fail(`표 ${table} 에 (${w.row}, ${w.col}) 칸이 없습니다. 표는 ${d.rowCount}행 ${d.colCount}열입니다.`);
    // 합친 칸에 덮인 자리(read_table 의 null)를 받으면 그 합친 칸 글을 말없이 덮었다(줄 넣기 뒤 새 줄 채우기에서 "인건비" 가 지워짐)
    if (c.row !== w.row || c.col !== w.col) fail(`표 ${table} 의 (${w.row}, ${w.col}) 칸은 (${c.row}, ${c.col}) 에서 시작하는 합친 칸에 덮여 있어 채우지 않았습니다. 그 칸을 고치려면 (${c.row}, ${c.col}) 로 주세요.`);
    if (cellHasObjects(doc, t, c.cellIdx)) {
      // 누름틀도 개체로 잡힌다: 표·그림이라 하면 다른 길(누름틀 채우기)이 있는데도 직접 고치라고 했다
      const names = cellFieldNames(doc, t, c.cellIdx);
      if (names.length && names.length === cellObjects(doc, t, cellApi(doc, t), c.cellIdx).length) {
        fail(`표 ${table} 의 (${w.row}, ${w.col}) 칸에는 누름틀 ${names.map((n) => `"${n}"`).join('·')} 이(가) 있어 칸 글을 통째로 바꾸지 않았습니다. fill_field 로 그 이름에 값을 넣으세요.`);
      }
      fail(`표 ${table} 의 (${w.row}, ${w.col}) 칸에는 표·그림·수식 같은 개체가 들어 있어 채우지 않았습니다. 편집기에서 직접 고치세요.`);
    }
    return { cellIdx: c.cellIdx, text: clean(String(w.text ?? '')) };
  });
  for (const { cellIdx, text } of plan) setCell(doc, t, cellIdx, text);
  return { filled: plan.length };
}

function setCell(doc, t, cellIdx, text) {
  const api = cellApi(doc, t);
  const lines = text.split('\n');
  // 있는 칸 문단은 글만 바꾸고(줄마다 글자 모양 그대로), 남는 문단은 비워 합치고, 모자라는 줄만 나눠 넣는다.
  // 칸 문단을 하나로 합쳤다 다시 나누면 둘째 줄부터 첫 줄 글자 모양(굵게 14pt)이 됐다
  for (let n = api.paras(cellIdx); n > lines.length; n--) {
    const len = api.len(cellIdx, n - 1);
    if (len) api.del(cellIdx, n - 1, 0, len);
    api.merge(cellIdx, n - 1);
  }
  const have = api.paras(cellIdx);
  for (let i = 0; i < Math.min(have, lines.length); i++) {
    const len = api.len(cellIdx, i);
    if (len) api.del(cellIdx, i, 0, len);
    if (lines[i]) api.ins(cellIdx, i, 0, lines[i]);
  }
  for (let i = have; i < lines.length; i++) {
    api.split(cellIdx, i - 1, api.len(cellIdx, i - 1));
    if (lines[i]) api.ins(cellIdx, i, 0, lines[i]);
  }
}

/** 줄(행) 넣기·지우기 */
const noNestedRows = (t, table) => { if (t.inner.length) fail(`표 ${table} 은 칸 안의 표라 줄을 넣거나 지울 수 없습니다. 편집기에서 직접 고치세요.`); };

function addRowsOp(doc, { table, after_row, count = 1 }) {
  const t = parseTable(table);
  const d = dims(doc, t, table);
  noNestedRows(t, table);
  if (!Number.isInteger(count) || count < 1 || count > 50) fail('count 는 1~50 사이로 주세요.');
  if (after_row < -1 || after_row >= d.rowCount) fail(`after_row 는 -1(맨 위)~${d.rowCount - 1} 사이로 주세요.`);
  for (let i = 0; i < count; i++) {
    if (after_row < 0) doc.insertTableRow(t.sec, t.para, t.ctrl, 0, false);
    else doc.insertTableRow(t.sec, t.para, t.ctrl, after_row, true);
  }
  return { rows: d.rowCount + count };
}

function removeRowsOp(doc, { table, rows }) {
  const t = parseTable(table);
  const d = dims(doc, t, table);
  noNestedRows(t, table);
  if (!Array.isArray(rows) || !rows.every(isIndex)) fail('rows 는 지울 줄 번호(0부터 정수) 배열입니다. 예: [2, 3]');
  const list = [...new Set(rows)].sort((a, b) => b - a);
  if (!list.length) fail('지울 줄이 없습니다.');
  if (list.some((r) => r < 0 || r >= d.rowCount)) fail(`줄 번호는 0~${d.rowCount - 1} 사이로 주세요.`);
  if (list.length >= d.rowCount) fail('표의 줄을 모두 지울 수는 없습니다.');
  for (const r of list) doc.deleteTableRow(t.sec, t.para, t.ctrl, r);
  return { rows: d.rowCount - list.length };
}

/** 문단 뒤에 표 (첫 줄은 머리줄로 진하게) */
function insertTableOp(doc, { after, rows }) {
  const p = parsePara(after);
  checkPara(doc, p);
  if (!Array.isArray(rows) || !rows.length || !rows.every(Array.isArray)) fail('rows 는 줄마다 칸 글 배열입니다. 예: [["항목","금액"],["인건비","100"]]');
  // 객체를 글로 바꾸면 "[object Object]" 가 칸에 들어간다 (인자 검사는 배열 안쪽 칸까지 보지 않는다)
  if (rows.some((r) => r.some((v) => v !== null && typeof v === 'object'))) fail('표 칸 값은 글이나 숫자로 주세요. 예: [["항목","금액"],["인건비","100"]]');
  // 줄 수부터 본다: 30만 줄을 Math.max(...) 에 펼치면 상한 확인 전에 호출 스택이 넘쳐 까닭 없는 오류로 끝났다
  if (rows.length > 200) fail('표는 1~20열, 200줄까지 넣을 수 있습니다.');
  const cols = Math.max(...rows.map((r) => r.length));
  if (cols < 1 || cols > 20) fail('표는 1~20열, 200줄까지 넣을 수 있습니다.');
  const at = splitAtEnd(doc, p.sec, p.para);
  const r = j(doc.createTableEx(JSON.stringify({ sectionIdx: p.sec, paraIdx: at, charOffset: 0, rowCount: rows.length, colCount: cols, treatAsChar: false })));
  if (!r?.ok) fail('표를 넣지 못했습니다.');
  const t = { sec: p.sec, para: r.paraIdx ?? at, ctrl: r.controlIdx ?? 0 };
  const all = cells(doc, t);
  rows.forEach((row, ri) => row.forEach((text, ci) => {
    const c = all.find((x) => x.row === ri && x.col === ci);
    if (!c || text === null || text === undefined || text === '') return;
    const s = clean(String(text));
    setCell(doc, t, c.cellIdx, s);
    if (ri === 0) s.split('\n').forEach((line, li) => { if (line) doc.applyCharFormatInCell(t.sec, t.para, t.ctrl, c.cellIdx, li, 0, [...line].length, JSON.stringify({ bold: true })); });
  }));
  return { table: `${t.sec}.${t.para}.${t.ctrl}`, rows: rows.length, cols };
}

// ── 서식 ──

const ALIGN = new Set(['left', 'right', 'center', 'justify', 'distribute']);
const CHAR_KEYS = ['bold', 'italic', 'underline', 'strikethrough', 'color', 'size_pt', 'font'];
const PARA_KEYS = ['align', 'line_spacing', 'indent_pt', 'left_pt', 'right_pt', 'before_pt', 'after_pt'];
const has = (f, keys) => keys.some((k) => f[k] !== undefined);
/** 글꼴 이름 → 언어 7갈래(한글·영문·한자·일어·외국어·기호·사용자) 글꼴 번호 (없으면 문서에 더한다: 고치기 안에서만 부른다) */
const fontIds = (doc, name) => Array.from({ length: 7 }, (_, lang) => doc.findOrCreateFontIdForLang(lang, name));

/** 모델이 준 글자 서식 → 엔진 속성 (준 것만, 틀리면 이유를 들어 거절) */
export function charProps(doc, f) {
  const out = {};
  for (const k of ['bold', 'italic', 'underline', 'strikethrough']) if (typeof f[k] === 'boolean') out[k] = f[k];
  if (f.color !== undefined) {
    if (!/^#[0-9a-fA-F]{6}$/.test(f.color)) fail('color 는 #RRGGBB 꼴로 주세요. 예: #FF0000');
    out.textColor = f.color.toUpperCase();
  }
  if (f.size_pt !== undefined) {
    if (!(f.size_pt >= 1 && f.size_pt <= 200)) fail('size_pt 는 1~200 사이로 주세요.');
    out.fontSize = Math.round(f.size_pt * 100);
  }
  if (f.font !== undefined) {
    const font = clean(String(f.font)).trim();
    if (!font) fail('font 이름이 비었습니다.');
    out.fontIds = fontIds(doc, nameOk('글꼴 이름', font));
  }
  if (!Object.keys(out).length) fail('바꿀 글자 서식이 없습니다 (bold·italic·underline·strikethrough·color·size_pt·font).');
  return out;
}

/** 문단 서식 → 엔진 속성. 엔진 단위: 여백·들여쓰기는 1pt = 200, 문단 간격은 1pt = 100 */
export function paraProps(f) {
  const out = {};
  if (f.align !== undefined) {
    if (!ALIGN.has(f.align)) fail('align 은 left·right·center·justify·distribute 가운데 하나입니다.');
    out.alignment = f.align;
  }
  if (f.line_spacing !== undefined) {
    if (!(f.line_spacing >= 50 && f.line_spacing <= 500)) fail('line_spacing 은 퍼센트(50~500)로 주세요.');
    out.lineSpacing = f.line_spacing;
    out.lineSpacingType = 'Percent';
  }
  const num = (k, lo, hi) => {
    const v = Number(f[k]);
    if (!(v >= lo && v <= hi)) fail(`${k} 는 ${lo}~${hi} 사이(pt)로 주세요.`);
    return v;
  };
  if (f.indent_pt !== undefined) out.indent = Math.round(num('indent_pt', -200, 200) * 200);
  if (f.left_pt !== undefined) out.marginLeft = Math.round(num('left_pt', 0, 300) * 200);
  if (f.right_pt !== undefined) out.marginRight = Math.round(num('right_pt', 0, 300) * 200);
  if (f.before_pt !== undefined) out.spacingBefore = Math.round(num('before_pt', 0, 200) * 100);
  if (f.after_pt !== undefined) out.spacingAfter = Math.round(num('after_pt', 0, 200) * 100);
  if (!Object.keys(out).length) fail('바꿀 문단 서식이 없습니다 (align·line_spacing·indent_pt·left_pt·right_pt·before_pt·after_pt).');
  return out;
}

/** 글자 서식: 문단 전체 또는 그 문단 안의 글(find) */
export function formatText(doc, { id, find: text, ...f }) {
  const p = parsePara(id);
  checkPara(doc, p);
  const full = paraText(doc, p.sec, p.para);
  let start = 0;
  let end = doc.getParagraphLength(p.sec, p.para);
  if (text) {
    const i = full.indexOf(text);
    if (i < 0) fail(`문단 ${id} 에 "${text}" 가 없습니다.`);
    if (full.indexOf(text, i + 1) >= 0) fail(`문단 ${id} 에 "${text}" 가 여러 곳 있습니다. 더 길게 적어 한 곳을 가리키거나 find 없이 문단 전체에 주세요.`);
    // 엔진 글자 자리는 코드 포인트로 센다 (insertFootnote 와 같다) — UTF-16 자리를 넘기면 확장 한자·그림 문자 뒤 낱말에서 서식이 밀렸다
    start = [...full.slice(0, i)].length;
    end = start + [...text].length;
  }
  if (end <= start) fail(`문단 ${id} 에 글이 없습니다.`);
  doc.applyCharFormat(p.sec, p.para, start, end, JSON.stringify(charProps(doc, f)));
  return { id };
}

function formatParagraphsOp(doc, { ids, ...f }) {
  const ps = uniqueParas(ids);
  if (!ps.length) fail('서식을 바꿀 문단이 없습니다.');
  ps.forEach((p) => checkPara(doc, p));
  const props = JSON.stringify(paraProps(f));
  for (const p of ps) doc.applyParaFormat(p.sec, p.para, props);
  return { count: ps.length };
}

// ── 스타일 ──

function applyStyleOp(doc, { ids, style }) {
  const s = styleByName(doc, style);
  if (s.kind !== 'para') fail(`"${style}" 는 글자 스타일입니다. 문단에는 문단 스타일만 걸 수 있습니다.`);
  const ps = uniqueParas(ids);
  if (!ps.length) fail('스타일을 걸 문단이 없습니다.');
  ps.forEach((p) => checkPara(doc, p));
  for (const p of ps) doc.applyStyle(p.sec, p.para, s.id);
  return { count: ps.length, style: s.name };
}

/** 스타일의 지금 모양을 엔진 속성으로 (새 스타일이 이어받게: 글꼴은 언어별 번호, 길이는 엔진 단위로) */
function shapeOf(doc, styleId) {
  const d = j(doc.getStyleDetail(styleId));
  const c = d.charProps ?? {};
  const p = d.paraProps ?? {};
  const char = {};
  for (const k of ['fontSize', 'bold', 'italic', 'underline', 'strikethrough', 'textColor', 'ratios', 'spacings', 'relativeSizes', 'charOffsets']) if (c[k] !== undefined) char[k] = c[k];
  if (Array.isArray(c.fontFamilies)) char.fontIds = c.fontFamilies.map((name, lang) => doc.findOrCreateFontIdForLang(lang, name));
  const para = {};
  for (const k of ['alignment', 'lineSpacing', 'lineSpacingType']) if (p[k] !== undefined) para[k] = p[k];
  // 읽는 값은 px(96dpi): 여백·들여쓰기 px × 150, 간격 px × 75 가 엔진 값
  for (const k of ['marginLeft', 'marginRight', 'indent']) if (typeof p[k] === 'number') para[k] = Math.round(p[k] * 150);
  for (const k of ['spacingBefore', 'spacingAfter']) if (typeof p[k] === 'number') para[k] = Math.round(p[k] * 75);
  return { char, para };
}

/** 새 스타일: based_on 스타일 모양을 이어받고 준 속성만 바꾼다 */
export function createStyle(doc, { name, kind = 'para', based_on, ...f }) {
  name = clean(name);
  if (!name || !String(name).trim()) fail('새 스타일 이름이 비었습니다.');
  nameOk('스타일 이름', String(name));
  if (kind !== 'para' && kind !== 'char') fail('kind 는 para(문단) 또는 char(글자) 입니다.');
  if (styles(doc).some((s) => s.name === name || s.englishName === name)) fail(`"${name}" 스타일이 이미 있습니다. 고치려면 edit_style 을 쓰세요.`);
  if (kind === 'char' && has(f, PARA_KEYS)) fail('글자 스타일에는 문단 서식(정렬·간격·여백)을 줄 수 없습니다.');
  // 확인을 모두 마친 뒤에 문서를 바꾼다
  const base = based_on ? styleByName(doc, based_on) : styles(doc)[0];
  const cMods = has(f, CHAR_KEYS) ? charProps(doc, f) : {};
  const pMods = kind === 'para' && has(f, PARA_KEYS) ? paraProps(f) : {};
  const inherit = shapeOf(doc, base.id);
  const id = doc.createStyle(JSON.stringify({ name, englishName: '', type: kind === 'char' ? 1 : 0, nextStyleId: 0 }));
  if (typeof id !== 'number' || id < 0) fail('스타일을 만들지 못했습니다.');
  // 문단 스타일의 다음 스타일은 자기 자신 (엔터를 쳐도 같은 스타일)
  if (kind === 'para') doc.updateStyle(id, JSON.stringify({ name, englishName: '', nextStyleId: id }));
  doc.updateStyleShapes(id, JSON.stringify({ ...inherit.char, ...cMods }), JSON.stringify(kind === 'para' ? { ...inherit.para, ...pMods } : {}));
  return { name, kind };
}

export function editStyle(doc, { name, new_name, ...f }) {
  new_name = clean(new_name);
  if (new_name) nameOk('스타일 이름', String(new_name));
  const s = styleByName(doc, name);
  if (new_name && styles(doc).some((x) => x.id !== s.id && (x.name === new_name || x.englishName === new_name))) fail(`"${new_name}" 스타일이 이미 있습니다.`);
  if (s.kind === 'char' && has(f, PARA_KEYS)) fail('글자 스타일에는 문단 서식(정렬·간격·여백)을 줄 수 없습니다.');
  const c = has(f, CHAR_KEYS) ? charProps(doc, f) : {};
  const p = s.kind === 'para' && has(f, PARA_KEYS) ? paraProps(f) : {};
  if (!new_name && !Object.keys(c).length && !Object.keys(p).length) fail('바꿀 것이 없습니다 (new_name 또는 서식).');
  if (new_name) {
    const cur = j(doc.getStyleList()).find((x) => x.id === s.id);
    doc.updateStyle(s.id, JSON.stringify({ name: new_name, englishName: cur.englishName ?? '', nextStyleId: cur.nextStyleId ?? s.id }));
  }
  if (Object.keys(c).length || Object.keys(p).length) doc.updateStyleShapes(s.id, JSON.stringify(c), JSON.stringify(p));
  return { name: new_name || s.name };
}

// ── 누름틀 ──

export function fillField(doc, { name, value }) {
  const same = j(doc.getFieldList()).filter((f) => f.name === name && !INTERNAL_FIELD.test(f.name));
  if (!same.length) fail(`"${name}" 칸이 없습니다. list_fields 로 이름을 확인하세요.`);
  // 같은 이름 누름틀이 여럿이면(성명 칸이 두 군데) 모두 채운다: 이름으로 채우면 첫째만 채우고 성공이라 알렸다
  for (const f of same) {
    const r = j(doc.setFieldValue(f.fieldId, clean(String(value ?? ''))));
    if (r && r.ok === false) fail(`"${name}" 칸을 채우지 못했습니다.`);
  }
  return { name, ...(same.length > 1 ? { filled: same.length } : {}) };
}

// 여러 번 고치는 연산은 엔진 묶음 모드로 (inBatch)
export const replace = (doc, args) => inBatch(doc, () => replaceOp(doc, args));
export const fillCells = (doc, args) => inBatch(doc, () => fillCellsOp(doc, args));
export const addRows = (doc, args) => inBatch(doc, () => addRowsOp(doc, args));
export const removeRows = (doc, args) => inBatch(doc, () => removeRowsOp(doc, args));
export const insertTable = (doc, args) => inBatch(doc, () => insertTableOp(doc, args));
export const insertParagraphs = (doc, args) => inBatch(doc, () => insertParagraphsOp(doc, args));
export const deleteParagraphs = (doc, args) => inBatch(doc, () => deleteParagraphsOp(doc, args));
export const formatParagraphs = (doc, args) => inBatch(doc, () => formatParagraphsOp(doc, args));
export const applyStyle = (doc, args) => inBatch(doc, () => applyStyleOp(doc, args));
