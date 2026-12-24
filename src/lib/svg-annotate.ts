/**
 * 쪽 SVG 라벨 어노테이션 — 필드 포커스 ↔ 미리보기 하이라이트/역방향 점프용.
 *
 * 쪽 SVG 의 <text> 는 글자 하나(rhwp)이거나 글 조각(kordoc, textLength 로 폭 고정)이라 라벨 문자열이 한 덩어리로 있지 않을 수 있다.
 * 글자마다 자리(조각은 폭을 글자 수로 나눠)를 잡고, 같은 y(±1)에서 x 오름차순으로 라벨 문자 시퀀스를 찾아
 * 그 글자가 든 <text> 요소에 data-kd-label 속성을 붙인다 (조각은 통째로).
 * kordoc 조각 가운데 폭이 다른 글자가 섞인 것은 x 가 글자 가운데의 목록이고(4.26.11~), 장평을 배율로 건 조각은 자리가 제 matrix 안에 있다.
 */

const TEXT_RE = /<text ([^>]*?)>([^<]+)<\/text>/g;
const X_RE = /\bx="([\d.]+(?: [\d.]+)*)"/;
const Y_RE = /\by="([\d.]+)"/;
const FS_RE = /\bfont-size="([\d.]+)"/;
const TL_RE = /\btextLength="([\d.]+)"/;
const MATRIX_RE = /\btransform="matrix\(([\d.]+) 0 0 1 (-?[\d.]+) (-?[\d.]+)\)"/;
/** 한글·한자·전각은 글자 크기만큼, 나머지는 절반쯤 */
const wide = (c: string) => (c.codePointAt(0) ?? 0) >= 0x1100;

interface TextEl {
  /** 원본 SVG 문자열 내 시작/끝 오프셋 */
  start: number;
  end: number;
  attrs: string;
  body: string;
}

interface CharEl {
  /** 이 글자가 든 <text> 요소 (els 순번) */
  el: number;
  ch: string;
  x: number;
  y: number;
  /** 글자 폭(조각은 textLength 를 글자 수로 나눈 값, x 목록이면 글자 종류로 어림한 값)·글자 크기 */
  w: number;
  fs: number;
}

const ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const unescapeXml = (t: string) => t.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (m, e: string) =>
  e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITY[e.toLowerCase()] ?? m);

let lastEls: TextEl[] = [];

function collectChars(svg: string): CharEl[] {
  const chars: CharEl[] = [];
  const els: TextEl[] = [];
  TEXT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TEXT_RE.exec(svg)) !== null) {
    const x = X_RE.exec(m[1]);
    const y = Y_RE.exec(m[1]);
    if (!x || !y) continue;
    const el = els.push({ start: m.index, end: TEXT_RE.lastIndex, attrs: m[1], body: m[2] }) - 1;
    const text = [...unescapeXml(m[2])];
    const fs = parseFloat(FS_RE.exec(m[1])?.[1] ?? "10");
    const tl = TL_RE.exec(m[1]);
    const [, sx, dx, dy] = (MATRIX_RE.exec(m[1]) ?? ["", "1", "0", "0"]).map(Number);
    const xs = x[1].split(" ").map(Number);
    const each = tl ? parseFloat(tl[1]) / text.length : fs * 0.9;
    text.forEach((ch, k) => {
      if (!ch.trim()) return;
      const w = xs.length > 1 ? fs * (wide(ch) ? 1 : 0.55) : each;
      const left = xs.length > 1 ? (xs[k] ?? xs[xs.length - 1]) - w / 2 : xs[0] + k * each;
      chars.push({ el, ch, x: dx + left * sx, y: dy + parseFloat(y[1]), w: w * sx, fs });
    });
  }
  lastEls = els;
  return chars;
}

