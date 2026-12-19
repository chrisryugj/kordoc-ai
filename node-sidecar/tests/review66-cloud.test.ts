/** 66차: 외부 AI 로 보내는 글 가리기
 *  H1 칸 안 줄바꿈(<br>·줄바꿈) 뒤의 동·호: kordoc 주소 걸림과 겹친다고 우리 걸림을 버려 "가온아파트 101동 1004호" 가 나갔다
 *  H2 편집기 표 읽기(JSON)의 칸 안 줄바꿈은 글자 \n 이라 주소가 통째로 나갔다
 *  H3 칸을 합친 긴 HTML 표를 조각내면 둘째 조각부터 열 머리가 없어 연락처 열(앞 0 빠진 숫자)이 나갔다
 *  M1 사용자 글에 미리 가린 ●(주민번호 뒷자리)가 있으면 "●●●●" 꼴을 되돌리지도 알리지도 않았다
 *  M2 같은 줄에 그림(data:image)이 있으면 kordoc 이 그 줄을 통째로 건너뛰어 전화·전자우편이 나갔다 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<Record<string, unknown>>()), sendProgress: () => {}, sendToken: () => {} }));
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r66-cloud-');

const { startFakeOpenAi, lastUser } = await import('./ai-fake-server.js');
const { updateSettings } = await import('../src/infra/config.js');
const { maskForCloud } = await import('../src/infra/llm/index.js');
const { agentStep } = await import('../src/core/ai/agent-step.js');
const { loadDoc } = await import('../src/core/ai/docs.js');

let fake: Awaited<ReturnType<typeof startFakeOpenAi>>;
let reply = () => '';
beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: () => reply() });
  await updateSettings({ ai: { provider: 'openai', redact_before_cloud: true, openai: { base_url: `${fake.url}/v1`, model: 'test:cloud' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });

describe('주소', () => {
  it('H1 칸 안 줄바꿈 뒤 동·호까지 가린다(시·구 이름은 둔다)', () => {
    for (const t of [
      '| 성명 | 주소 |\n| --- | --- |\n| 홍길동 | 서울특별시 광진구 자양로 117<br>가온아파트 101동 1004호 |',
      '<table>\n<tr><th>성명</th><th>주소</th></tr>\n<tr><td>홍길동</td><td>서울특별시 광진구 자양로 117<br>101동 1004호</td></tr>\n</table>',
      '신청인 주소: 서울특별시 광진구 자양로 117\n가온아파트 101동 1004호',
    ]) {
      const out = maskForCloud(t);
      expect(out).toContain('서울특별시 광진구');
      expect(out).not.toMatch(/자양로|117|1004호|101동/);
    }
  });

  it('H2 JSON 칸의 \\n 을 넘는 주소도 가리고 JSON 은 깨지지 않는다', () => {
    const json = JSON.stringify({ cells: [['성명', '주소'], ['홍길동', '서울특별시 광진구\n자양로 117'], ['김가온', '가온시 중앙동\n123-4']] });
    const out = maskForCloud(`도구 결과:\n### read_table\n${json}`);
    expect(out).not.toMatch(/자양로|117|123-4/);
    expect(JSON.parse(out.slice(out.indexOf('{')))).toMatchObject({ cells: [['성명', '주소'], ['홍길동', expect.stringContaining('광진구\n')], expect.any(Array)] });
  });
});

describe('긴 HTML 표 조각', () => {
  it('H3 조각마다 <table> 과 머리 줄을 되풀이해 연락처 열을 가린다', async () => {
    const rows = Array.from({ length: 60 }, (_, i) => `<tr><td>${i + 1}</td><td>사람${i}</td><td>총무과</td><td>10${2000 + i}${5000 + i}</td></tr>`);
    const path = join(tempDir('kordoc-r66-html-'), '비상연락망.md');
    writeFileSync(path, `# 비상연락망\n\n<table>\n<tr><th colspan="4">2026년 비상연락망</th></tr>\n<tr><td>연번</td><td>성명</td><td>부서</td><td>연락처</td></tr>\n${rows.join('\n')}\n</table>\n`);
    const doc = await loadDoc(path, new AbortController().signal);
    const tables = doc.passages.filter((p) => p.text.includes('<tr>'));
    expect(tables.length).toBeGreaterThan(2);
    for (const p of tables) {
      expect(p.text.startsWith('<table>')).toBe(true);
      expect(maskForCloud(p.text)).not.toMatch(/\b10\d{8}\b/);
    }
  });
});

describe('미리 가린 ● 가 있을 때', () => {
  const step = async (context: string, tool: string, args: Record<string, unknown>) => {
    reply = () => JSON.stringify({ say: '', calls: [{ tool, args }] });
    const tools = [{ name: tool, description: '도구', inputSchema: { type: 'object', properties: Object.fromEntries(Object.keys(args).map((k) => [k, { type: 'string' }])), required: Object.keys(args) } }];
    const r = await agentStep({ system: '', tools, events: [{ role: 'user', text: '문장을 다듬어 줘', context }] }, new AbortController().signal);
    return r.calls[0];
  };

  it('M1 문서에 하나뿐인 주소는 되돌리고, 되돌릴 수 없는 꼴은 쓰지 않는다', async () => {
    const pre = '[0.1] 신청인 주민등록번호 900101-1●●●●●●\n';
    const ok = await step(`${pre}[0.2] 행사 장소는 가온시 시청로1 입니다`, 'rewrite_paragraph', { id: '0.2', text: '행사 장소: 가온시 ●●●●' });
    expect(ok.input).toEqual({ id: '0.2', text: '행사 장소: 가온시 시청로1' });
    const bad = await step(`${pre}[0.2] 담당자 홍길동 010-1234-5678`, 'rewrite_paragraph', { id: '0.2', text: '문의: 010 ●●●● 5678' });
    expect(bad.inputError).toMatch(/되돌릴 수 없어 문서에 쓰지 않았습니다/);
  });
});

describe('그림이 든 줄', () => {
  it('M2 data URI 는 짧은 표지로 바꾸고 같은 줄 개인정보를 가린다', () => {
    const out = maskForCloud('담당 홍길동 010-1234-5678, hong@gaon.go.kr <img src="data:image/png;base64,iVBORw0KGgo="> ![](data:image/jpeg;base64,/9j/4AAQ)');
    expect(out).toContain('010-●●●●-5678');
    expect(out).not.toContain('hong@');
    expect(out).not.toContain('base64');
    expect(out).toContain('(그림)');
  });
});
