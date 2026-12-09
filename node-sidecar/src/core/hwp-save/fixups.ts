/** rhwp 0.8.7 HWP 저장 보정 — 코퍼스 실측(scripts/hwp-save-audit.mjs, 한컴 HWP 1,641개)으로 확인한 손실만 메운다.
 *
 * 1. 구역 끝 묶음: 구역을 다시 쓰면 마지막 최상위 문단 뒤의 수준 1 묶음(메모 목록 MEMO_LIST, 바탕쪽 등 LIST_HEADER 로
 *    시작)을 버린다(여럿이면 일부만 남기도 함). 저장본 묶음이 없거나 묶음 머리가 원본보다 적으면 원본 묶음으로 채운다. (rhwp devel 에서는 고쳐짐)
 * 2. 필드 글자 종류: 한컴은 메모 필드를 컨트롤 레코드는 '%unk', 문단 글 안 시작 글자는 '%%me' 로 쓰는데, rhwp 는 글자 쪽을
 *    '%unk' 로 맞춰 쓴다. 컨트롤 레코드 내용(필드 번호 포함)이 같은 짝을 원본에서 찾아 글자 ID 를 되돌린다.
 * 3. 새 탭 폭: rhwp 는 새로 넣은 탭의 폭을 0 으로 쓰고 뒤 탭들의 폭을 한 칸씩 민다(한컴이 쓴 탭은 늘 전진폭이 있다).
 *    폭 0 탭이 든 본문 문단은 엔진 조판에서 탭 앞뒤 커서 자리 차이를 재서 모든 탭 폭을 다시 쓴다(같은 줄일 때만).
 *    표 칸·머리말 안의 탭은 아직 보지 않는다.
 */

import { TAG, ctrlId, inlineControls, readRecords, type Hwp5, type Rec } from './hwp5.js';

/** 구역 끝 묶음의 시작 (없으면 -1): 마지막 최상위 문단 뒤 첫 수준 1 LIST_HEADER·MEMO_LIST */
export function tailStart(recs: Rec[]): number {
  let lastTop = -1;
  recs.forEach((r, i) => { if (r.tag === TAG.PARA_HEADER && r.level === 0) lastTop = i; });
  for (let i = lastTop + 1; i < recs.length; i++) {
    if (recs[i].level === 1 && (recs[i].tag === TAG.LIST_HEADER || recs[i].tag === TAG.MEMO_LIST)) return i;
  }
  return -1;
}

/** 메모 필드 시작 글자 ID: 한컴은 '%%me', rhwp 0.8.7 은 '%unk' 로 쓴다 */
const MEMO_FIELD = new Set(['%%me', '%unk']);

/** 구역 본문(끝 묶음 앞)의 메모 필드 수 */
function memoFields(recs: Rec[], end: number): number {
  let n = 0;
  for (let i = 0; i < end; i++) {
    if (recs[i].tag !== TAG.PARA_TEXT) continue;
    for (const c of inlineControls(recs[i].data)) if (c.code === 3 && MEMO_FIELD.has(ctrlId(recs[i].data, c.at + 2))) n++;
  }
  return n;
}

/** 끝 묶음에서 메모 묶음(MEMO_LIST 와 그 바로 뒤 LIST_HEADER·문단)을 뺀 레코드 */
function withoutMemos(tail: Rec[]): Rec[] {
  const out: Rec[] = [];
  let memo = false;
  let memoHead = false; // 메모 묶음의 LIST_HEADER 를 이미 지났나
  for (const r of tail) {
    if (r.level === 1 && r.tag === TAG.MEMO_LIST) { memo = true; memoHead = false; continue; }
    if (r.level === 1 && r.tag === TAG.LIST_HEADER) {
      if (memo && !memoHead) { memoHead = true; continue; }
      memo = false;
    }
    if (!memo) out.push(r);
  }
  return out;
}

/** 끝 묶음 have 가 want 의 묶음 머리(MEMO_LIST·수준 1 LIST_HEADER)를 모두 가졌나 */
function covers(have: Rec[], want: Rec[]): boolean {
  const heads = (rs: Rec[], tag: number) => rs.filter((r) => r.level === 1 && r.tag === tag).length;
  return heads(have, TAG.MEMO_LIST) >= heads(want, TAG.MEMO_LIST) && heads(have, TAG.LIST_HEADER) >= heads(want, TAG.LIST_HEADER);
}

