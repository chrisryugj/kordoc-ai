/** 결재 전 점검의 비율·증감 검산 (AI 없이)
 *
 * 글: "200명 중 150명(75%)" · "150명/200명(75%)" · "100명 → 120명(20% 증가)" 을 다시 셈한다.
 * 표: 비율 열(집행률·비중·%)과 증감 열. 어느 열로 셈한 값인지 이름만으로는 알 수 없어 값으로 찾는다: 대부분의 줄이 같은 셈으로
 * 맞는 열에서 어긋난 줄만 짚는다. 셈을 찾지 못한 열은 말하지 않는다.
 */

import type { IRBlock } from 'kordoc';
import type { LintFinding } from '../../types/rpc-contract.js';
import { contextOf, plainText } from './lint.js';
import { TOTAL_LABEL, cellNumber, grid, markdownTables, tablesOf } from './consistency.js';

const RULE = { rule: 'RATIO_MISMATCH', severity: 'warning', category: '비율·증감' } as const;

const SCALE: Record<string, number> = { 조: 1e12, 억: 1e8, 천만: 1e7, 백만: 1e6, 십만: 1e5, 만: 1e4, 천: 1e3 };
const PART = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?\\s?(?:조|억|천만|백만|십만|만|천)?';
const UNIT = '원|명|건|개소|개월|개|곳|회|대|권|부|가구|세대|필지|동|㎡|ha|km|m|톤|t|점|팀|시간|일';
/** 수와 세는 단위. 앞뒤가 더 긴 수·소수이면 아니다 */
const AMOUNT = `(?<![\\d.,~∼])((?:${PART}\\s?)+?)\\s?(${UNIT})?(?![\\d.,%％]|\\s?%)`;
const PERCENT = '(\\d+(?:\\.\\d+)?)\\s?[%％]';
/** "200명 중 만족 150명(75%)" */
const OF = new RegExp(`${AMOUNT}\\s?(?:중에서|중에|중|가운데)(?![가-힣])([^\\d()\\n]{0,15})${AMOUNT}([^\\d()\\n]{0,40})\\(\\s?${PERCENT}\\s?[),]`, 'g');
/** 앞 문장의 기준을 이어 쓴 것: ", 불만족 50명(25%)" */
const NEXT = new RegExp(`^\\)?\\s?[,·ㆍ]?\\s?([^\\d().\\n]{0,20})${AMOUNT}([^\\d()\\n]{0,8})\\(\\s?${PERCENT}\\s?[),]`);
/** "150명/200명(75%)" */
const SLASH = new RegExp(`${AMOUNT}\\s?/\\s?${AMOUNT}\\s?\\(\\s?${PERCENT}\\s?[),]`, 'g');
/** "100명 → 120명(20% 증가)" · "100명에서 120명으로 20% 증가" */
const CHANGE = new RegExp(`${AMOUNT}\\s?(?:→|⇒|에서)\\s?${AMOUNT}(?:으로|로)?[*,\\s(]*([+△▲▽▼↑↓-]?)\\s?${PERCENT}\\s?(증가|감소|상승|하락|늘|줄|증|감|↑|↓)`, 'g');
/** 어림수·다른 기준과 견준 비율은 셈할 수 없다 */
const LOOSE = /(?:약|대략|거의|최대|최소|평균)\s?$/;
const OTHER_BASE = /대비|목표|전년|작년|평균|당\s|이상|이하|미만|초과|그중|가운데|(?:^|\s)[이그]?\s?중(?:\s|$|에)/;

interface Amount { value: number; /** 적은 자리 아래에서 버리거나 올린 만큼 */ slack: number }

function amount(text: string): Amount | undefined {
  let value = 0;
  let slack = 0;
  for (const m of text.matchAll(/(\d[\d,]*)(?:\.(\d+))?\s?(조|억|천만|백만|십만|만|천)?/g)) {
    const scale = m[3] ? SCALE[m[3]] : 1;
    value += Number(m[1].replace(/,/g, '') + (m[2] ? `.${m[2]}` : '')) * scale;
    slack = m[2] || scale > 1 ? (scale * 10 ** -(m[2]?.length ?? 0)) / 2 : 0;
  }
  return value > 0 ? { value, slack } : undefined;
}

const places = (s: string) => s.split('.')[1]?.length ?? 0;
const show = (v: number, d: number) => `${v.toFixed(d)}%`;

