/** 가리기 — HWP 요약 정보의 작성자, 워드·글 문서(가린 .md) 길의 칸 나눔 번호·사본 이름 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as CFB from 'cfb';
import JSZip from 'jszip';
import { parse } from 'kordoc';
import { call, sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const SUMMARY = '/\u0005HwpSummaryInformation';
let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

/** OLE 속성 묶음 하나(요약 정보)에 글 속성(VT_LPWSTR)만 담은 스트림 */
function summaryStream(props: Record<number, string>): Buffer {
  const values = Object.entries(props).map(([id, s]) => {
    const text = Buffer.from(`${s}\0`, 'utf16le');
    const v = Buffer.alloc(8 + Math.ceil(text.length / 4) * 4);
    v.writeUInt32LE(0x1f, 0);
    v.writeUInt32LE(s.length + 1, 4);
    text.copy(v, 8);
    return { id: Number(id), v };
  });
  const table = 8 + values.length * 8;
  const section = Buffer.alloc(table + values.reduce((n, x) => n + x.v.length, 0));
  section.writeUInt32LE(values.length, 4);
  let at = table;
  values.forEach(({ id, v }, i) => {
    section.writeUInt32LE(id, 8 + i * 8);
    section.writeUInt32LE(at, 12 + i * 8);
    v.copy(section, at);
    at += v.length;
  });
  section.writeUInt32LE(section.length, 0);
  const head = Buffer.alloc(48);
  head.writeUInt16LE(0xfffe, 0);
  head.writeUInt32LE(1, 24);
  Buffer.from('e0859ff2f94f6810ab9108002b27b3d9', 'hex').copy(head, 28);
  head.writeUInt32LE(48, 44);
  return Buffer.concat([head, section]);
}

function summaryProps(path: string): Record<number, string> {
  const e = CFB.find(CFB.read(readFileSync(path), { type: 'buffer' }), SUMMARY);
  const b = Buffer.from(e!.content as Uint8Array);
  const sec = b.readUInt32LE(44);
  const out: Record<number, string> = {};
  for (let i = 0; i < b.readUInt32LE(sec + 4); i++) {
    const off = sec + b.readUInt32LE(sec + 12 + i * 8);
    out[b.readUInt32LE(sec + 8 + i * 8)] = b.subarray(off + 8, off + 8 + b.readUInt32LE(off + 4) * 2).toString('utf16le').replace(/\0+$/, '');
  }
  return out;
}

/** 칸이 [글, n] 이면 가로로 n칸 합친 칸 */
async function docx(path: string, rows: Array<Array<string | [string, number]>>): Promise<void> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  const cell = (c: string | [string, number]) => `<w:tc>${Array.isArray(c) ? `<w:tcPr><w:gridSpan w:val="${c[1]}"/></w:tcPr>` : ''}<w:p><w:r><w:t xml:space="preserve">${Array.isArray(c) ? c[0] : c}</w:t></w:r></w:p></w:tc>`;
  const table = `<w:tbl>${rows.map((r) => `<w:tr>${r.map(cell).join('')}</w:tr>`).join('')}</w:tbl>`;
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>개인정보 수집 동의서</w:t></w:r></w:p>${table}<w:sectPr/></w:body></w:document>`);
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }));
}

describe('redact: 다른 길', () => {
  it('HWP 가린 사본: 이름을 가리면 요약 정보의 지은이·마지막 저장한 사람도 비운다 (제목은 둔다)', async () => {
    const dir = join(env.base, 'hwp-author');
    mkdirSync(dir, { recursive: true });
    const { openRhwp } = await import('../src/core/render/rhwp.js');
    const doc = (await openRhwp(new Uint8Array(readFileSync(sample('3-민원서류_정보공개 청구서.hwpx'))))) as unknown as { exportHwp(): Uint8Array; free?(): void };
    let bytes: Uint8Array;
    try { bytes = doc.exportHwp(); } finally { doc.free?.(); }
    const cfb = CFB.read(Buffer.from(bytes), { type: 'buffer' });
    const stream = summaryStream({ 2: '정보공개 청구서', 4: '박성균', 8: '박성균' });
    const have = CFB.find(cfb, SUMMARY);
    if (have) { have.content = stream; have.size = stream.length; } else CFB.utils.cfb_add(cfb, SUMMARY, stream);
    const src = join(dir, '청구서.hwp');
    writeFileSync(src, Buffer.from(CFB.write(cfb, { type: 'buffer' }) as Buffer));
    expect(summaryProps(src)[4]).toBe('박성균');

    const r = await call('redact', { path: src, output_dir: join(dir, 'out'), rules: ['rrn', 'name'] });
    const props = summaryProps(r.output_path);
    expect(props[4]).toBe('');
    expect(props[8]).toBe('');
    expect(props[2]).toBe('정보공개 청구서');
    expect((await parse(readFileSync(r.output_path))).success).toBe(true);

    // 이름 규칙을 끄면 그대로 둔다
    const off = await call('redact', { path: src, output_dir: join(dir, 'out2'), rules: ['rrn'] });
    expect(summaryProps(off.output_path)[4]).toBe('박성균');
  }, 60_000);

  it('워드 표 칸에 나눠 적은 주민번호도 가린 사본(.md)에서 가린다', async () => {
    const dir = join(env.base, 'split');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, '동의서.docx');
    await docx(src, [['성명', '홍길동', '전화', '010-1234-5678'], ['주민등록번호', '900101', '-', '1234567']]);
    const r = await call('redact', { path: src, output_dir: join(dir, 'out') });
    const out = readFileSync(r.output_path, 'utf8');
    expect(out).not.toContain('1234567');
    expect(out).toMatch(/900101 \| - \| ●{7}/);
    expect(r.hits.find((h: { rule: string }) => h.rule === 'rrn')?.count).toBe(1);
    expect(r.residual).toBe(0);
  }, 60_000);

  it('칸을 합친 워드 표(HTML 표로 읽힌다)에 나눠 적은 번호도 가린 사본에서 가린다', async () => {
    const dir = join(env.base, 'split-merged');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, '신청서.docx');
    await docx(src, [['성명', ['홍길동', 3]], ['주민등록번호', '900101', '-', '1234567'], ['연락처', '010', '2345', '5678'], ['참석 인원', '120', '2345', '5678'], ['예산 과목 012', '증감', '1572', '-2064']]);
    const r = await call('redact', { path: src, output_dir: join(dir, 'out'), rules: ['rrn', 'phone'] });
    const out = readFileSync(r.output_path, 'utf8');
    expect(out).toContain('<td>900101</td><td>-</td><td>●●●●●●●</td>');
    expect(out).toContain('<td>010</td><td>●●●●</td><td>5678</td>');
    expect(out).toContain('<td>120</td><td>2345</td><td>5678</td>');
    expect(out).toContain('<td>1572</td><td>-2064</td>');
    expect([r.total, r.residual]).toEqual([2, 0]);
  }, 60_000);

  it('글 문서: 문서에서 가린 이름이 파일 이름에 있으면 사본 이름에서도 가린다', async () => {
    const dir = join(env.base, 'txt-name');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, '홍길동_민원처리.txt');
    writeFileSync(src, '민원 처리\n\n신청인 홍길동 (주민등록번호 900101-1234567)\n');
    const r = await call('redact', { path: src, output_dir: join(dir, 'out'), rules: ['rrn', 'name'] });
    expect(r.output_path).not.toContain('홍길동');
    expect(r.output_path).toMatch(/●●●_민원처리_[^\\/]+\.md$/);
    expect(readFileSync(r.output_path, 'utf8')).not.toContain('홍길동');
  }, 60_000);
});