/** 원본에만 있는 구역 끝 묶음을 저장본에 되붙인다. lost: 구역 수가 달라 되붙이지 못한 묶음이 있다.
 *  메모 묶음은 본문에 메모 필드가 원본과 같은 수로 남았을 때만 붙인다: 편집기에서 지운 메모를 되살리지 않는다 */
export function restoreSectionTails(orig: Hwp5, out: Hwp5, changed: Map<string, Buffer>): { restored: number; lost: boolean } {
  let restored = 0;
  let lost = false;
  for (const [name, origBuf] of orig.sections) {
    const origRecs = readRecords(origBuf);
    const t = tailStart(origRecs);
    if (t < 0) continue;
    const outBuf = changed.get(name) ?? out.sections.get(name);
    if (!outBuf) { lost = true; continue; }
    const outRecs = readRecords(outBuf);
    const ot = tailStart(outRecs);
    const memosKept = memoFields(outRecs, ot >= 0 ? ot : outRecs.length) === memoFields(origRecs, t);
    const want = memosKept ? origRecs.slice(t) : withoutMemos(origRecs.slice(t));
    if (!want.length) continue;
    // 묶음이 여럿이면(바탕쪽 몇 개 + 메모) 일부만 빠지기도 한다: 묶음 머리 수가 원본보다 적을 때만 원본 묶음으로 바꾼다.
    // 레코드 수로 재면 편집기에서 메모 글을 줄인 것(문단 수가 준다)도 빠진 것으로 보여, 고친 메모가 원래 글로 되살아났다
    if (ot >= 0 && covers(outRecs.slice(ot), want)) continue; // 엔진이 지켰다
    const keep = ot >= 0 ? outRecs.slice(0, ot).map((r) => r.raw) : [outBuf];
    changed.set(name, Buffer.concat([...keep, ...want.map((r) => r.raw)]));
    restored++;
  }
  return { restored, lost };
}

/** CTRL_HEADER 가 있는 확장 컨트롤 글자 코드 (공개 문서: 1·2·3·11·12·14~18·21~23) */
const EXTENDED = new Set([1, 2, 3, 11, 12, 14, 15, 16, 17, 18, 21, 22, 23]);

interface ParaCtrl { text: Rec | null; headers: Rec[] }

/** 문단마다 PARA_TEXT 와 바로 아래 CTRL_HEADER 들 */
function paragraphs(recs: Rec[]): ParaCtrl[] {
  const out: ParaCtrl[] = [];
  for (let i = 0; i < recs.length; i++) {
    if (recs[i].tag !== TAG.PARA_HEADER) continue;
    const lv = recs[i].level;
    const p: ParaCtrl = { text: null, headers: [] };
    for (let k = i + 1; k < recs.length && recs[k].level > lv; k++) {
      if (recs[k].level !== lv + 1) continue;
      if (recs[k].tag === TAG.PARA_TEXT) p.text = recs[k];
      if (recs[k].tag === TAG.CTRL_HEADER) p.headers.push(recs[k]);
    }
    out.push(p);
  }
  return out;
}

/** 문단 글의 확장 컨트롤 글자와 그 컨트롤 레코드 짝 (차례로) */
function pairsOf(p: ParaCtrl): Array<{ at: number; header: Rec }> {
  if (!p.text) return [];
  const chars = inlineControls(p.text.data).filter((c) => EXTENDED.has(c.code));
  return chars.slice(0, p.headers.length).map((c, k) => ({ at: c.at, header: p.headers[k] }));
}

export function restoreFieldKinds(orig: Hwp5, out: Hwp5, changed: Map<string, Buffer>): number {
  // 원본에서 글자 ID 가 컨트롤 레코드 ID 와 다른 짝: 레코드 내용 → 글자 ID 4바이트
  const want = new Map<string, Buffer>();
  for (const buf of orig.sections.values()) {
    for (const p of paragraphs(readRecords(buf))) {
      for (const { at, header } of pairsOf(p)) {
        const inline = p.text!.data.subarray(at + 2, at + 6);
        if (ctrlId(inline) !== ctrlId(header.data)) want.set(header.data.toString('hex'), Buffer.from(inline));
      }
    }
  }
  if (!want.size) return 0;
  let fixed = 0;
  for (const [name, sec] of out.sections) {
    const buf = Buffer.from(changed.get(name) ?? sec); // 고칠 사본
    let dirty = false;
    for (const p of paragraphs(readRecords(buf))) {
      for (const { at, header } of pairsOf(p)) {
        const id = want.get(header.data.toString('hex'));
        const pos = p.text!.data.byteOffset - buf.byteOffset + at + 2;
        if (!id || buf.subarray(pos, pos + 4).equals(id)) continue;
        id.copy(buf, pos);
        dirty = true;
        fixed++;
      }
    }
    if (dirty) changed.set(name, buf);
  }
  return fixed;
}