/** 태그된 글자가 든 <text> 요소에 속성을 넣은 SVG 반환 (뒤에서부터 치환해 오프셋 보존, 요소마다 처음 붙은 속성 하나) */
function injectAttrs(svg: string, chars: CharEl[], tagged: Map<number, string>): string {
  if (tagged.size === 0) return svg;
  const els = lastEls;
  const byEl = new Map<number, string>();
  for (const [idx, attr] of [...tagged].sort((a, b) => a[0] - b[0])) if (!byEl.has(chars[idx].el)) byEl.set(chars[idx].el, attr);
  let out = svg;
  for (const el of [...byEl.keys()].sort((a, b) => b - a)) {
    const e = els[el];
    out = out.slice(0, e.start) + `<text ${byEl.get(el)!} ${e.attrs}>${e.body}</text>` + out.slice(e.end);
  }
  return out;
}

/** 라벨 문자 시퀀스를 찾아 data-kd-label 부착한 SVG 반환 */
export function annotateLabels(svg: string, labels: string[]): string {
  return annotateSequences(svg, labels.map((l) => ({ text: l, key: l })), "data-kd-label");
}

/** 채운 값의 문자 시퀀스에 data-kd-value="라벨" 부착 — 값이 들어간 칸을 미리보기에서 짚을 때 */
export function annotateValues(svg: string, items: Array<{ label: string; value: string }>): string {
  const chars = collectChars(svg);
  // 같은 줄에서 바로 붙어 이어지는 글자인가 (앞 글자 끝 ≈ 뒤 글자 시작)
  const glued = (a?: CharEl, b?: CharEl) => !!a && !!b && Math.abs(a.y - b.y) <= 1 && b.x > a.x && b.x - (a.x + a.w) < a.w * 0.6;
  const occurrences = (text: string): number[][] => {
    const seq = [...text.replace(/\s/g, "")];
    const out: number[][] = [];
    if (!seq.length) return out;
    for (let i = 0; i < chars.length; i++) {
      if (chars[i].ch !== seq[0]) continue;
      const hit = [i];
      for (let k = 1; k < seq.length; k++) {
        const prev = chars[i + k - 1], next = chars[i + k];
        if (!next || next.ch !== seq[k] || Math.abs(next.y - prev.y) > 1 || next.x <= prev.x) break;
        hit.push(i + k);
      }
      if (hit.length === seq.length) { out.push(hit); i += seq.length - 1; }
    }
    return out;
  };
  // 값마다 한 곳만: 앞뒤 글자와 붙지 않고 홀로 선 곳(칸에 든 값)을 먼저, 같은 값의 칸이 여럿이면 문서 차례로 하나씩 나눈다.
  // 전엔 값이 나오는 곳마다 앞 칸 이름을 붙여 "홍길동"이 신청인·수령인 둘 다 신청인으로 표시되고, "1" 이 "1. 신청 내용" 까지 잡았다
  const tagged = new Map<number, string>();
  const groups = new Map<string, string[]>();
  for (const it of items) {
    const key = it.value.replace(/\s/g, "");
    if (key) groups.set(key, [...(groups.get(key) ?? []), it.label]);
  }
  for (const [text, labels] of groups) {
    const occ = occurrences(text).filter((h) => !h.some((i) => tagged.has(i)));
    const alone = occ.filter((h) => !glued(chars[h[0] - 1], chars[h[0]]) && !glued(chars[h[h.length - 1]], chars[h[h.length - 1] + 1]));
    const pool = alone.length ? alone : occ;
    labels.forEach((label, k) => { for (const i of pool[k] ?? []) tagged.set(i, `data-kd-value="${escapeAttr(label)}"`); });
  }
  return injectAttrs(svg, chars, tagged);
}