/** 셈한 비율의 범위(적은 자리 아래를 버린 값까지) 안에 적은 비율이 드는가. 끝자리를 버리거나 올린 것은 맞는 것으로 본다 */
function fits(part: Amount, base: Amount, written: number, d: number, change = false): boolean {
  const at = (p: number, b: number) => (b > 0 ? ((change ? p - b : p) / b) * 100 : Number.POSITIVE_INFINITY);
  const lo = at(part.value - part.slack, base.value + base.slack);
  const hi = at(part.value + part.slack, Math.max(1e-9, base.value - base.slack));
  const step = 10 ** -d + 1e-9;
  return written >= lo - step && written <= hi + step;
}

/** 글 속 비율·증가율 */
export function ratioFindings(text: string): LintFinding[] {
  const out: LintFinding[] = [];
  text.split('\n').forEach((line, i) => {
    if (!/[%％]/.test(line) || line.trimStart().startsWith('|')) return;
    const add = (m: RegExpMatchArray, message: string) => out.push({
      ...RULE, message, line: i + 1, excerpt: m[0].replace(/,$/, ''), context: contextOf(line, m.index!, m.index! + m[0].length),
    });
    const ratio = (m: RegExpMatchArray, base: string, baseUnit: string | undefined, part: string, partUnit: string | undefined, pct: string) => {
      if (LOOSE.test(line.slice(0, m.index))) return;
      // 세는 단위가 다르면 비율이 아니다. 둘 다 없으면 무엇을 센 수인지 모른다
      if (baseUnit && partUnit ? baseUnit !== partUnit : !baseUnit && !partUnit) return;
      const [b, p] = [amount(base), amount(part)];
      if (!b || !p || p.value > b.value) return;
      const d = places(pct);
      if (fits(p, b, Number(pct), d)) return;
      add(m, `${part.trim()}${partUnit ?? ''} ÷ ${base.trim()}${baseUnit ?? ''}은 ${show((p.value / b.value) * 100, Math.max(1, d))}인데 ${pct}%로 적혀 있습니다. 어느 수가 맞는지 확인하세요.`);
    };
    for (const m of line.matchAll(OF)) {
      const [, base, baseUnit, between, part, partUnit, after, pct] = m;
      if (OTHER_BASE.test(between) || OTHER_BASE.test(after) || LOOSE.test(between)) continue;
      ratio(m, base, baseUnit, part, partUnit, pct);
      // 같은 문장에서 이어 적은 비율도 같은 기준이다
      for (let at = m.index! + m[0].length; ;) {
        const n = NEXT.exec(line.slice(at));
        if (!n || OTHER_BASE.test(n[1]) || OTHER_BASE.test(n[4]) || LOOSE.test(n[1])) break;
        const next = Object.assign([...n] as unknown as RegExpMatchArray, { index: at + n[0].indexOf(n[2]), 0: n[0].slice(n[0].indexOf(n[2])) });
        ratio(next, base, baseUnit, n[2], n[3], n[5]);
        at += n[0].length;
      }
    }
    for (const m of line.matchAll(SLASH)) ratio(m, m[3], m[4], m[1], m[2], m[5]);
    for (const m of line.matchAll(CHANGE)) {
      const [, from, fromUnit, to, toUnit, sign, pct, word] = m;
      if (LOOSE.test(line.slice(0, m.index)) || (fromUnit && toUnit && fromUnit !== toUnit)) continue;
      const [a, b] = [amount(from), amount(to)];
      if (!a || !b) continue;
      const down = /감|하락|줄|↓/.test(word) || /[△▼↓-]/.test(sign);
      const d = places(pct);
      if (fits(b, a, down ? -Number(pct) : Number(pct), d, true)) continue;
      const real = ((b.value - a.value) / a.value) * 100;
      add(m, `${from.trim()}${fromUnit ?? ''}에서 ${to.trim()}${toUnit ?? ''}으로 바뀌면 ${show(Math.abs(real), Math.max(1, d))} ${real < 0 ? '감소' : '증가'}인데 ${pct}% ${down ? '감소' : '증가'}로 적혀 있습니다. 어느 수가 맞는지 확인하세요.`);
    }
  });
  return out.slice(0, 20);
}

