/** 58차 리뷰: 편집기 AI·작업 AI 한 차례 (도구 결과가 여럿일 때 맥락 상한) */

import { describe, it, expect } from 'vitest';
import { fitMessages, toMessages, type AgentEvent } from '../src/core/ai/agent-step.js';

const turn = (n: number, size: number, name = 'read_table'): AgentEvent[] => {
  const calls = Array.from({ length: n }, (_, i) => ({ id: `c${i}`, name, input: { table: `0.${i}.0` } }));
  return [
    { role: 'user', text: '모든 표를 확인해 줘', context: '문서 (문단 30개):\n[0.0] 제목' },
    { role: 'assistant', text: '', calls },
    { role: 'tool', results: calls.map((c) => ({ id: c.id, name: c.name, output: `{"cells":[["${'가'.repeat(size)}"]]}` })) },
  ];
};
const sizeOf = (ms: Array<{ content: string }>) => ms.reduce((s, m) => s + m.content.length, 0);

describe('M2: 한 차례 도구 결과 합 상한', () => {
  it('결과 20개(각 5천 자)도 맥락 8천 자 안에 싣고, 못 실은 결과는 한 줄로 알린다', () => {
    const msgs = fitMessages(turn(20, 5_000), 8_000);
    expect(sizeOf(msgs)).toBeLessThanOrEqual(8_000);
    const last = msgs.at(-1)!.content;
    expect(last).toMatch(/결과가 많아 \d+개\(.*번째 호출, read_table\)는 싣지 못했습니다\. 그 호출만 한 차례에 몇 개씩 나눠 다시 부르세요/);
    expect(last.match(/싣지 못했습니다/g)).toHaveLength(1);
  });

  it('결과가 200개여도 알림은 한 줄 (못 실은 결과마다 줄을 달면 그 줄들로 다시 넘친다)', () => {
    const msgs = fitMessages(turn(200, 3_000), 8_000);
    expect(sizeOf(msgs)).toBeLessThanOrEqual(8_000 + 200 * 60); // 모델이 보낸 호출 목록(차례 글)은 그대로라 그 몫만 더한다
    const tool = msgs.at(-1)!.content;
    // 실은 결과(맥락 절반 4천 자) + 결과마다 잘림 안내 + 알림 한 줄
    expect(tool.length).toBeLessThan(6_000);
    expect(tool.match(/싣지 못했습니다/g)).toHaveLength(1);
  });

  it('짧은 결과(고치기 확인·실패 까닭)를 먼저 싣는다', () => {
    const events: AgentEvent[] = [{
      role: 'tool',
      results: [
        ...Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, name: 'read_table', output: 'x'.repeat(5_000) })),
        { id: 'w', name: 'replace_text', output: '{"replaced":1}' },
      ],
    }];
    const [m] = toMessages(events, 3_000, 3_000);
    expect(m.content).toContain('### replace_text\n{"replaced":1}');
    expect(m.content).toMatch(/싣지 못했습니다/);
  });

  it('상한 안이면 종전대로 모두 싣는다', () => {
    const [m] = toMessages(turn(3, 100).slice(2), 12_000, 12_000);
    expect(m.content.match(/### read_table/g)).toHaveLength(3);
    expect(m.content).not.toMatch(/싣지 못했습니다/);
  });
});