/** 같은 줄(y±1)에서 x 가 늘어나는 글자 시퀀스를 찾아 attr="key" 부착 (문서에 여러 번 나오면 모두) */
function annotateSequences(svg: string, items: Array<{ text: string; key: string }>, attr: string): string {
  const chars = collectChars(svg);

  // 항목별 매칭 — 문서 순서상 인접 + 같은 y + x 증가
  const tagged = new Map<number, string>(); // char index → 속성
  for (const item of items) {
    const seq = [...item.text.replace(/\s/g, "")];
    if (seq.length === 0) continue;
    for (let i = 0; i < chars.length; i++) {
      if (chars[i].ch !== seq[0]) continue;
      let ok = true;
      let prev = chars[i];
      const hit = [i];
      for (let k = 1; k < seq.length; k++) {
        const next = chars[i + k];
        if (!next || next.ch !== seq[k] || Math.abs(next.y - prev.y) > 1 || next.x <= prev.x) {
          ok = false;
          break;
        }
        hit.push(i + k);
        prev = next;
      }
      if (ok) {
        for (const idx of hit) {
          if (!tagged.has(idx)) tagged.set(idx, `${attr}="${escapeAttr(item.key)}"`);
        }
        // 같은 글이 문서에 여러 번 나올 수 있으므로 계속 스캔
        i += seq.length - 1;
      }
    }
  }

  return injectAttrs(svg, chars, tagged);
}

// ── 블록 단위 어노테이션 (Phase C 클릭-편집) ──

/** 편집 가능 단위 — 문단/헤딩 블록 또는 표 셀 */
export interface BlockAnnotation {
  /** session.blocks 기준 블록 인덱스 */
  block: number;
  /** 표 셀이면 격자 좌표 */
  cell?: { row: number; col: number };
  /** 매칭할 평문 텍스트 */
  text: string;
  /** capability 잠금 여부 — data-kd-locked로 부착 */
  locked: boolean;
}

/**
 * 블록/셀 텍스트 시퀀스를 찾아 data-kd-block(-cell/-locked) 부착.
 *
 * 라벨 매칭과 달리 여러 줄 문단을 허용한다: 다음 문자는 같은 줄(y±1, x 증가)
 * 또는 다음 줄(y 증가)에 올 수 있다. 같은 텍스트가 여러 블록에 있으면
 * 문서 순서대로 첫 미점유 시퀀스를 소비한다 (블록 인덱스 순 처리).
 * 긴 텍스트부터 처리해 짧은 항목이 긴 블록의 접두를 가로채는 것을 막는다.
 */
export function annotateBlocks(svg: string, items: BlockAnnotation[]): string {
  const chars = collectChars(svg);
  const tagged = new Map<number, string>();
  const taken = new Set<number>();

  const sorted = [...items].sort((a, b) =>
    b.text.replace(/\s/g, "").length - a.text.replace(/\s/g, "").length || a.block - b.block);

  for (const item of sorted) {
    const seq = [...item.text.replace(/\s/g, "")];
    if (seq.length === 0) continue;
    const attr = `data-kd-block="${item.block}"`
      + (item.cell ? ` data-kd-cell="${item.cell.row},${item.cell.col}"` : "")
      + (item.locked ? ` data-kd-locked="1"` : "");

    for (let i = 0; i < chars.length; i++) {
      if (taken.has(i) || chars[i].ch !== seq[0]) continue;
      let ok = true;
      let prev = chars[i];
      const hit = [i];
      for (let k = 1; k < seq.length; k++) {
        const next = chars[i + k];
        const sameLine = next && Math.abs(next.y - prev.y) <= 1 && next.x > prev.x;
        const nextLine = next && next.y > prev.y + 1;
        if (!next || taken.has(i + k) || next.ch !== seq[k] || (!sameLine && !nextLine)) {
          ok = false;
          break;
        }
        hit.push(i + k);
        prev = next;
      }
      if (ok) {
        for (const idx of hit) {
          taken.add(idx);
          tagged.set(idx, attr);
        }
        // 고칠 수 있는 단위는 첫 조각 하나를 키보드 자리로: Tab 으로 가서 Enter·Space 로 연다 (조각마다 달면 한 문단에 Tab 이 여러 번 선다)
        if (!item.locked) tagged.set(hit[0], `${attr} tabindex="0" role="button" aria-label="${escapeAttr(blockName(item))}"`);
        break; // 항목당 한 시퀀스만 — 같은 텍스트의 다음 블록이 다음 occurrence를 소비
      }
    }
  }

  return injectAttrs(svg, chars, tagged);
}

