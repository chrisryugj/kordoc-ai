/** 66차: read_document 쪽 단위 자르기가 결과 머리 "(N쪽)" 을 상한에 세지 않아, 쪽 합이 상한 바로 아래면 한 번 더 잘리며
 *  마지막 쪽의 끝 줄이 말없이 빠졌다(안내는 다음 쪽부터 읽으라고 했다) */
import { describe, expect, it } from 'vitest';
import { MCP_RESULT_CHARS, runWorkTool } from '../src/core/agent-tools/index.js';

describe('쪽 단위 자르기', () => {
  it('실은 쪽은 끝까지 싣고, 못 실은 쪽은 이어 읽을 쪽으로 안내한다', async () => {
    const pages = ['가'.repeat(9999), `${'나'.repeat(9000)}\n${'다'.repeat(985)}\n꼬리줄END끝끝끝`, '라'.repeat(100)];
    const d = async () => ({ content: pages.join('\n\n'), page_count: 3, page_texts: pages.map((c, i) => ({ page: i + 1, content: c })) });
    const r = await runWorkTool('read_document', { path: '/x/doc.hwpx' }, d as never, { maxChars: MCP_RESULT_CHARS });
    expect(r.output.length).toBeLessThanOrEqual(MCP_RESULT_CHARS);
    // 2쪽을 실었으면 꼬리까지, 아니면 2쪽부터 이어 읽으라고
    if (r.output.includes('나나나')) expect(r.output).toContain('꼬리줄END끝끝끝');
    else expect(r.more).toContain('pages 에 "2');
  });
});
