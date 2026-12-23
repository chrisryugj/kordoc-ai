/** 무작위 구역 XML (씨앗마다 늘 같은 글): HWPX 낱말(문단·run·글·표·컨트롤·쪽 설정)에 드문 XML 꼴을 섞는다.
 *  속성 값 안의 `>`·`/>`·`pageBreak=` 꼴 글, 작은따옴표 속성, = 둘레 빈칸, 주석·CDATA·처리 지시(안에 태그 꼴 글), 빈 요소,
 *  같은 이름공간의 다른 접두사, 요소에서 새로 선언한 이름공간, 참조(`&amp;lt;`·`&#49;`), 빈칸이 낀 닫는 태그, 뿌리 앞뒤의 주석 */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export const ROOT_OPEN = '<hs:sec xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hq="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core">';

export function genSection(seed: number, opts: { odd?: number } = {}): string {
  const r = rng(seed);
  const pick = <T,>(a: T[]): T => a[Math.floor(r() * a.length)];
  const chance = (p: number) => r() < p;
  const odd = opts.odd ?? 0.15; // 드문 꼴이 나올 확률
  const ws = () => (chance(odd) ? pick([' ', '\n', '\t', '  ', '\r\n']) : '');
  const text = () => {
    const parts = ['글', '값 1', 'a>b', '&amp;', '&lt;hp:p&gt;', '&amp;lt;', '&#49;', '&#x31;', '&gt;', '&quot;', "&apos;", ' ', '\n', '가나다 라마', ']] >', '/>', '">'];
    let s = '';
    for (let i = 0, n = 1 + Math.floor(r() * 3); i < n; i++) s += pick(parts);
    return s;
  };
  const attrVal = () => pick(['0', '1', 'x', '', 'a b', 'a>b', '/>', 'x/', '&lt;p&gt;', '&amp;', "it's", '&lt;/hp:p>', '<!-- x -->'.replace(/</g, '&lt;'), 'pageBreak=1', ' pageBreak=', '&#49;', 'x pageBreak="1" y']);
  const attr = (name: string, val?: string) => {
    const v = val ?? attrVal();
    const eq = chance(odd) ? pick([' = ', '= ', ' =', '\n=']) : '=';
    if (chance(odd) && !v.includes("'")) return `${name}${eq}'${v.replace(/"/g, '"')}'`;
    return `${name}${eq}"${v.replace(/"/g, '&quot;')}"`;
  };
  const attrs = (list: string[]) => {
    let s = '';
    for (const a of list) s += (chance(odd) ? pick(['\n', '  ', '\t']) : ' ') + a;
    return s + (chance(odd) ? pick([' ', '\n']) : '');
  };
  const randAttrs = () => { const out: string[] = []; const names = ['a', 'b', 'name', 'hp:x', 'note']; for (const n of names) if (chance(0.25)) out.push(attr(n)); return out; };
  const el = (name: string, alist: string[], inner: string) => {
    if (inner === '' && chance(0.6)) return `<${name}${attrs(alist)}/>`;
    return `<${name}${attrs(alist)}>${inner}</${name}${ws()}>`;
  };
  const noise = () => {
    if (!chance(odd)) return '';
    return pick([
      '<!-- <hp:p pageBreak="1"> -->', '<!-- </hp:run> -->', '<!---->', '<!-- a > b -->',
      '<![CDATA[<hp:p></hp:t>]]>', '<![CDATA[]]>', '<![CDATA[ ]] > ]]>',
      '<?hwpx a="</hp:p>"?>', '<?pi <hp:secPr> ?>', ' ', '\n',
    ]);
  };
  const pfx = () => (chance(odd / 2) ? 'hq' : 'hp');
  const lineseg = () => (chance(0.5) ? `<hp:linesegarray>${chance(0.7) ? '<hp:lineseg textpos="0" vertpos="0"/>' : ''}${noise()}</hp:linesegarray>` : '');
  const t = () => {
    let inner = '';
    for (let i = 0, n = Math.floor(r() * 3); i < n; i++) inner += chance(0.75) ? text() : pick(['<hp:tab width="1"/>', '<hp:lineBreak/>', '<hp:fwSpace/>', noise()]);
    return el('hp:t', [], inner);
  };
  const ctrl = (depth: number): string => {
    const kind = pick(['colPr', 'header', 'footer', 'pageNum', 'field', 'autoNum', 'empty']);
    let inner = '';
    if (kind === 'colPr') inner = `${noise()}<hp:colPr id="" type="NEWSPAPER" colCount="${pick(['1', '2'])}"/>`;
    else if (kind === 'header' || kind === 'footer') inner = `<hp:${kind}${attrs([attr('id', '1'), ...(chance(0.6) ? [attr('applyPageType', pick(['BOTH', 'ODD', 'EVEN']))] : [])])}><hp:subList>${para(depth + 1, false)}</hp:subList></hp:${kind}>`;
    else if (kind === 'pageNum') inner = '<hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT"/>';
    else if (kind === 'field') inner = `<hp:fieldBegin id="1" type="CLICK_HERE"><hp:parameters cnt="1"><hp:stringParam name="Command">${text()}</hp:stringParam></hp:parameters></hp:fieldBegin>`;
    else if (kind === 'autoNum') inner = '<hp:autoNum num="1" numType="PAGE"/>';
    return el('hp:ctrl', [], inner + noise());
  };
  const secPr = () => `<hp:secPr${attrs([attr('id', ''), attr('textDirection', 'HORIZONTAL')])}><hp:pagePr landscape="WIDELY" width="59528" height="84188"><hp:margin header="4252" footer="4252" left="8504" right="8504" top="5669" bottom="4252"/></hp:pagePr>${chance(0.3) ? '<hp:masterPage idRef="masterpage0"/>' : ''}${noise()}</hp:secPr>`;
  const tbl = (depth: number): string => {
    const rows = 1 + Math.floor(r() * 3);
    const cols = 1 + Math.floor(r() * 2);
    let inner = noise();
    for (let i = 0; i < rows; i++) {
      let tr = '';
      for (let j = 0; j < cols; j++) {
        let sub = '';
        for (let k = 0, n = 1 + Math.floor(r() * 2); k < n; k++) sub += para(depth + 1, false);
        tr += `<hp:tc${attrs([attr('borderFillIDRef', pick(['1', '2', '3'])), ...randAttrs()])}><hp:subList>${sub}${noise()}</hp:subList><hp:cellAddr${attrs([attr('colAddr', String(j)), attr('rowAddr', String(i))])}/>${noise()}</hp:tc>`;
      }
      inner += `<hp:tr>${tr}</hp:tr>${noise()}`;
    }
    return `<hp:tbl${attrs([attr('id', '1'), attr('rowCnt', String(rows)), attr('colCnt', String(cols)), ...randAttrs()])}>${inner}</hp:tbl${ws()}>`;
  };
  const rect = (depth: number): string => `<hp:rect id="1"><hp:drawText><hp:subList>${para(depth + 1, false)}</hp:subList></hp:drawText></hp:rect>`;
  const nsEl = () => pick([
    '<hp:run xmlns:k="urn:k" charPrIDRef="0"><k:a k:b="1"><hp:t>이름공간</hp:t></k:a></hp:run>',
    '<hp:run charPrIDRef="0"><x xmlns="urn:d"><y/><hp:t>기본</hp:t></x></hp:run>',
    '<hp:run charPrIDRef="0"><hp:t xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">다시 선언</hp:t></hp:run>',
    '<hp:run charPrIDRef="0"><z:q xmlns:z="urn:z"/><hp:t>뒤</hp:t></hp:run>',
  ]);
  function run(depth: number, first: boolean): string {
    let inner = '';
    if (first) inner += secPr() + (chance(0.8) ? `<hp:ctrl><hp:colPr id="" type="NEWSPAPER" colCount="1"/></hp:ctrl>` : '');
    for (let i = 0, n = Math.floor(r() * 4); i < n; i++) {
      const x = r();
      if (x < 0.45) inner += t();
      else if (x < 0.6 && depth < 3) inner += tbl(depth);
      else if (x < 0.8) inner += ctrl(depth);
      else if (x < 0.85 && depth < 3) inner += rect(depth);
      else if (x < 0.9 && depth === 0 && chance(0.3)) inner += secPr();
      else inner += noise();
    }
    const p = pfx();
    return `<${p}:run${attrs([attr('charPrIDRef', pick(['0', '1', '7'])), ...randAttrs()])}>${inner}</${p}:run${ws()}>`;
  }
  function para(depth: number, top: boolean, first = false): string {
    let inner = noise();
    const n = (first ? 1 : 0) + Math.floor(r() * 3);
    for (let i = 0; i < n; i++) inner += (chance(odd / 3) ? nsEl() : run(depth, first && i === 0)) + noise();
    inner += lineseg();
    const pb = top && chance(0.35) ? pick(['1', '1', '1', '&#49;', '&#x31;', '0', '2']) : '0';
    const list = [attr('id', '0'), attr('paraPrIDRef', pick(['0', '1', '2'])), ...(chance(0.9) ? [attr('pageBreak', pb)] : []), ...randAttrs()];
    if (chance(0.3)) list.reverse();
    const p = top ? pfx() : 'hp';
    if (!inner && chance(0.3)) return `<${p}:p${attrs(list)}/>`;
    return `<${p}:p${attrs(list)}>${inner}</${p}:p${ws()}>`;
  }
  let body = '';
  const paras = 2 + Math.floor(r() * 8);
  for (let i = 0; i < paras; i++) {
    body += para(0, true, i === 0);
    // 뿌리 바로 아래의 문단 아닌 것(빈칸·주석·다른 요소)
    if (chance(odd / 2)) body += pick(['\n', ' ', '<!-- 사이 -->', '<hp:other a="1"/>', '<hs:x><hp:p pageBreak="1"/></hs:x>']);
  }
  const prolog = pick(['<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>', '<?xml version="1.0" encoding="UTF-8"?>\n', '', '<?xml version="1.0"?><!-- 머리 <hs:sec> -->']);
  const tail = chance(odd / 2) ? pick(['\n', '<!-- 꼬리 -->', '\n<!-- </hs:sec> -->\n']) : '';
  return `${prolog}${ROOT_OPEN}${body}</hs:sec>${tail}`;
}