/** 키보드 자리의 이름: 무엇을 고치는지와 글 앞부분 (화면 읽기 프로그램이 읽는다) */
function blockName(item: BlockAnnotation): string {
  const text = item.text.replace(/\s+/g, " ").trim();
  const what = item.cell ? `표 칸 ${item.cell.row + 1}행 ${item.cell.col + 1}열` : "문단";
  return `${what} 고치기: ${text.length > 40 ? `${text.slice(0, 40)}…` : text}`;
}

/** 글을 찾아 그 글 뒤에 밝은 상자를 깐 SVG (점검 지적을 미리보기에서 보일 때). 못 찾으면 앞부분(20·10·6자)으로 다시 찾고, 그래도 없으면 그대로.
 *  줄이 바뀌어도 이어 찾는다(같은 줄은 x 가 늘고 다음 줄은 y 가 는다). 상자는 글자가 든 <text> 바로 앞에 넣어 같은 묶음(<g transform>)의 좌표를 쓴다 */
export function markText(svg: string, text: string): string {
  const whole = [...text.replace(/[\s…"“”]/g, "")];
  if (!whole.length) return svg;
  const chars = collectChars(svg);
  const els = lastEls;
  for (const n of [whole.length, 20, 10, 6]) {
    if (n > whole.length) continue;
    const hit = findRun(chars, whole.slice(0, n));
    if (!hit) continue;
    // 글자가 든 <text> 마다 상자 하나 (그 안의 첫 글자부터 끝 글자까지)
    const boxes = new Map<number, { x0: number; x1: number; y: number; fs: number }>();
    for (const c of hit.map((i) => chars[i])) {
      const b = boxes.get(c.el);
      if (b) { b.x0 = Math.min(b.x0, c.x); b.x1 = Math.max(b.x1, c.x + c.w); }
      else boxes.set(c.el, { x0: c.x, x1: c.x + c.w, y: c.y, fs: c.fs });
    }
    let out = svg;
    for (const el of [...boxes.keys()].sort((a, b) => b - a)) {
      const b = boxes.get(el)!;
      const r = (v: number) => Math.round(v * 100) / 100;
      const rect = `<rect data-kd-mark="1" x="${r(b.x0 - 1)}" y="${r(b.y - b.fs * 0.9)}" width="${r(b.x1 - b.x0 + 2)}" height="${r(b.fs * 1.2)}" rx="1.5" fill="#fde047" fill-opacity="0.65" stroke="#ca8a04" stroke-width="0.6"/>`;
      out = out.slice(0, els[el].start) + rect + out.slice(els[el].start);
    }
    return out;
  }
  return svg;
}

/** 글자 차례로 seq 를 찾는다 — 같은 줄(y±1, x 증가) 또는 다음 줄(y 증가)로 이어질 때. 첫 자리의 글자 번호들 */
function findRun(chars: CharEl[], seq: string[]): number[] | null {
  for (let i = 0; i + seq.length <= chars.length; i++) {
    if (chars[i].ch !== seq[0]) continue;
    const hit = [i];
    for (let k = 1; k < seq.length; k++) {
      const prev = chars[i + k - 1];
      const next = chars[i + k];
      const sameLine = Math.abs(next.y - prev.y) <= 1 && next.x > prev.x;
      if (next.ch !== seq[k] || (!sameLine && !(next.y > prev.y + 1))) break;
      hit.push(i + k);
    }
    if (hit.length === seq.length) return hit;
  }
  return null;
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