const RATE_HEAD = /율|률|비율|비중|구성비|%|％/;
const DIFF_HEAD = /증감|증△감|차이|차액|잔액/;
const MAX_COLS = 14;
const MAX_ROWS = 400;

/** 비율 칸 → 값과 소수 자릿수 */
function percentCell(raw: string | null): { value: number; d: number; text: string } | undefined {
  const text = plainText(raw ?? '').replace(/\s+/g, '');
  const m = /^[([]?([-+△▲▽▼]?)(\d+(?:,\d{3})*(?:\.(\d+))?)[%％]?[)\]]?$/.exec(text);
  return m ? { value: Number(m[2].replace(/,/g, '')), d: m[3]?.length ?? 0, text } : undefined;
}

/** 한 셈으로 본 열: 맞은 줄 수(부호까지 맞은 줄 수), 어긋난 줄과 바른 값 */
interface Check { ok: number; signed: number; bad: Array<{ r: number; expected: string }>; how: string }

/** 표의 비율 열과 증감 열 */
export function tableRatioFindings(blocks: IRBlock[], markdown: string): LintFinding[] {
  const out: LintFinding[] = [];
  const tables = blocks.length ? tablesOf(blocks).map(grid) : markdownTables(markdown);
  tables.forEach((g, ti) => {
    const cols = g[0]?.length ?? 0;
    if (g.length < 5 || g.length > MAX_ROWS || cols < 3 || cols > MAX_COLS) return;
    const nums = g.map((row) => row.map((v) => (v === null || !plainText(v).trim() ? undefined : cellNumber(v))));
    const headRows = Math.max(1, g.findIndex((_, r) => r > 0 && nums[r].filter(Boolean).length >= 2));
    const head = (c: number) => g.slice(0, headRows).map((row) => plainText(row[c] ?? '').replace(/\s+/g, '')).filter(Boolean);
    const name = (c: number) => head(c).at(-1) ?? '';
    // 천 명·㏊·백만원으로 줄여 적은 표는 칸 값마다 반올림한 만큼 어긋난다. 낱낱이 센 수(명·건·개)라고 적은 칸만 그대로 견준다
    const counted = (c: number, r: number) => /^(?:명|건|개|개소|곳|회|대)$/.test(nums[r][c]!.unit ?? '') || /\((?:명|건|개소|개|곳|회|대)\)/.test(head(c).join(' '));
    const slackOf = (c: number, r: number) => (counted(c, r) && !nums[r][c]!.decimals ? 0 : 10 ** -nums[r][c]!.decimals / 2);
    const amountAt = (c: number, r: number): Amount | undefined => (nums[r][c] ? { value: nums[r][c]!.value, slack: slackOf(c, r) } : undefined);
    const body = g.map((_, r) => r).slice(headRows);
    const totalRow = body.find((r) => TOTAL_LABEL.test(plainText(g[r][0] ?? '').replace(/\s+/g, '')));
    for (let c = 1; c < cols; c++) {
      const title = head(c).join(' ');
      const isRate = RATE_HEAD.test(title);
      const isDiff = DIFF_HEAD.test(title);
      // 천 명당·인구 10만 명당 값은 백분율이 아니다
      if ((!isRate && !isDiff) || /당\b|당\)|출생률|사망률|환율|요율/.test(title)) continue;
      const others = Array.from({ length: cols }, (_, k) => k).filter((k) => k !== c && name(k) && !RATE_HEAD.test(name(k)) && body.filter((r) => nums[r][k]).length >= 4);
      const checks: Check[] = [];
      const run = (how: string, one: (r: number) => { ok: boolean; expected: string; sign?: boolean } | undefined) => {
        const k: Check = { ok: 0, signed: 0, bad: [], how };
        for (const r of body) {
          const got = one(r);
          if (!got) continue;
          if (got.ok) { k.ok++; if (got.sign !== false) k.signed++; }
          else k.bad.push({ r, expected: got.expected });
        }
        if (k.ok >= 3) checks.push(k);
      };
      for (const a of others) {
        if (isRate && totalRow !== undefined) run(`${name(a)} ÷ 합계`, (r) => {
          const [p, part, base] = [percentCell(g[r][c]), amountAt(a, r), amountAt(a, totalRow)];
          // 0%·100% 는 어떤 열로 셈해도 맞아 셈을 가릴 수 없다
          if (!p || !part || !base || base.value <= 0 || part.value <= 0 || part.value === base.value) return undefined;
          return { ok: fits(part, base, p.value, p.d), expected: show((part.value / base.value) * 100, p.d) };
        });
        for (const b of others) {
          if (a === b) continue;
          if (isRate) {
            run(`${name(a)} ÷ ${name(b)}`, (r) => {
              const [p, part, base] = [percentCell(g[r][c]), amountAt(a, r), amountAt(b, r)];
              if (!p || !part || !base || base.value <= 0 || part.value <= 0 || part.value === base.value) return undefined;
              return { ok: fits(part, base, p.value, p.d), expected: show((part.value / base.value) * 100, p.d) };
            });
            run(`(${name(a)} - ${name(b)}) ÷ ${name(b)}`, (r) => {
              const [p, part, base] = [percentCell(g[r][c]), amountAt(a, r), amountAt(b, r)];
              if (!p || !part || !base || base.value <= 0 || part.value < 0 || part.value === base.value) return undefined;
              const real = ((part.value - base.value) / base.value) * 100;
              return { ok: fits(part, base, real < 0 ? -p.value : p.value, p.d, true), expected: `${real < 0 ? '△' : ''}${show(Math.abs(real), p.d)}` };
            });
            // 부족률 = 부족 ÷ (현원 + 부족)
            run(`${name(a)} ÷ (${name(a)} + ${name(b)})`, (r) => {
              const [p, part, rest] = [percentCell(g[r][c]), amountAt(a, r), amountAt(b, r)];
              if (!p || !part || !rest || rest.value <= 0 || part.value <= 0) return undefined;
              const base = { value: part.value + rest.value, slack: part.slack + rest.slack };
              return { ok: fits(part, base, p.value, p.d), expected: show((part.value / base.value) * 100, p.d) };
            });
            // 증감률 = 증감 ÷ (올해 - 증감): 앞 해의 값이 표에 없을 때
            run(`${name(a)} ÷ (${name(b)} - ${name(a)})`, (r) => {
              const [p, part, now] = [percentCell(g[r][c]), amountAt(a, r), amountAt(b, r)];
              if (!p || !part || !now || part.value === 0 || now.value - part.value <= 0) return undefined;
              const base = { value: now.value - part.value, slack: part.slack + now.slack };
              return { ok: fits({ ...part, value: Math.abs(part.value) }, base, p.value, p.d), expected: `${part.value < 0 ? '△' : ''}${show((Math.abs(part.value) / base.value) * 100, p.d)}` };
            });
          }
          if (isDiff) {
            run(`${name(a)} - ${name(b)}`, (r) => {
              const [x, y, z] = [nums[r][c], nums[r][a], nums[r][b]];
              if (!x || !y || !z || y.value === z.value || z.value === 0) return undefined;
              const d = Math.max(x.decimals, y.decimals, z.decimals);
              const real = y.value - z.value;
              const tol = (counted(a, r) || counted(c, r) ? 0.5 : 1.5) * 10 ** -d + 1e-9;
              // 표마다 ▲ 가 늘어난 것이기도 줄어든 것이기도 해 크기만 견준다
              return { ok: Math.abs(Math.abs(x.value) - Math.abs(real)) <= tol, sign: Math.sign(x.value) === Math.sign(real), expected: `${real < 0 ? '△' : ''}${Math.abs(real).toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d })}` };
            });
          }
        }
      }
      if (!checks.length || checks.some((k) => !k.bad.length)) continue;
      const best = checks.sort((x, y) => y.ok - x.ok || y.signed - x.signed)[0];
      // 어긋난 줄이 많으면 셈을 잘못 짚은 것이다
      if (best.bad.length > Math.max(1, Math.floor(best.ok / 5))) continue;
      for (const { r, expected } of best.bad) {
        const got = plainText(g[r][c] ?? '').trim();
        const row = plainText(g[r][0] ?? '').trim();
        out.push({
          ...RULE,
          message: `표 ${ti + 1}의 ${row ? `${row} 줄 ` : ''}${name(c)} 칸이 ${got}인데, 다른 줄의 계산(${best.how})으로는 ${expected}입니다. 값을 확인하세요.`,
          excerpt: got, context: [row, got].filter(Boolean).join(' '),
        });
      }
    }
  });
  return out.slice(0, 20);
}