/** 엔진의 커서 자리 (px, 96dpi) */
export interface Caret { pageIndex: number; x: number; y: number }
/** 본문 문단 글자 자리의 커서 — 엔진(rhwp)에 물어 채운다 */
export type CaretAt = (sec: number, para: number, charOffset: number) => Caret | null;
export type ParaText = (sec: number, para: number) => string;
/** 글 자리 → 커서 자리. 엔진 글(getTextRange)은 각주·수식·표를 빼고, 커서는 그것들을 한 칸씩 센다 */
export type LogicalAt = (sec: number, para: number, textOffset: number) => number;

/** HWPUNIT = 1/7200 인치, 96dpi px 하나 = 75 */
const PX_TO_HWPUNIT = 75;

/** 폭 0 탭이 든 본문 문단이 있나 (없으면 엔진을 열지 않는다: 큰 문서는 다시 여는 데 1분 가까이 걸린다) */
export function hasZeroWidthTabs(out: Hwp5, changed: Map<string, Buffer>): boolean {
  for (const [name, sec] of out.sections) {
    for (const r of readRecords(changed.get(name) ?? sec)) {
      if (r.tag === TAG.PARA_TEXT && r.level === 1 && inlineControls(r.data).some((c) => c.code === 9 && r.data.readUInt32LE(c.at + 2) === 0)) return true;
    }
  }
  return false;
}

/** 폭 0 탭이 든 문단은 탭 폭을 모두 다시 잰다: rhwp 0.8.7 은 탭을 넣으면 뒤 탭들의 폭이 한 칸씩 밀린다(rhwp PR #8224).
 *  새 탭의 종류 바이트가 비어 있으면 한컴이 쓰는 왼쪽 탭(종류 1)으로 둔다 */
export function fillTabWidths(out: Hwp5, changed: Map<string, Buffer>, caret: CaretAt, textOf: ParaText, logical: LogicalAt = (_s, _p, o) => o): number {
  let filled = 0;
  [...out.sections.keys()].forEach((name, sec) => {
    const buf = Buffer.from(changed.get(name) ?? out.sections.get(name)!);
    let dirty = false;
    const recs = readRecords(buf);
    let para = -1;
    for (let i = 0; i < recs.length; i++) {
      if (recs[i].tag === TAG.PARA_HEADER && recs[i].level === 0) para++;
      if (recs[i].tag !== TAG.PARA_TEXT || recs[i].level !== 1 || para < 0) continue;
      const data = recs[i].data;
      const tabs = inlineControls(data).filter((c) => c.code === 9);
      if (!tabs.some((t) => data.readUInt32LE(t.at + 2) === 0)) continue;
      // 엔진 글에서 탭 글자 자리 (엔진은 코드 포인트로 센다)
      const chars = [...textOf(sec, para)];
      const offsets: number[] = [];
      chars.forEach((ch, k) => { if (ch === '\t') offsets.push(k); });
      if (offsets.length !== tabs.length) continue; // 짝이 안 맞으면 건드리지 않는다
      const base = data.byteOffset - buf.byteOffset;
      tabs.forEach((t, k) => {
        // 글 자리 그대로 물으면 같은 문단 각주·수식 뒤의 탭에서 앞 글자 폭을 탭 폭으로 적었다
        const at = logical(sec, para, offsets[k]);
        const a = caret(sec, para, at);
        const b = caret(sec, para, at + 1);
        if (!a || !b || a.pageIndex !== b.pageIndex || Math.abs(a.y - b.y) > 1 || b.x <= a.x) return;
        const pos = base + t.at + 2;
        const width = Math.round((b.x - a.x) * PX_TO_HWPUNIT);
        if (buf.readUInt16LE(pos + 4) === 0) buf.writeUInt16LE(0x0100, pos + 4);
        if (buf.readUInt32LE(pos) === width) return;
        buf.writeUInt32LE(width, pos);
        dirty = true;
        filled++;
      });
    }
    if (dirty) changed.set(name, buf);
  });
  return filled;
}
