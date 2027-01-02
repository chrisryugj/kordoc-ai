/** 결재 전 점검의 엔진 검사 (AI 없이) — 날짜·요일, 표 합계, "끝."·붙임 표시, 채우지 않은 자리
 *
 * kordoc 표기 검사가 보지 않는 것만 더한다:
 * - 요일: kordoc WEEKDAY_MISMATCH 는 "2026. 11. 5.(목)" 꼴만 본다 → "2026년 11월 5일(목)"·연도 없는 "11. 5.(목)"(문서 안 연도가 하나일 때)
 * - 표 합계: 합계·소계·계·총계 행(또는 열)과 위 칸들의 합
 * - "끝." 표시: 한글·PDF 를 파싱한 글은 kordoc 이 원고 전용 규칙으로 빼서(연속 공백이 접힘) 여기서 있고 없음만 본다
 */

import type { IRBlock, IRTable } from 'kordoc';
import type { LintFinding } from '../../types/rpc-contract.js';
import { contextOf, plainText } from './lint.js';

const WEEK = '일월화수목금토';

function weekdayOf(y: number, m: number, d: number): string | undefined {
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return undefined;
  return WEEK[dt.getUTCDay()];
}

/** 문서에 나온 네 자리 연도(날짜 꼴) — 하나뿐이면 연도 없는 날짜의 연도로 쓴다 */
function soleYear(text: string): number | undefined {
  const years = new Set<number>();
  for (const m of text.matchAll(/(?<!\d)((?:19|20)\d{2})(?:\.\s*\d{1,2}\.\s*\d{1,2}|년\s*\d{1,2}월)/g)) years.add(Number(m[1]));
  return years.size === 1 ? [...years][0] : undefined;
}

/** 문서에 처음 나온 연도 붙은 날짜의 달 (연도 없는 날짜가 해를 넘긴 것인지 볼 때의 기준) */
function firstMonth(text: string): number | undefined {
  const m = /(?<!\d)(?:19|20)\d{2}(?:\.\s*|년\s*)(\d{1,2})(?:\.|월)/.exec(text);
  return m ? Number(m[1]) : undefined;
}

/** 날짜와 요일 — 년·월·일 꼴과 연도 없는 꼴 (점 날짜에 연도가 붙은 꼴은 kordoc 이 본다) */
/** 점검하는 날 앞뒤 반년 안의 해에서 그 요일이 맞는가 (연도 없는 날짜의 연도를 문서 첫 날짜로만 짐작하면, 3월 관련 문서 날짜 뒤의
 *  "1. 12.(화)" 를 그해 1월로 보고 틀렸다고 했다: 12월에 쓰는 공문이면 다음 해 1월이다) */
function nearToday(mo: number, d: number, wd: string, now: Date): boolean {
  for (const y of [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1]) {
    const t = Date.UTC(y, mo - 1, d);
    if (Math.abs(t - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) <= 183 * 86_400_000 && weekdayOf(y, mo, d) === wd) return true;
  }
  return false;
}

