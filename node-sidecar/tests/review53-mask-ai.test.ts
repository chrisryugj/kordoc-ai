/** 53차 리뷰: 외부 AI 가림 (실제 대화·초안·요약 길)
 *  표 칸 두 줄 숫자를 붙여 보내지 않음 · 칸 안 줄바꿈 주소·전자우편 · 엑셀 전화 열 · 줄여 읽은 요점에 남은 가림 꼴 알림 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: () => {}, sendToken: () => {} }));

import { startFakeOpenAi, type ChatBody, type FakeServer } from './ai-fake-server.js';
import { reload, updateSettings } from '../src/infra/config.js';
import { UNRESOLVED_NOTE } from '../src/infra/llm/index.js';
import { chatWithDocs } from '../src/core/ai/chat.js';
import { draftDocument } from '../src/core/ai/draft.js';
import { summarize } from '../src/core/summary/index.js';

let fake: FakeServer;
let work: string;
let reply: (b: ChatBody) => string = () => '';
const userOf = (b: ChatBody) => [...b.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
const systemOf = (b: ChatBody) => b.messages.find((m) => m.role === 'system')?.content ?? '';
const sig = () => new AbortController().signal;

beforeAll(async () => {
  const data = mkdtempSync(join(tmpdir(), 'kordoc-review53-mask-'));
  work = mkdtempSync(join(tmpdir(), 'kordoc-review53-work-'));
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ convert: { ocr: 'off', output_dir: work } }));
  process.env.KORDOC_AI_DATA_DIR = data;
  reload();
  fake = await startFakeOpenAi({ reply: (b) => reply(b) });
  // 이름 끝 ":cloud" 모델은 외부 AI 로 보아 가리기가 켜진다
  await updateSettings({ privacy: { offline: false }, ai: { provider: 'openai', redact_before_cloud: true, timeout_ms: 30000, openai: { base_url: `${fake.url}/v1`, model: 'fake-model:cloud', api_key: '' } } });
});
afterAll(async () => { await fake?.close(); });

/** 시험용 최소 엑셀 (인라인 글 칸, 숫자는 일반 서식) */
async function xlsx(rows: Array<Array<string | number>>): Promise<Buffer> {
  const z = new JSZip();
  const col = (i: number) => String.fromCharCode(65 + i);
  z.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  z.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  z.file('xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="명부" sheetId="1" r:id="rId1"/></sheets></workbook>');
  z.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
  const body = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => (typeof v === 'number'
    ? `<c r="${col(j)}${i + 1}"><v>${v}</v></c>`
    : `<c r="${col(j)}${i + 1}" t="inlineStr"><is><t>${v}</t></is></c>`)).join('')}</row>`).join('');
  z.file('xl/worksheets/sheet1.xml', `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`);
  return z.generateAsync({ type: 'nodebuffer' });
}

describe('53차: 문서를 참고로 외부 AI 와 대화', () => {
  const TABLE = '# 가온시 체육대회 참가 현황\n\n| 부서 | 인원 | 기간 | 주소 | 전자우편 |\n| --- | --- | --- | --- | --- |\n| 총무과 | 12<br>30 | 2026-10-01<br>2026-10-05 | 가온시 한빛로<br>123 | hong<br>@gaon.go.kr |\n';

  it('표 칸 두 줄 숫자는 붙이지 않고, 칸 안에서 줄이 바뀐 주소·전자우편은 가려 보낸다', async () => {
    const p = join(work, '현황.hwpx');
    writeFileSync(p, Buffer.from(await markdownToHwpx(TABLE)));
    reply = () => '총무과 인원은 12명과 30명입니다 [1].';
    const before = fake.chats().length;
    await chatWithDocs({ paths: [p], question: '총무과 인원은?' }, sig());
    const out = userOf(fake.chats()[before]);
    expect(out).toContain('12<br>30');
    expect(out).toContain('2026-10-01<br>2026-10-05');
    expect(out).not.toMatch(/1230|2026-10-012026/);
    expect(out).not.toMatch(/한빛로\s*(<br>)?\s*123/);
    expect(out).not.toMatch(/hong\s*(<br>)?\s*@/);
  });

  it('엑셀 명부 전화 열의 일반 숫자 칸(1023456789)도 가려 보낸다', async () => {
    const p = join(work, '참가자 명부.xlsx');
    writeFileSync(p, await xlsx([['성명', '연락처', '부서'], ['김가온', 1023456789, '총무과'], ['박하늘', 1098765432, '복지과']]));
    reply = () => '찾지 못했습니다';
    const before = fake.chats().length;
    await chatWithDocs({ paths: [p], question: '김가온 연락처는?' }, sig());
    const out = userOf(fake.chats()[before]);
    expect(out).toContain('김가온');
    expect(out).not.toMatch(/23456789|98765432/);
  });
});

describe('53차: 긴 참고 문서를 줄여 읽은 뒤 남은 가림 꼴', () => {
  // 외부 AI 한 번에 읽는 글(15만 자)을 넘게: 줄여 읽기(나눠 요점 → 마지막 질문)를 거친다
  const filler = '가온시는 체육 행사 준비를 차례로 진행하고 있으며 부서별 협조가 필요합니다. '.repeat(2200);
  const doc = `# 체육대회 준비 상황\n\n담당 김가온 주무관 연락처 010-1111-5678\n\n${filler}\n\n협조 박하늘 주무관 연락처 010-2222-5678\n\n${filler}`;
  // 요점 정리 차례엔 ● 든 줄만 요점으로, 마지막 차례엔 받은 가린 전화를 그대로 옮긴다
  const answer = (final: (phone: string) => string) => (b: ChatBody) => {
    const u = userOf(b);
    // 줄 나누기로 (9만 자 한 줄에 /.*●.*/g 를 대면 자리마다 끝까지 되짚어 수십 초 걸린다)
    if (systemOf(b).includes('정리 담당')) return (u.split('\n').filter((l) => l.includes('●')).map((l) => `- ${l.trim()}`).join('\n') || '- 준비 중');
    return final(u.match(/010-●●●●-5678/)?.[0] ?? '없음');
  };

  it('한 장 보고 초안: 끝 4자리가 같은 두 전화가 ● 로 남으면 "되돌리지 못함" 알림', async () => {
    const p = join(work, '준비상황.md');
    writeFileSync(p, doc);
    reply = answer((phone) => `# 체육대회 준비 결과 보고\n\n□ 추진 상황\n  ㅇ 담당 연락처: ${phone}\n`);
    const before = fake.chats().length;
    const r = await draftDocument({ instruction: '준비 상황을 한 장으로 보고', kind: 'onepage', references: [p], org: false }, sig());
    expect(fake.chats().length - before).toBeGreaterThan(1);
    expect(userOf(fake.chats().at(-1)!)).toContain('010-●●●●-5678');
    expect(r.markdown).toContain('010-●●●●-5678');
    expect((r as { note?: string }).note ?? '').toContain(UNRESOLVED_NOTE);
  }, 60_000);

  it('요약: 같은 경우 요약 끝에 알림', async () => {
    reply = answer((phone) => `- 담당 연락처: ${phone}`);
    const r = await summarize({ text: doc, style: 'standard', length: 'short' }, sig());
    expect(r.summary).toContain('010-●●●●-5678');
    expect(r.summary).toContain(UNRESOLVED_NOTE);
  }, 60_000);

  it('되돌린 값만 남으면 알림이 없다', async () => {
    reply = answer(() => '- 준비 중');
    const r = await summarize({ text: doc, style: 'standard', length: 'short' }, sig());
    expect(r.summary).not.toContain(UNRESOLVED_NOTE);
  }, 60_000);
});
