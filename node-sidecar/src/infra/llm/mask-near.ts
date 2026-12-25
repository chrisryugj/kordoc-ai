/** 가린 꼴만으로는 어느 값인지 알 수 없는 자리를 둘레의 낱말로 정한다 (외부 AI 가림 되돌리기, maskTable·restoreWith 가 쓴다).
 *  같은 꼴이 두 값에서 나왔거나("e●●●●●@korea.kr" 둘) 더 긴 가린 꼴의 뒷부분과 같으면("서울특별시 광진구 ●●● ●●●" 안의 "●●● ●●●"),
 *  보낸 글에서 그 값과 한 줄에 있던 낱말(이름 없는 줄이면 앞줄의 이름과 제목)과 답에서 그 자리 둘레에 있는 낱말을 견주어 후보를 좁힌다.
 *  근거가 없거나 엇갈리면 정하지 않는다(● 로 남기고 알린다): 틀린 값이 들어가는 것보다 낫다 */

import { POSITION, SURNAME } from '../../core/redact/rules.js';

/** 줄의 끝: 실제 줄바꿈, JSON 글의 \n, HTML 표의 줄, JSON 배열의 줄. 칸 안 <br> 은 같은 줄로 본다 */
const ROW = /\n|\\n|<\/tr>|\]\s*,\s*\[/g;
/** 견주는 낱말은 그 자리에서 이 글자 수(꼬리표 포함)까지, 줄이 같은지 볼 때는 이 개수까지 */
const REACH = 480;
const DEPTH = 8;

/** 낱말 끝의 존칭·조사 ("이나래님의" → "이나래"). 보낸 글과 답에 똑같이 적용하므로 이름 끝 글자가 떨어져도 서로 맞는다 */
const TAIL = /(?<=[가-힣]{2})(?:님|씨)?(?:에게|께서|에서|으로|은|는|이|가|의|을|를|과|와|도|께|에|로)?$/;
/** 가린 값의 이름표와 존칭: 답이 보태 적어도("이나래 님의 주소는"·"전화하시려면") 건너뛴다 */
const LABEL = /^(?:[님씨][가-힣]{0,2}|(?:주소|거주|소재|연락|전화|휴대|핸드폰|팩스|이?메일|전자우편|번호|성명|이름|문의)[가-힣]{0,4}|입니다|tel|fax|mailto|email)$/;
/** 성씨로 시작해 이름처럼 보이는 이름표 */
const PERSON = /^(?:신청[인자]|신고[인자]|소유[인자주]|임[차대]인|양[도수]인|위임[인자]|민원인|방문자|이용자|전입자|전출자|지원자|주문자|이수자|교육생)$/;
/** 이름을 적지 않고 다른 사람을 가리키는 말: 보낸 글에 없으면 모르는 이름처럼 본다("이나래의 배우자 전화는") */
const OTHER = /^(?:배우자|보호자|대리인|가족|자녀|부모|모친|부친|아버지|어머니|남편|아내|상사|상급자|후임자?|전임자?|동료|이웃|동거인|세대원|상대방|후견인|대신|다른)$/;
/** 성씨 글자로 시작하는 꾸밈말("변경된 연락처"·"신청한 주소"·"현재 주소") */
const MODIFIER = /된$|^(?:신청|신고|제출|기재|기입|변경)한$|^현재/;
/** 직위: 답이 보태 적었으면("김은향 사무관") 건너뛰고, 이것만으로는 값을 정하지 않는다 */
const TITLE = new RegExp(`^${POSITION}$`);

interface Word { key: string; /** 사람 이름일 수 있는 꼴 */ name: boolean; /** 이름으로 볼 꼴 (조사·"과·팀·실·장" 으로 끝나지 않는다) */ sure: boolean }
const NAME = new RegExp(`^${SURNAME}[가-힣]{2}$`);
const NOT_NAME = /[과팀청처부군시]$/;
const UNSURE = /[은는이가의을를과와도께팀청처부군시실국관장원자인사표회동로길구서문일지소]$/;
function words(s: string): Word[] {
  return (s.replace(/<[^<>]*>/g, ' ').match(/[가-힣A-Za-z]+|\d[\d.,]*/g) ?? []).map((raw) => {
    let key = raw;
    let name = false;
    for (;;) {
      name ||= NAME.test(key) && ![NOT_NAME, TITLE, PERSON, LABEL, MODIFIER].some((x) => x.test(key));
      const cut = key.replace(TAIL, '');
      if (cut === key) break;
      key = cut;
    }
    return { key: key.replace(/[.,]+$/, '').toLowerCase(), name, sure: name && NAME.test(raw) && !UNSURE.test(raw) };
  });
}
/** 누구·무엇인지 알 수 있는 낱말: 한글 두 글자·영문 세 글자·숫자 세 자리부터 (줄 번호 "3"·"남"·"kr" 은 아니다) */
const telling = ({ key }: Word) => !LABEL.test(key) && (/^[가-힣]{2,}$/.test(key) || /^[a-z]{3,}$/.test(key) || key.replace(/\D/g, '').length >= 3);

/** 값 바로 뒤의 괄호: "010-●●●●-5678(이나래)" */
const TAG = /^\s?\([^()\n]{2,60}\)/;
/** 그 자리의 줄: 앞뒤 낱말(가까운 것부터), 같은 줄에 같은 꼴이 앞에(prev: 그 끝 자리, 없으면 -1)·뒤에(more) 또 있는가 */
interface Around { before: Word[]; after: Word[]; prev: number; more: boolean }
function around(text: string, start: number, mask: string): Around {
  const left = text.slice(Math.max(0, start - REACH), start);
  let from = 0;
  for (const m of left.matchAll(ROW)) from = m.index + m[0].length;
  const same = left.lastIndexOf(mask);
  const prev = same >= from ? start - left.length + same + mask.length : -1;
  // 앞의 같은 꼴 바로 뒤 괄호는 그 값의 것이고("●●●(이나래), ●●●(김가온)"), 글자 수로 자른 첫머리의 반쪽 낱말·꼬리표는 뺀다
  const near = prev >= 0 ? text.slice(prev, start).replace(TAG, '') : from || start <= REACH ? left.slice(from) : left.replace(/^[^\s<>|]*[>|]?/, '');
  const right = text.slice(start + mask.length, start + mask.length + REACH).split(ROW, 1)[0];
  const next = right.indexOf(mask);
  return { before: words(near).reverse(), after: words(next < 0 ? right : right.slice(0, next)), prev, more: next >= 0 };
}

/** 그 줄 위의 줄들(가까운 것부터)과 제목 줄의 낱말: "### 이나래⏎- 부서: 총무과⏎- 전화: 010-●●●●-5678". 같은 꼴이 또 있는 줄과, 이름이 나온 뒤의 빈 줄에서 멈춘다 */
interface Above { side: Word[]; head: Word[] }
function above(text: string, start: number, mask: string): Above {
  const at = text.lastIndexOf('\n', start - 1);
  const level = (l: string) => { const m = /^([\s>]*)([-*+•·ㅇ○▪](?=\s)|\d+[.)]|#)?/.exec(l)!; return { depth: m[1].length, mark: m[2]?.replace(/\d+[.)]/, '1') ?? '' }; };
  const me = level(text.slice(at + 1, start));
  const side: Word[] = [];
  for (const l of at < 0 ? [] : text.slice(Math.max(0, at - 3 * REACH), at).split('\n').reverse().slice(0, 20)) {
    if (!l.trim()) { if (side.some((w) => w.name)) break; continue; }
    if (l.includes(mask)) break;
    const { depth, mark } = level(l);
    if (mark === '#' || depth < me.depth || (depth === me.depth && mark !== me.mark)) return { side, head: words(l) };
    side.push(...words(l));
  }
  return { side, head: [] };
}

const joined = (ws: Word[]) => ws.map((w) => w.key).join(' ');
/** 줄의 앞 낱말(과 뒤 낱말)이 모두 같은지 보는 열쇠 */
function lineKeys(a: Around): string[] {
  const before = a.before.slice(0, DEPTH);
  const after = a.after.slice(0, DEPTH);
  const line = `${joined(before)}\u0001${a.prev >= 0}\u0001${a.more}`;
  const full = `${line}\u0001${joined(after.slice(0, 3))}`;
  return before.some(telling) ? [line, full] : after.some(telling) ? [full] : [];
}
/** 이름 없는 줄이 앞줄들까지 같은지 보는 열쇠 */
const blockKeys = (a: Around, up: Above): string[] => ([...up.side, ...up.head].some(telling) ? [`${joined(a.before)}\u0002${joined(up.side)}\u0002${joined(up.head)}`] : []);

export interface Near {
  /** 이 꼴의 원래 값들 (사용자가 가려 둔 자리는 가린 꼴 그대로) */
  values: Set<string>;
  /** 줄(이름 없는 줄은 앞줄까지)이 같을 때의 값. 같은 줄이 두 값에서 나오면 null */
  exact: Map<string, string | null>;
  /** 낱말 → 그 낱말과 한 줄에 있던(이름 없는 줄이면 앞줄의 이름·제목이던) 값들 */
  owner: Map<string, Set<string>>;
  /** 하나만으로 값을 정해도 되는 낱말들: 값에서 가장 가까운, 그 값에만 있는 낱말과 이름, 제목 줄의 낱말 */
  core: Set<string>;
  /** 표 머리 줄의 낱말: 답이 이름표로 적는다("- 소유자 주소: …") */
  heads: Set<string>;
}

/** 표의 자리와 머리 줄의 낱말 (HTML 표와 | 표, 앞에서부터) */
interface Table { from: number; to: number; heads: Word[] }
function tablesOf(text: string): Table[] {
  const out: Table[] = [];
  const add = (from: number, first: number, to: number) => out.push({ from: first, to, heads: words(text.slice(from, first)).filter((w) => telling(w) && !w.sure) });
  for (let i = text.indexOf('<table'); i >= 0;) {
    const to = text.indexOf('</table>', i);
    if (to < 0) break;
    const first = text.slice(i, to).indexOf('</tr>');
    add(i, first < 0 ? to : i + first, to);
    i = text.indexOf('<table', to);
  }
  for (const m of text.matchAll(/(?<=^|\n)\|[^\n]*(?:\n\|[^\n]*)+/g)) add(m.index, text.indexOf('\n', m.index), m.index + m[0].length);
  return out.sort((a, b) => a.from - b.from);
}

export interface Place { text: string; start: number; value: string }
/** 꼴마다 나온 자리들(보낸 글과 그 자리의 원래 값)로 견줄 열쇠를 만든다 */
export function nearOf(lists: Map<string, Place[]>): Map<string, Near> {
  const tables = new Map<string, Table[]>();
  const headsAt = (p: Place): Word[] => {
    if (!tables.has(p.text)) tables.set(p.text, tablesOf(p.text));
    const all = tables.get(p.text)!;
    let lo = 0;
    for (let hi = all.length; lo < hi;) { const mid = (lo + hi) >> 1; if (all[mid].to <= p.start) lo = mid + 1; else hi = mid; }
    const t = all[lo];
    return t && t.from <= p.start ? t.heads : [];
  };
  return new Map([...lists].map(([mask, places]) => [mask, nearOne(mask, places, headsAt)]));
}

function nearOne(mask: string, places: Place[], headsAt: (p: Place) => Word[]): Near {
  const near: Near = { values: new Set(places.map((p) => p.value)), exact: new Map(), owner: new Map(), core: new Set(), heads: new Set() };
  for (const p of places) for (const w of headsAt(p)) near.heads.add(w.key);
  const link = (w: Word, value: string) => { const own = near.owner.get(w.key); if (own) own.add(value); else near.owner.set(w.key, new Set([value])); };
  const seen = places.map((p) => ({ p, a: around(p.text, p.start, mask) }));
  // 한 줄에 같은 꼴이 여럿이면 사이의 낱말이 앞 값의 것인지 뒤 값의 것인지 모른다("자양로 117 김가온, 구의로 118 이나래")
  for (const { p, a } of seen) for (const w of [...a.before, ...a.after]) if (telling(w)) { if (a.prev >= 0 || a.more) near.owner.set(w.key, near.values); else link(w, p.value); }
  for (const { p, a } of seen) {
    const line = [...a.before, ...a.after];
    const keys = lineKeys(a);
    if (a.prev < 0 && !a.more && !named(near, line)) {
      const up = above(p.text, p.start, mask);
      keys.push(...blockKeys(a, up));
      for (const w of [...up.side.filter((x) => x.name), ...up.head.filter(telling)]) { link(w, p.value); near.core.add(w.key); }
    }
    for (const k of keys) near.exact.set(k, near.exact.has(k) && near.exact.get(k) !== p.value ? null : p.value);
  }
  for (const { a } of seen) {
    const own = [...a.before, ...a.after].filter((w) => telling(w) && !TITLE.test(w.key) && near.owner.get(w.key)!.size === 1);
    for (const w of [own[0], own.find((x) => x.name)]) if (w) near.core.add(w.key);
  }
  return near;
}
/** 줄에 사람 이름으로 보이는 낱말이 있는가 (표 머리의 낱말과 모든 값의 줄에 나오는 낱말은 이름표다) */
const named = (near: Near, line: Word[]) => line.some((w) => w.name && !near.heads.has(w.key) && near.owner.get(w.key)?.size !== near.values.size);

/** 답의 값 하나만 떼어 되돌릴 때 함께 볼 글 (JSON 답의 다른 칸, 표의 다른 칸). 값만 보면 누구의 것인지 모른다 */
export interface Beside { before: string; after: string; /** 칸 이름의 낱말: 보낸 글에 없어도 모르는 사람의 이름으로 보지 않는다 */ labels?: Set<string> }
const oneLine = (v: string) => v.replace(/\s+/g, ' ').slice(0, 80);
/** 이름표 붙은 값들 가운데 i 번째: 다른 값을 "이름표: 값" 줄로 앞에 둔다. 바로 앞 값이 가장 가깝고, 이름 칸이 뒤에 있는 서식도 있어 뒤 값은 맨 위에 둔다 */
export function besideCells(cells: Array<[label: string, value: string]>, i: number): Beside {
  const others = [...cells.slice(i + 1, i + 10), ...cells.slice(Math.max(0, i - 10), i)];
  return {
    before: `${others.filter(([, v]) => v.trim()).map(([k, v]) => `${k}: ${oneLine(v)}\n`).join('')}${cells[i][0]}: `,
    after: '',
    labels: new Set([...others, cells[i]].flatMap(([k]) => words(k).map((w) => w.key))),
  };
}
/** 표로 온 값들 가운데 r 줄 c 칸: 같은 줄의 다른 칸은 앞뒤에, 윗줄은 앞에 둔다 */
export function besideRows(rows: string[][], r: number, c: number): Beside {
  const row = (cells: string[]) => cells.map(oneLine).join(' | ');
  return {
    before: `${rows.slice(Math.max(0, r - 10), r).map((x) => `${row(x)}\n`).join('')}${rows[r].slice(0, c).map((x) => `${oneLine(x)} | `).join('')}`,
    after: rows[r].slice(c + 1).map((x) => ` | ${oneLine(x)}`).join(''),
  };
}

/** 답의 그 자리에 들어갈 값 (정할 수 없으면 undefined). lost: 앞에서 정하지 못한 같은 꼴의 끝 자리 */
export function pickNear(near: Near, text: string, start: number, mask: string, lost: number, labels?: Set<string>): string | undefined {
  const a = around(text, start, mask);
  const alone = !named(near, [...a.before, ...a.after].filter((w) => !labels?.has(w.key)));
  let kept: Above | undefined;
  const up = () => (kept ??= above(text, start, mask));
  /** 다른 값의 낱말이다 */
  const clash = (v: string, ws: Word[]) => ws.some((w) => near.owner.get(w.key)?.has(v) === false);
  /** 이름 없는 줄은 여러 사람의 묶음에 똑같이 나온다("- 담당자 전화: …"): 앞줄의 이름이나 제목이 다른 값의 것인지 본다 */
  const others = () => (alone ? [...up().side.filter((w) => w.name), ...up().head] : []);
  for (const k of lineKeys(a)) {
    const v = near.exact.get(k);
    if (v) return a.before.some((w) => w.sure) || !clash(v, [...a.after.filter((w) => w.name), ...others()]) ? v : undefined;
  }
  if (alone) for (const k of blockKeys(a, up())) { const v = near.exact.get(k); if (v) return v; }
  // 같은 줄 앞쪽의 같은 꼴을 정하지 못했으면 사이의 낱말이 그 값의 것일 수 있다("●●● ●●● 김가온, ●●● ●●● 이나래")
  if (a.prev >= 0 && a.prev === lost) return undefined;
  let left = near.values;
  /** 하나만으로 값을 정해도 되는 낱말이 나왔다 */
  let sure = false;
  /** 그 낱말이 사람 이름이다: 더 먼 낱말은 보지 않는다 */
  let who = false;
  /** 모르는 이름이나, 값을 정하기 전에 모르는 낱말이 나왔다: 사람 이름으로만 정한다("세무과의 다른 번호는"과 "이나래의 바뀐 번호는") */
  let vague = false;
  /** 가까운 낱말부터 후보를 좁힌다. false: 정할 수 없다(다른 값의 낱말이 섞였거나, 정하기 전에 모르는 이름이 나왔다) */
  const see = (list: Word[], far = false): boolean => {
    for (const [i, w] of list.entries()) {
      if (who) break;
      if (!telling(w)) continue;
      const own = near.owner.get(w.key);
      if (!own) {
        if (TITLE.test(w.key) || PERSON.test(w.key) || near.heads.has(w.key) || labels?.has(w.key)) continue;
        const other = w.name || OTHER.test(w.key);
        if (other && left.size > 1) return false;
        // 앞줄의 모르는 낱말은 그 줄의 것이다
        vague ||= other || (!far && left.size > 1);
        continue;
      }
      left = new Set([...(own.size < left.size ? own : left)].filter((v) => own.has(v) && left.has(v)));
      if (!left.size) return false;
      if (own.size > 1 || TITLE.test(w.key)) continue;
      sure ||= w.sure || near.core.has(w.key);
      who = w.sure;
      // 바로 이어 적은 이름이 또 있으면 두 사람을 함께 말한 것이다("김가온·이나래의 주소")
      const next = who && list.slice(i + 1).find((x) => telling(x) && !TITLE.test(x.key));
      if (next && (near.owner.has(next.key) ? next.name && clash([...left][0], [next]) : next.sure)) return false;
    }
    return true;
  };
  if (!see(a.before)) return undefined;
  const tag = words(TAG.exec(text.slice(start + mask.length, start + mask.length + 64))?.[0] ?? '');
  if (who) return clash([...left][0], tag.filter((w) => w.name)) ? undefined : [...left][0];
  const rest = a.more || a.prev >= 0 ? tag : a.after;
  // 앞 낱말로 정해졌으면 뒤 낱말은 다음 말의 것이다: 다른 사람의 이름만 본다
  if (left.size === 1 && sure ? clash([...left][0], rest.filter((w) => w.name)) : !see(rest)) return undefined;
  if (!who && alone && (left.size > 1 || !sure) && !(see(up().side, true) && see(up().head, true))) return undefined;
  if (left.size > 1 || !sure || (!who && vague)) return undefined;
  const [value] = left;
  return who || !clash(value, others()) ? value : undefined;
}
