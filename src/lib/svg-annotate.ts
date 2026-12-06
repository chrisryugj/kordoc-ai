/**
 * 쪽 SVG 라벨 어노테이션 — 필드 포커스 ↔ 미리보기 하이라이트/역방향 점프용.
 *
 * 쪽 SVG 의 <text> 는 글자 하나(rhwp)이거나 글 조각(kordoc, textLength 로 폭 고정)이라 라벨 문자열이 한 덩어리로 있지 않을 수 있다.
 * 글자마다 자리(조각은 폭을 글자 수로 나눠)를 잡고, 같은 y(±1)에서 x 오름차순으로 라벨 문자 시퀀스를 찾아
 * 그 글자가 든 <text> 요소에 data-kd-label 속성을 붙인다 (조각은 통째로).
 */

const TEXT_RE = /<text ([^>]*?)>([^<]+)<\/text>/g;
const X_RE = /\bx="([\d.]+)"/;
const Y_RE = /\by="([\d.]+)"/;
const FS_RE = /\bfont-size="([\d.]+)"/;
const TL_RE = /\btextLength="([\d.]+)"/;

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
    const each = tl ? parseFloat(tl[1]) / text.length : fs * 0.9;
    text.forEach((ch, k) => { if (ch.trim()) chars.push({ el, ch, x: parseFloat(x[1]) + k * each, y: parseFloat(y[1]) }); });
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
  return annotateSequences(svg, items.map((i) => ({ text: i.value, key: i.label })), "data-kd-value");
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
        break; // 항목당 한 시퀀스만 — 같은 텍스트의 다음 블록이 다음 occurrence를 소비
      }
    }
  }

  return injectAttrs(svg, chars, tagged);
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