export function weekdayFindings(text: string, now = new Date()): LintFinding[] {
  const out: LintFinding[] = [];
  const lines = text.split('\n');
  const year = soleYear(text);
  const refMonth = firstMonth(text);
  const full = /(?<!\d)((?:19|20)\d{2})년\s*(\d{1,2})월\s*(\d{1,2})일\s*\(\s*([일월화수목금토])(?:요일)?\s*\)/g;
  // 연도 없는 날짜: "11. 5.(목)"·"11월 5일(목)". 앞에 연도가 붙은 점 날짜("2026. 11. 5.")·년월일은 빼고
  const short = /(?<![\d.'’]\s?)(?<![\d.'’])(?<!년\s?)(\d{1,2})(?:\.\s*|월\s*)(\d{1,2})(?:\.|일)?\s*\(\s*([일월화수목금토])(?:요일)?\s*\)/g;
  lines.forEach((line, i) => {
    for (const m of line.matchAll(full)) {
      const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const real = weekdayOf(y, mo, d);
      if (!real || real === m[4]) continue;
      out.push({
        rule: 'WEEKDAY_MISMATCH', severity: 'error', category: '날짜와 요일',
        message: `${mo}월 ${d}일은 ${real}요일입니다. 공문서 날짜는 숫자와 온점으로 적습니다.`,
        line: i + 1, excerpt: m[0], context: contextOf(line, m.index!, m.index! + m[0].length),
        // 날짜와 요일 가운데 어느 쪽이 틀렸는지 모른다: 한 번에 고치기에 넣지 않고 예시로만
        suggestion: `${y}. ${mo}. ${d}.(${real}) (날짜가 맞으면 요일을, 요일이 맞으면 날짜를 고치세요)`,
      });
    }
    if (!year) return;
    for (const m of line.matchAll(short)) {
      const before = line.slice(0, m.index);
      if (/(?:(?:19|20)\d{2}|['’]\d{2})\.\s*$/.test(before) || /(?:19|20)\d{2}년\s*$/.test(before)) continue;
      const [mo, d] = [Number(m[1]), Number(m[2])];
      if (mo < 1 || mo > 12) continue;
      const real = weekdayOf(year, mo, d);
      if (!real || real === m[3]) continue;
      // 연도는 짐작이다. 해를 넘긴 날짜일 수 있으면(문서 날짜보다 반년 넘게 앞·뒤의 달) 그 해의 요일과도 견준다:
      // 12월에 나가는 공문의 "1. 15.(금)"은 다음 해 날짜다 (문서의 연도로만 보면 맞게 쓴 요일을 틀렸다고 하게 된다)
      if (refMonth !== undefined && mo < refMonth - 5 && weekdayOf(year + 1, mo, d) === m[3]) continue;
      if (refMonth !== undefined && mo > refMonth + 5 && weekdayOf(year - 1, mo, d) === m[3]) continue;
      if (nearToday(mo, d, m[3], now)) continue;
      // 고칠 값은 싣지 않는다: 짐작한 연도로 요일을 바꿔 쓰면 "모두 고치기"가 맞는 요일을 틀리게 만든다
      out.push({
        rule: 'WEEKDAY_MISMATCH', severity: 'warning', category: '날짜와 요일',
        message: `문서의 연도(${year}년)로 보면 ${mo}월 ${d}일은 ${real}요일입니다. 날짜와 요일을 확인하세요.`,
        line: i + 1, excerpt: m[0], context: contextOf(line, m.index!, m.index! + m[0].length),
      });
    }
  });
  return out;
}

// ── 표 합계 ──

export const TOTAL_LABEL = /^(합\s*계|총\s*계|총\s*합\s*계|계|총\s*액|합)$/;
const SUBTOTAL_LABEL = /^(소\s*계)$/;
/** 표 전체의 합 ("계" 는 합계 줄이 따로 있거나 둘째 칸에서 사업 이름 옆이면 무리의 소계) */
const GRAND_LABEL = /^(합\s*계|총\s*계|총\s*합\s*계|총\s*액|합)$/;
/** 2줄 머리의 연도 칸 ("| 계 | 2025 | 2026 |") 은 값이 아니다 */
const YEAR_CELL = /^(?:19|20)\d{2}(?:년도?)?$/;
/** 더해서는 안 되는 열 (비율·단가·번호·연도 등) */
const NON_ADDITIVE = /비율|비중|%|％|단가|률|율|번호|연번|순번|순위|연도|년도|평균|증감|대비|코드|날짜|일자|기간|전화|누계|누적/;

interface Num { value: number; decimals: number; unit?: string }

/** 단위 배수 (같은 갈래끼리만 맞춰 더한다): 5,000만원 + 5,000만원 = 1억원, 500m + 1.5km = 2km */
const UNIT_SCALE: Record<string, { kind: string; scale: number }> = {
  원: { kind: 'won', scale: 1 }, 천원: { kind: 'won', scale: 1e3 }, 만원: { kind: 'won', scale: 1e4 }, 백만원: { kind: 'won', scale: 1e6 }, 억원: { kind: 'won', scale: 1e8 },
  m: { kind: 'len', scale: 1 }, km: { kind: 'len', scale: 1e3 }, '㎞': { kind: 'len', scale: 1e3 },
};

/** 칸 글 → 숫자 (원·명·건 등 단위, 천 단위 쉼표, △·▲ 음수). 숫자가 아니면 undefined, 비었거나 "-" 면 0 */
export function cellNumber(raw: string): Num | undefined {
  // 숫자 앞에 띄어 쓴 "- " 는 음수 부호다: 발췌용 풀기(plainText)가 줄 머리의 "- " 를 목록 기호로 걷어 "- 300" 을 300 으로 읽고,
  // 맞는 합계(1,000 - 300 = 700)를 "더하면 1300" 이라고 지적했다
  const s = plainText(raw.replace(/^(\s*)-\s+(?=\d)/, '$1-')).replace(/\s+/g, '');
  if (!s || /^[-–―]$/.test(s)) return { value: 0, decimals: 0 };
  const m = /^([-△▲]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(원|명|건|개|개소|곳|회|대|권|부|천원|백만원|만원|억원|km|㎞|m|㎡|kg|t|톤)?$/.exec(s);
  if (!m) return undefined;
  const value = Number(m[2].replace(/,/g, '') + (m[3] ? `.${m[3]}` : ''));
  return { value: m[1] ? -value : value, decimals: m[3]?.length ?? 0, ...(m[4] ? { unit: m[4] } : {}) };
}

const showNum = (v: number, decimals: number, like: string) => {
  const fixed = Math.abs(v).toFixed(decimals);
  const [i, f] = fixed.split('.');
  const grouped = /\d,\d{3}/.test(like) || Math.abs(v) >= 10000 ? i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : i;
  const sign = v < 0 ? (/△/.test(like) ? '△' : /▲/.test(like) ? '▲' : '-') : '';
  const unit = /(원|명|건|개|개소|곳|회|대|권|부|천원|백만원|만원|억원|km|㎞|m|㎡|kg|t|톤)\s*$/.exec(plainText(like))?.[1] ?? '';
  return `${sign}${grouped}${f ? `.${f}` : ''}${unit}`;
};

/** 병합 칸을 펼친 격자 (병합으로 가려진 칸은 null) */
export function grid(t: IRTable): Array<Array<string | null>> {
  const g: Array<Array<string | null | undefined>> = Array.from({ length: t.rows }, () => Array(t.cols).fill(undefined));
  let overflow = false;
  t.cells.forEach((row, r) => {
    let c = 0;
    for (const cell of row) {
      while (c < t.cols && g[r]?.[c] !== undefined) c++;
      if (c >= t.cols || !g[r]) { overflow = true; return; }
      for (let dr = 0; dr < Math.max(1, cell.rowSpan); dr++) {
        for (let dc = 0; dc < Math.max(1, cell.colSpan); dc++) {
          if (g[r + dr] && c + dc < t.cols) g[r + dr][c + dc] = dr === 0 && dc === 0 ? cell.text : null;
        }
      }
      c += Math.max(1, cell.colSpan);
    }
  });
  if (overflow) return t.cells.map((row) => Array.from({ length: t.cols }, (_, c) => row[c]?.text ?? null));
  return g.map((row) => row.map((v) => (v === undefined ? '' : v)));
}

/** 마크다운 GFM 표 (글 파일·블록 없는 문서) */
export function markdownTables(md: string): Array<Array<Array<string | null>>> {
  const out: Array<Array<Array<string | null>>> = [];
  let cur: string[][] = [];
  const flush = () => { if (cur.length >= 3) out.push(cur); cur = []; };
  for (const line of md.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('|')) { flush(); continue; }
    const cells = t.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    cur.push(cells);
  }
  flush();
  return out;
}

export function tablesOf(blocks: IRBlock[]): IRTable[] {
  const out: IRTable[] = [];
  const walk = (bs: IRBlock[]) => {
    for (const b of bs) {
      if (b.table) {
        out.push(b.table);
        for (const row of b.table.cells) for (const c of row) if (c.blocks) walk(c.blocks);
      }
      if (b.children) walk(b.children);
    }
  };
  walk(blocks);
  return out;
}

const label = (s: string | null | undefined) => plainText(s ?? '').replace(/\s+/g, '');

/** 한 줄(행 또는 열)의 합계 대조 — values 는 위에서부터 칸 글. ok = 맞음, 틀리면 [기대값, 지금 값], null = 견줄 수 없음(더할 칸이 하나뿐·숫자 아닌 칸) */
function sumCheck(parts: Array<string | null>, total: string, subLike?: boolean[]): { ok: true } | { ok: false; expected: string; got: string } | null {
  const t = cellNumber(total);
  if (!t || !plainText(total).trim()) return null;
  const nums = parts.map((p) => (p === null ? undefined : cellNumber(p)));
  const real = parts.filter((p, i) => p !== null && nums[i] && plainText(p).replace(/[\s-–―]/g, '') !== '');
  if (real.length < 2 || nums.some((n, i) => parts[i] !== null && !n)) return null;
  // 단위가 둘 이상이면 같은 갈래(원·천원·만원… / m·km)끼리 합계 단위로 맞춘다. 맞출 수 없으면 견주지 않는다
  // (단위를 떼기만 해 5,000만원 + 5,000만원 을 10,000억원으로 셌다)
  const units = new Set([t, ...nums].map((n) => n?.unit).filter((u): u is string => !!u));
  if (units.size > 1) {
    const scale = (u?: string) => (u ? UNIT_SCALE[u]?.scale : undefined);
    const kinds = new Set([...units].map((u) => UNIT_SCALE[u]?.kind ?? ''));
    if (kinds.size !== 1 || kinds.has('') || !t.unit) return null;
    // 단위 없는 칸(0 아닌)은 어느 단위인지 몰라 견주지 않는다
    if (nums.some((n) => n && n.value !== 0 && !n.unit)) return null;
    const to = scale(t.unit)!;
    const sumU = nums.reduce((a, n) => a + (n ? n.value * (scale(n.unit) ?? to) : 0), 0) / to;
    if (Math.abs(sumU - t.value) <= 1e-6 * Math.max(1, Math.abs(t.value))) return { ok: true };
    const shown = Number(sumU.toFixed(4));
    return { ok: false, expected: showNum(shown, (String(shown).split('.')[1] ?? '').length, total), got: plainText(total) };
  }
  const decimals = Math.max(t.decimals, ...nums.map((n) => n?.decimals ?? 0));
  const sum = nums.reduce((a, n) => a + (n?.value ?? 0), 0);
  const tol = decimals ? (10 ** -decimals) * Math.max(1, real.length) / 2 : 0;
  if (Math.abs(sum - t.value) <= tol + 1e-9) return { ok: true };
  // 계층 표: 큰 항목(인건비 1,000) 아래에 세부 항목(기본급 600·수당 400)이 이어지면 모두 더한 값은 합계보다 크다.
  // 큰 항목만 더해 맞으면 맞는 합계다 (틀렸다고 하고 "고칠 값"까지 주면 맞는 합계를 틀린 값으로 바꾸게 된다)
  if (Math.abs(topLevelSum(nums.map((n) => n?.value ?? 0), subLike) - t.value) <= tol + 1e-9) return { ok: true };
  return { ok: false, expected: showNum(sum, decimals, total), got: plainText(total) };
}

/** 큰 항목만 더한 값 — 바로 아래 줄 둘 이상의 합과 같은 줄을 큰 항목으로 보고 그 아래 줄들은 건너뛴다.
 *  subLike: 그 줄 이름이 세부 항목 꼴("- 사무관리비"·"ㆍ수당")인가. 세부 항목이 하나뿐인 큰 항목("운영비 430" / "- 사무관리비 430")도
 *  이름으로 알아본다 (값만으로는 같은 값의 두 항목과 가를 수 없다) */
export function topLevelSum(values: number[], subLike?: boolean[]): number {
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    let acc = 0;
    for (let j = i + 1; j < values.length; j++) {
      acc += values[j];
      const named = !!subLike && !subLike[i] && subLike.slice(i + 1, j + 1).every(Boolean) && !subLike[j + 1];
      if ((j - i >= 2 || named) && Math.abs(acc - values[i]) < 1e-9) { i = j; break; }
      if (acc > values[i] + 1e-9) break;
    }
  }
  return sum;
}

/** 세부 항목 꼴 이름 (앞에 줄표·가운뎃점·작은 동그라미, 또는 들여 쓴 이름) */
const SUB_ITEM = /^(?:\s{2,}|[　 ]+)?(?:[-–―·ㆍ∙•▪◦○ㅇ]|\(\d+\)|\d+\))\s*\S|^(?:\s{2,}|[　 ]+)\S/;

function compareSum(parts: Array<string | null>, total: string): { expected: string; got: string } | undefined {
  const r = sumCheck(parts, total);
  return r && !r.ok ? r : undefined;
}

/** 표 합계 — 합계·소계·계 행(맨 왼쪽 칸)과 합계 열(맨 위 칸) */
export function sumFindings(blocks: IRBlock[], markdown: string): Array<LintFinding & { table: number }> {
  const tables = blocks.length ? tablesOf(blocks).map(grid) : markdownTables(markdown);
  const out: Array<LintFinding & { table: number }> = [];
  /** 지적마다 칸 자리: 같은 칸을 행·열 두 번 짚은 것만 거르고, 같은 값으로 틀린 다른 칸은 둘 다 남긴다 */
  const cellOf = new WeakMap<object, string>();
  tables.forEach((g, ti) => {
    if (g.length < 3 || (g[0]?.length ?? 0) < 2) return;
    const cols = g[0].length;
    const head = g[0].map(label);
    // 행 합계: 맨 왼쪽(또는 둘째) 칸이 합계·소계이고 그 뒤에 숫자 칸이 있는 줄. 숫자 칸이 없는 줄(2줄 머리의 "계 | 남 | 여"·"계 | 2025 | 2026")은 합계 줄도 더할 줄도 아니다
    const valueCell = (v: string | null | undefined) => v != null && plainText(v).trim() !== '' && !YEAR_CELL.test(label(v)) && cellNumber(v) !== undefined;
    const numeric = (r: number, from: number) => g[r].some((v, k) => k >= from && valueCell(v));
    const labelCol = (r: number) => {
      const c = [0, 1].find((k) => TOTAL_LABEL.test(label(g[r][k])) || SUBTOTAL_LABEL.test(label(g[r][k])));
      return c !== undefined && numeric(r, c + 1) ? c : undefined;
    };
    const isData = (r: number) => labelCol(r) === undefined && numeric(r, 1);
    const labelRows = g.map((_, r) => r).filter((r) => r > 0 && labelCol(r) !== undefined);
    const hasGrand = labelRows.some((r) => GRAND_LABEL.test(label(g[r][labelCol(r)!])));
    const isSub = (r: number, lc: number) => {
      const t = label(g[r][lc]);
      if (SUBTOTAL_LABEL.test(t)) return true;
      // "계": 합계 줄이 따로 있으면 무리의 계, 둘째 칸에서 사업 이름 옆이면 그 사업의 계
      return t === '계' && (hasGrand || (lc === 1 && label(g[r][0]) !== '' && !TOTAL_LABEL.test(label(g[r][0]))));
    };
    // 소계 자리는 표마다 하나: 첫 소계 앞(머리·맨 위 합계 다음)에 더할 줄이 있으면 무리 뒤(위 줄들의 합), 없으면 무리 앞(아래 줄들의 합)
    const firstSub = labelRows.find((r) => isSub(r, labelCol(r)!));
    const subAfter = firstSub === undefined || g.slice(1, firstSub).some((_, i) => isData(i + 1));
    let prevSub = 0;
    for (const r of labelRows) {
      const lc = labelCol(r)!;
      const sub = isSub(r, lc);
      const rows = (from: number, to: number) => { const out: number[] = []; for (let k = from; k < to; k++) if (isData(k)) out.push(k); return out; };
      const nextLabel = labelRows.find((k) => k > r) ?? g.length;
      let dirs: Array<{ rows: number[]; word: string }>;
      if (sub) dirs = subAfter ? [{ rows: rows(prevSub + 1, r), word: '위' }] : [{ rows: rows(r + 1, nextLabel), word: '아래' }];
      else {
        // 합계: 위에 더할 줄이 없으면 아래(머리 바로 아래 합계, 공문 관행), 아래에 없으면 위, 둘 다 있으면(가운데 합계) 어느 쪽이든 맞으면 통과
        const above = rows(1, r);
        const below = rows(r + 1, g.length);
        dirs = above.length && below.length ? [{ rows: above, word: '위' }, { rows: below, word: '아래' }] : below.length ? [{ rows: below, word: '아래' }] : [{ rows: above, word: '위' }];
      }
      for (let c = lc + 1; c < cols; c++) {
        if (NON_ADDITIVE.test(head[c] ?? '')) continue;
        const total = g[r][c];
        if (total === null || total === undefined) continue;
        // 견줄 수 있는 쪽만 본다 (더할 칸이 하나뿐인 쪽을 통과로 세면 다른 쪽의 틀린 값이 가려진다)
        const subLike = (k: number) => SUB_ITEM.test(g[k][lc] ?? g[k][0] ?? '');
        const tried = dirs.map((d) => ({ word: d.word, res: sumCheck(d.rows.map((k) => g[k][c]), total, d.rows.map(subLike)) })).filter((t) => t.res !== null);
        if (!tried.length || tried.some((t) => t.res!.ok)) continue;
        const { res, word } = tried[0] as { res: { ok: false; expected: string; got: string }; word: string };
        // 고칠 값은 싣지 않는다(살필 것으로만): 표의 짜임(큰 항목과 세부 항목, 더하지 않는 열)을 다 알 수 없어, 맞는 합계를
        // 틀렸다고 볼 수 있다. 그때 "모두 고치기"가 맞는 합계를 틀린 값으로 바꾸면 안 된다
        out.push({
          rule: 'SUM_MISMATCH', severity: 'warning', category: '표 합계', table: ti + 1,
          message: `표 ${ti + 1}의 ${plainText(g[r][lc] ?? '합계')} 행${head[c] ? `(${plainText(g[0][c] ?? '')})` : ''}이 ${res.got}인데, ${word} 칸을 더하면 ${res.expected}입니다. 합계를 확인하세요.`,
          excerpt: res.got, context: [plainText(g[r][lc] ?? ''), res.got].join(' '),
        });
        cellOf.set(out[out.length - 1], `${r},${c}`);
      }
      if (sub) prevSub = r;
    }
    // 열 합계: 맨 위 칸이 합계·계인 열 = 같은 줄 왼쪽 숫자 칸의 합
    const additiveCol = (k: number) => !NON_ADDITIVE.test(head[k]) && g.slice(1).every((row) => row[k] === null || cellNumber(row[k] ?? '') !== undefined);
    head.forEach((h, c) => {
      if (c < 1 || !TOTAL_LABEL.test(h)) return;
      const partsCols = c < 2 ? [] : Array.from({ length: c }, (_, k) => k).filter(additiveCol);
      if (partsCols.length < 2) {
        // 계 열이 세부 열 앞에 있는 표("구분 | 계 | 남 | 여"): 오른쪽에 이어진 숫자 열(다음 합계 열 앞까지)을 더해 견준다 (보지 않아 틀린 합계를 놓쳤다)
        const right: number[] = [];
        for (let k = c + 1; k < cols && !TOTAL_LABEL.test(head[k]) && additiveCol(k); k++) right.push(k);
        if (right.length < 2) return;
        for (let r = 1; r < g.length; r++) {
          const total = g[r][c];
          if (total === null || total === undefined || !valueCell(total)) continue;
          const bad = compareSum(right.map((k) => g[r][k]), total);
          if (!bad) continue;
          out.push({
            rule: 'SUM_MISMATCH', severity: 'warning', category: '표 합계', table: ti + 1,
            message: `표 ${ti + 1}의 ${plainText(g[r][0] ?? '')} 줄 ${plainText(g[0][c] ?? '합계')} 칸이 ${bad.got}인데, 오른쪽 칸을 더하면 ${bad.expected}입니다. 합계를 확인하세요.`,
            excerpt: bad.got, context: [plainText(g[r][0] ?? ''), bad.got].join(' '),
          });
          cellOf.set(out[out.length - 1], `${r},${c}`);
        }
        return;
      }
      for (let r = 1; r < g.length; r++) {
        const total = g[r][c];
        if (total === null || total === undefined) continue;
        // 합계 열 바로 왼쪽의 이어진 칸들만 더한 것일 수 있다("사업량 | 국비 | 도비 | 시비 | 계": 사업량은 단위가 달라 더하지 않는다)
        // → 왼쪽 칸을 앞에서부터 하나씩 빼 가며, 어느 묶음이든 맞으면 맞는 합계로 본다
        let bad: { expected: string; got: string } | undefined;
        for (let from = 0; from <= partsCols.length - 2; from++) {
          const one = compareSum(partsCols.slice(from).map((k) => g[r][k]), total);
          if (!one) { bad = undefined; break; }
          bad ??= one;
        }
        if (!bad) continue;
        out.push({
          rule: 'SUM_MISMATCH', severity: 'warning', category: '표 합계', table: ti + 1,
          message: `표 ${ti + 1}의 ${plainText(g[r][0] ?? '')} 줄 ${plainText(g[0][c] ?? '합계')} 칸이 ${bad.got}인데, 왼쪽 칸을 더하면 ${bad.expected}입니다. 합계를 확인하세요.`,
          excerpt: bad.got, context: [plainText(g[r][0] ?? ''), bad.got].join(' '),
        });
        cellOf.set(out[out.length - 1], `${r},${c}`);
      }
    });
  });
  // 같은 칸을 행·열 두 번 짚지 않게
  const seen = new Set<string>();
  return out.filter((f) => { const k = `${f.table}|${cellOf.get(f) ?? ''}|${f.context}|${f.excerpt}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

// ── "끝." 표시·붙임 ──

/** 시행문·기안문 모양인가 (수신·제목 줄, 또는 붙임 줄) */
function officialLike(text: string): boolean {
  const head = text.slice(0, 4000);
  // 붙임 줄만으로 볼 때는 "붙임  계획서 1부." 꼴만 (보고서 본문의 "붙임 자료는 별도 송부" 같은 문장은 붙임 표시가 아니다)
  if (/^\s*수신\s*[:：]?\s*\S/m.test(head) && /^\s*(제목|제\s+목)\s*[:：]?\s*\S/m.test(head)) return true;
  const lines = text.split('\n');
  return lines.some((l, i) => /^\s*(\*\*)?붙\s*임(?=[\s:：*]|$)/.test(l) && lines.slice(i, i + 9).some((x) => /\d+\s*부/.test(x)));
}

/** "끝." 표시: 굵게(**끝.**)·전각 마침표(끝．)·마크다운 이스케이프(끝.\)로 읽혀도 있는 것으로 */
const END_MARK = /(^|[\s.*_(])끝\s*[.．](?=[\s*_)\\|<]|$)/m;
/** 마침표가 여럿인 끝 표시("끝.."): 있는 것으로 보되 그 줄을 짚어 하나로 고치게 한다 */
const END_MARK_MANY = /(^|[\s.*_(])끝\s*[.．]{2,}(?=[\s*_)\\|<]|$)/m;

/** 파싱한 글에서 "끝." 표시가 있는가 — 붙임이 있으면 붙임 줄들 끝에, 없으면 본문 어딘가에 */
export function endMarkFindings(text: string): LintFinding[] {
  if (!officialLike(text)) return [];
  if (END_MARK.test(text)) return [];
  const many = END_MARK_MANY.exec(text);
  if (many) {
    const lineNo = text.slice(0, many.index).split('\n').length;
    const line = text.split('\n')[lineNo - 1];
    return [{
      rule: 'END_MARK_MISSING', severity: 'warning', category: '붙임·끝 표시',
      message: "'끝.' 표시에 마침표가 여럿입니다. 마침표 하나로 고치세요.",
      line: lineNo, excerpt: many[0].trim(), context: plainText(line).slice(-40),
    }];
  }
  const lines = text.split('\n');
  const bunim = lines.reduce((last, l, i) => (/^\s*(\*\*)?붙\s*임(?=[\s:：*]|$)/.test(l) ? i : last), -1);
  // 붙임 다음에 이어지는 "2. …" 붙임 목록 줄까지
  let end = bunim;
  if (bunim >= 0) {
    for (let i = bunim + 1; i < lines.length && i <= bunim + 8; i++) {
      if (!lines[i].trim()) continue;
      if (/^\s*\d+\.\s+\S.*\d+\s*부\.?\s*$/.test(lines[i])) end = i; else break;
    }
  }
  const at = end >= 0 ? end : undefined;
  const last = at !== undefined ? lines[at].replace(/\s+$/, '') : undefined;
  return [{
    rule: 'END_MARK_MISSING', severity: 'warning', category: '붙임·끝 표시',
    message: at !== undefined ? "붙임 표시 끝에 '끝.' 표시가 없습니다." : "본문이 끝나는 곳에 '끝.' 표시가 없습니다.",
    ...(at !== undefined ? { line: at + 1, excerpt: last, context: plainText(last!).slice(-40) } : {}),
    // 바르게 쓴 모양만 보인다. 자동으로 고치지 않는다: "붙임  …" 처럼 두 칸 띄운 문단은 kordoc 패치가 공백을 지킬 수 없어 거부한다
    ...(last && /부\.\s*$/.test(last) ? { suggestion: `${plainText(last).split(' ').slice(-2).join(' ')}  끝.` } : {}),
  }];
}

const SURNAME = /[김이박최정강조윤장임한오서신권황안송류유전홍고문양손배백허남심노하곽성차주우구민진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹모탁국어은편용예봉경]/;

/** 일부러 가린 이름 (민원인 김○○·이OOO): 성 한 글자 바로 뒤의 ○○·○○○ 이고, 뒤에 글자가 이어지지 않을 때(씨·님·조사는 된다).
 *  "제○○호"·"○○시장"은 채울 자리로 본다 */
function maskedName(line: string, at: number, mark: string): boolean {
  if (/[□XＸ]/.test(mark) || mark.length > 3) return false;
  const before = line.slice(0, at);
  if (!/(?:^|[^가-힣])[가-힣]$/.test(before) || !SURNAME.test(before.slice(-1))) return false;
  const after = line.slice(at + mark.length);
  return !/^[가-힣]/.test(after) || /^(?:씨|님|은|는|이|가|을|를|의|과|와|외|에게|께)(?![가-힣])/.test(after);
}

/** 서식의 견본 글자: 날짜(YYYY. MM. DD.·20XX년·2026. 00. 00.)·전화(010-0000-0000)·(예시) 표시·견본 이름 홍길동.
 *  "예: 홍길동"·"예시: YYYY" 처럼 쓰는 법을 보인 안내는 서식의 일부라 뺀다 */
const SAMPLES: Array<{ re: RegExp; what: (m: string) => string }> = [
  { re: /(?<![A-Za-z])(?:YYYY|yyyy)(?:\s*[.\-/년]\s*(?:MM|mm)\s*[.\-/월]?(?:\s*(?:DD|dd)\s*[.일]?)?)?(?![A-Za-z])/g, what: (m) => `'${m}'처럼 서식의 견본 날짜가 남아 있습니다. 실제 날짜로 바꾸세요.` },
  { re: /(?<![\dA-Za-z])20[Xx]{2}(?=\s*[년.\-]|\s*$)/g, what: (m) => `'${m}'처럼 서식의 견본 연도가 남아 있습니다. 실제 연도로 바꾸세요.` },
  { re: /(?<!\d)(?:(?:19|20)\d{2}|0000)\.\s*00\.\s*00\.?(?!\d)/g, what: (m) => `'${m}'처럼 서식의 견본 날짜가 남아 있습니다. 실제 날짜로 바꾸세요.` },
  { re: /(?<![\d-])0\d{0,2}-0{3,4}-0{4}(?![\d-])/g, what: (m) => `'${m}'처럼 서식의 견본 전화번호가 남아 있습니다. 실제 번호로 바꾸세요.` },
  { re: /[(（[［<〈《【]\s*예\s*시\s*[)）\]］>〉》】]/g, what: (m) => `'${m}' 표시가 남아 있습니다. 서식의 예시 글이면 실제 내용으로 바꾸고 표시를 지우세요.` },
  { re: /홍길동/g, what: () => "'홍길동'은 서식 견본에 쓰는 이름입니다. 실제 이름으로 바꾸세요." },
];

/** "예: …"·"예시) …"·"(예 …" 처럼 쓰는 법을 보이는 안내 안인가 (바로 앞 12자) */
function inUsageHint(line: string, at: number): boolean {
  return /(?:^|[^가-힣])예(?:시)?\s*[:：)）]\s*[^\n]{0,8}$|[(（]\s*예(?:시)?\s+[^\n]{0,8}$/.test(line.slice(Math.max(0, at - 12), at));
}

/** 채우지 않은 자리 표시 (○○○·OOO·□□)와 서식 견본 글자 — 서식에서 옮겨 와 그대로 남은 곳 */
export function placeholderFindings(text: string): LintFinding[] {
  const out: LintFinding[] = [];
  text.split('\n').forEach((line, i) => {
    // 서식의 변수 표기("{{성명}}"·"{{#명단}}"): 값을 받지 못하면 글자 그대로 나간다
    for (const m of line.matchAll(/\{\{\s*[#^/]?\s*[^{}\n]{1,100}\}\}/g)) {
      out.push({
        rule: 'PLACEHOLDER', severity: 'warning', category: '채우지 않은 자리',
        message: `채우지 않은 서식 변수 '${m[0]}' 가 남아 있습니다. 실제 내용으로 바꾸거나 지우세요.`,
        line: i + 1, excerpt: m[0], context: contextOf(line, m.index!, m.index! + m[0].length),
      });
    }
    for (const s of SAMPLES) {
      for (const m of line.matchAll(s.re)) {
        if (inUsageHint(line, m.index!)) continue;
        out.push({
          rule: 'PLACEHOLDER', severity: 'warning', category: '채우지 않은 자리',
          message: s.what(m[0].trim()),
          line: i + 1, excerpt: m[0].trim(), context: contextOf(line, m.index!, m.index! + m[0].length),
        });
      }
    }
    for (const m of line.matchAll(/(?<![○◯OＯ□])(?:[○◯]{2,}|[OＯ]{3,}|[□]{2,}|[XＸ]{3,})(?![○◯OＯ□])/g)) {
      if (maskedName(line, m.index!, m[0])) continue;
      // 옷 치수 "XXXL"·"XXXS" 처럼 앞뒤가 영문자면 자리 표시가 아니다
      if (/^[XＸ]/.test(m[0]) && (/[A-Za-z]$/.test(line.slice(0, m.index!)) || /^[A-Za-z]/.test(line.slice(m.index! + m[0].length)))) continue;
      out.push({
        rule: 'PLACEHOLDER', severity: 'warning', category: '채우지 않은 자리',
        message: `'${m[0]}'처럼 채우지 않은 자리 표시가 남아 있습니다. 실제 내용으로 바꾸세요.`,
        line: i + 1, excerpt: m[0], context: contextOf(line, m.index!, m.index! + m[0].length),
      });
    }
  });
  return out.slice(0, 20);
}

/** 기안문의 연속된 표제만 본다. 수신처를 다음 줄에 쓴 경우와 내부결재는 제외한다. */
export function recipientFindings(text: string): LintFinding[] {
  const hit = /^수신[ \t]*\r?\n\s*\(경유\)\s*\r?\n\s*제목(?:\s|$)/m.exec(text);
  if (!hit) return [];
  return [{
    rule: 'RECIPIENT_EMPTY', severity: 'warning', category: '수신처',
    message: '수신란이 비었습니다. 외부로 보낼 공문이면 받는 기관을 입력하세요.',
    line: text.slice(0, hit.index).split('\n').length, excerpt: '수신',
  }];
}
