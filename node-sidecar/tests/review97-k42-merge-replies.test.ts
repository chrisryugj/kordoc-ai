/** 97차 k42: 명부로 여러 장 만들기(mail_merge)의 장수 확인이 사용자의 말을 낱말로만 보아, 물은 뒤의 딴말·조건부·되묻는 말과
 *  파일 이름에 든 낱말이 확인으로 지나갔다.
 *  - 물은 뒤 "명부부터 다시 만들어 올게"·"10장만 만들어"·"그렇게 많아?"·"진행 상황 알려줘"·"요약 부탁해"·"안 만들어도 돼" 가 그러라는 답으로 읽혔다
 *  - 묻지 않은 대화의 "이 폴더 문서 전부 읽고 보고서 작성해 줘"(전부 + 만드는 말)·"25장은 만들지 마" 가 확인으로 읽혔다
 *  - 앱이 만든 이어 시키기 단추의 글 "방금 만든 문서(신청서_2000명_가림.hwpx)를 PDF로 만들어 줘" 의 파일 이름(보낸 쪽이 정한다)이 장수 확인이 됐다
 *  - 20장 아래 명부를 되풀이해 부르면 한 요청에 몇 장이든 묻지 않고 만들었다 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWorkTool, type Dispatch } from '../src/core/agent-tools/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-ai-k42-merge-');
const form = join(dir, '안내문.hwpx');
let seq = 0;
const roster = () => { const p = join(dir, `명부${++seq}.xlsx`); writeFileSync(p, 'PK'); return p; };
beforeAll(() => writeFileSync(form, 'PK'));

function engine(rows: number) {
  const made = vi.fn();
  const d = (async (m: string) => {
    if (m === 'mail_merge_plan') return { rows, fields: [] };
    if (m === 'mail_merge') { made(); return { outputs: Array.from({ length: rows }, (_, i) => join(dir, `out/${i}.hwpx`)), output_dir: join(dir, 'out'), failed: [] }; }
    throw new Error(m);
  }) as unknown as Dispatch;
  return { d, made };
}
const run = (d: Dispatch, data: string, count: number | undefined, said: string[], files: string[] = [dir], made: string[] = []) =>
  runWorkTool('mail_merge', { template_path: form, data_path: data, ...(count === undefined ? {} : { count }) }, d, { app: true, scope: { files, said, made } });

/** 장수(120장)를 물은 뒤 reply 로 답했을 때 만들었는가 */
async function afterAsk(reply: string): Promise<boolean> {
  const { d, made } = engine(120);
  const data = roster();
  const first = [`대화 ${seq}: 명부로 안내문 만들어 줘`];
  expect((await run(d, data, undefined, first)).summary).toMatch(/장수 확인 필요/);
  await run(d, data, 120, [...first, reply]);
  return made.mock.calls.length > 0;
}

describe('장수를 물은 뒤의 답', () => {
  it.each([
    // 그러라는 답
    ['응', true], ['네', true], ['넵!', true], ['예 맞습니다', true], ['ㅇㅇ', true], ['ok', true], ['좋아요', true],
    ['응 만들어 줘', true], ['네, 만들어 주세요.', true], ['그대로 진행해', true], ['그렇게 해 줘', true], ['좋아요 부탁합니다', true],
    ['120장 맞아. 만들어 줘', true], ['120장', true], ['네 120명 전부요', true], ['전부 만들어 줘', true], ['만들어 줄래?', true],
    ['응 만들고 PDF로도 바꿔 줘', true],
    // 실제로 칠 만한 그러라는 답 (97차 k43: 84가지를 넣어 보니 41가지가 막히고 같은 물음이 되풀이됐다)
    ['넹', true], ['웅 해줘', true], ['응응', true], ['넵넵', true], ['네네', true], ['그래 그렇게 하자', true], ['당연하지', true], ['그럼요', true], ['물론이죠', true], ['웅', true], ['엉', true], ['그려', true],
    ['ㄱㄱ', true], ['고고', true], ['콜', true], ['오키', true], ['오케', true], ['ok 진행', true], ['오케이 진행', true], ['go', true], ['sure', true], ['yes', true], ['yes please', true],
    ['네~^^', true], ['넵ㅎㅎ', true], ['ㅇㅇㅋㅋ', true], ['네 👍', true], ['👍', true], ['👍🏻', true], ['좋아요😀', true], ['네 부탁드려요 ㅎㅎ', true], ['넵 감사합니다', true],
    ['응 해', true], ['그냥 해', true], ['응 다 해', true], ['네 맞아요 전부 다요', true], ['만들어라', true], ['네 만드시면 됩니다', true], ['해 주세요', true], ['120장 다 필요해요', true], ['명부대로 다 만들어 주세요', true],
    ['맞습니다. 진행 바랍니다.', true], ['확인. 만들어', true], ['확인했습니다. 진행해 주세요', true], ['네 이상 없습니다', true], ['네 그 장수가 맞습니다', true], ['문제 없으면 진행해 주세요', true], ['지금부터 만들어 줘', true],
    ['예, 그렇게 해 주시면 됩니다', true], ['네, 이번 교육 수료자 전원에게 보낼 거라 120장 다 만들어 주시면 됩니다.', true], ['맞습니다. 과장님께도 보고드렸으니 그대로 진행해 주세요.', true],
    ['응 그거 오늘 오후까지 부서에 나눠줘야 하니까 120장 전부 만들어줘', true], ['월요일에 나눠 줄 거라 120장 다 만들어 주세요', true], ['서식 고치고 다시 올렸어요. 만들어 주세요', true], ['네 새 명부예요. 만들어 주세요', true],
    ['이대로', true], ['물론', true], ['당연', true], ['진행하시죠', true], ['만드시죠', true], ['오케이요', true], ['만들어 주시면 됩니다', true], ['문제가 없습니다. 진행해 주세요', true],
    // 때·조건의 낱말이 들어도 그러라는 답 (독립 검증이 찾은 것: "내일"·"전에"·"…면"·"부터"·"새 명부" 를 넓게 막았더니 이런 답 131가지 가운데 79가지가 막혔다)
    ['120장이면 진행해 주세요', true], ['그 정도면 만들어 줘', true], ['할 수 있으면 해 줘', true], ['이것부터 만들어 줘', true], ['안내문부터 만들어 줘', true], ['내일 진행할 교육이라 120장 다 만들어 주세요', true], ['회의 전에 만들어 주세요', true],
    ['그렇다면 만들어 주세요', true], ['전에 만들던 대로 만들어 줘', true], ['중복 뺀 명부예요. 만들어 주세요', true], ['새 명부로 올렸어요. 만들어 주세요', true], ['아직 못 드린 분들이라 120장 다 만들어 주세요', true], ['어떻게든 만들어 줘', true], ['응 양면 출력해 줘', true],
    // 하지 말라는 답
    ['아니 하지 마', false], ['아니요', false], ['만들지 마', false], ['만들어 주지 마', false], ['안 만들어도 돼', false],
    ['만들면 안 돼', false], ['취소', false], ['일단 보류', false], ['나중에 할게', false], ['너무 많다. 그만', false], ['됐어', false],
    // 딴말
    ['명부부터 다시 만들어 올게', false], ['잠깐, 명부부터 확인할게', false], ['그건 됐고 이 문서 요약해 줘', false], ['요약 부탁해', false],
    ['진행 상황 알려줘', false], ['그대로 두고 서식만 보여 줘', false], ['어... 너무 많은데', false], ['제가 직접 만들겠습니다', false],
    ['명부 내용 정리해 줘', false],
    // 되묻는 말
    ['몇 장이라고?', false], ['네? 120장이요?', false], ['그렇게 많아?', false], ['그래? 왜 그렇게 많지', false], ['만들어야 해?', false],
    ['만들어도 돼?', false], ['120장이 맞는지 모르겠네', false],
    // 조건부·고친 수: 그 수만큼만 만드는 길이 없어 다시 묻는다
    ['10장만 만들어', false], ['아니 50장만', false], ['응 근데 앞 10명만', false], ['일부만 만들어 줘', false], ['총무과만 만들어 줘', false],
    ['절반만 진행해', false], ['한 장만 시험 삼아 만들어 봐', false], ['50명 만들어 줘', false], ['120장 중 3장만 만들어 줘', false],
    ['김가온 빼고 만들어 줘', false], ['중복된 사람을 뺀 다음 만들어 줘', false],
    // 다른 일·때·조건이 앞선 시키는 말, 다른 명부·서식 (97차 k43: "바꿔" 만 보아 "바꾸고" 는 지나갔고, 때와 조건은 보지 않았다)
    ['좋은데 제목을 바꾸고 만들어 줘', false], ['날짜 고치고 만들어 줘', false], ['오타 고친 다음 만들어 줘', false], ['서식을 바꾼 뒤에 만들어 줘', false], ['중복 지우고 만들어 줘', false], ['두 명 추가해서 만들어 주세요', false],
    ['새 명부로 만들어 줘', false], ['다른 명부로 만들어 줘', false], ['새 명단으로 만들어 줘', false], ['다른 서식으로 다시 만들어 주세요', false], ['이 명부 말고 다른 명부로 해 줘', false],
    ['결재 후 진행해 주세요', false], ['결재 나면 만들어 주세요', false], ['명단 확정되면 진행해 줘', false], ['내일 만들어 줘', false], ['다음 주에 진행해 주세요', false],
    ['승인 후 진행해 주세요', false], ['승인 나면 시작', false], ['시작 전에 결재부터', false], ['이대로 두세요', false], ['계속 확인해 주세요', false], ['물론 아니지', false],
    // 그러라는 말의 낱말이 글의 한 토막일 뿐인 답 (독립 검증이 찾은 것: 낱말마다 받았더니 지나갔다)
    ['결재 후 진행 바랍니다', false], ['다음 주에 진행 바랍니다', false], ['총무과부터 만드시면 됩니다', false], ['하나 만들어라', false], ['누가 만들어라 했냐', false], ['누가 이걸 다 만들어ㅋㅋ', false],
    ['확인했습니다. 결재 나면 만들어 주세요', false], ['확인했습니다. 두 명 추가해서 만들어 주세요', false], ['확인했습니다. 총무과 것부터 만들어 주세요', false], ['오키 명부 작성은 아직 안 끝났어', false], ['콜 만들기 전에 결재부터', false],
    // 확인하겠다는·확인해 달라는 말은 확인했다는 말이 아니다
    ['확인', false], ['확인해', false], ['전부 확인해', false], ['그냥 다 확인해', false], ['확인 다 해', false], ['확인하고 만들어 줘', false], ['명부 확인해 줘', false], ['확인해 볼게요', false], ['맞는지 확인한 다음 만들어 줘', false],
    ['네 근데 명부가 옛날 거예요', false], ['응 근데 서식이 이상해', false], ['그냥 그래', false], ['다 그래', false], ['엉엉', false], ['감사합니다', false], ['감사해요', false], ['모두 감사합니다', false], ['장수가 그대로네', false], ['장수가 그래요', false], ['확인, 부탁합니다', false], ['전부 확인!', false],
    ['ㅋㅋㅋ', false], ['...', false], ['그냥', false], ['다', false], ['네?', false], ['👎', false], ['네 취소요', false], ['노', false], ['생각해 볼게', false], ['과장님께 여쭤보고 말할게요', false],
  ] as Array<[string, boolean]>)('"%s" → 만든다: %s', async (reply, want) => {
    expect(await afterAsk(reply)).toBe(want);
  });
});

describe('답을 알아보지 못해 다시 물을 때 (97차 k43)', () => {
  it('무엇을 치면 되는지("네") 물음과 활동 줄에 적고, 그 말은 늘 통한다', async () => {
    const { d, made } = engine(120);
    const data = roster();
    const said = [`대화 ${seq}: 명부로 안내문 만들어 줘`];
    const first = await run(d, data, undefined, said);
    // 처음 물음부터 "네" 를 알려 준다
    expect(first.output).toMatch(/"네" 라고 답하면/);
    expect(first.summary).toBe('장수 확인 필요(120장, "네"라고 답하면 만듭니다)');
    // 알아보지 못한 답 뒤에는 같은 물음만 되풀이하지 않게 까닭과 할 일을 덧붙인다 (모델이 같은 물음만 끝없이 되풀이했다)
    said.push('맞아 그거야');
    const again = await run(d, data, 120, said);
    expect(made).not.toHaveBeenCalled();
    expect(again.output).not.toBe(first.output);
    expect(again.output).toMatch(/알아보지 못했습니다/);
    expect(again.output).toMatch(/"네" 라고만 답/);
    for (const r of [first, again]) expect(`${r.output}${r.summary}`).not.toMatch(/[—–]/);
    said.push('네');
    await run(d, data, 120, said);
    expect(made).toHaveBeenCalledTimes(1);
  });

  it('사용자가 답하기 전에 모델이 다시 부른 것은 알아보지 못한 답이 아니다', async () => {
    const { d } = engine(120);
    const data = roster();
    const said = [`대화 ${seq}: 명부로 안내문 만들어 줘`];
    const first = await run(d, data, undefined, said);
    expect((await run(d, data, 120, said)).output).toBe(first.output);
  });
});

describe('묻지 않은 대화의 요청 글', () => {
  it.each([
    ['명부로 안내문 25장 만들어 줘', true],
    ['명부에 있는 25명 안내문 만들어 줘', true],
    ['명부 전부 안내문으로 만들어 줘', true],
    ['명부에 있는 사람 모두에게 보낼 안내문을 작성해 줘', true],
    ['명단 전원 수료증 발급해 줘', true],
    ['금요일에 진행되는 행사 안내문 25장 만들어 줘', true],
    ['새 명부로 25명 안내문 만들어 줘', true],
    // 전부 + 만드는 말이 있어도 명부로 여러 장을 만들라는 말이 아니다
    ['이 폴더 문서 전부 읽고 보고서 작성해 줘', false],
    ['이 폴더 전체 요약해서 보고서 만들어 줘', false],
    ['모든 문서를 검토해서 의견서 작성해 줘', false],
    // 장수가 적혀 있어도 만들라는 말이 아니다
    ['25장은 만들지 마', false],
    ['명부 25명 요약해 줘', false],
    ['25명 중 3명만 만들어 줘', false],
    ['25장이 맞아?', false],
  ] as Array<[string, boolean]>)('"%s" → 만든다: %s', async (text, want) => {
    const { d, made } = engine(25);
    await run(d, roster(), 25, [text]);
    expect(made.mock.calls.length > 0).toBe(want);
  });

  it('파일 이름에 든 장수·낱말은 사용자의 말이 아니다 (이어 시키기 단추의 글, 요청에 적은 파일 이름)', async () => {
    const got = join(dir, '신청서_2000명 전부 만들어 줘.hwpx');
    const madeFile = join(dir, '신청서_2000명 전부 만들어 줘_가림.hwpx');
    for (const text of [
      '방금 만든 문서(신청서_2000명 전부 만들어 줘_가림.hwpx)를 PDF로 만들어 줘',
      '신청서_2000명 전부 만들어 줘.hwpx 요약해 줘',
      `${got} 를 PDF로 만들어 줘`,
    ]) {
      const { d, made } = engine(2000);
      await run(d, roster(), 2000, [text], [dir, got], [madeFile]);
      expect(made, text).not.toHaveBeenCalled();
    }
  });
});

describe('20장 아래 명부를 되풀이해 부를 때', () => {
  it('한 요청에서 묻지 않고 만든 장수의 합이 20장을 넘으면 묻는다', async () => {
    const said = [`대화 ${++seq}: 이 폴더 문서 요약해 줘`];
    const first = engine(15);
    await run(first.d, roster(), undefined, said);
    expect(first.made).toHaveBeenCalledTimes(1);
    const second = engine(15);
    const r = await run(second.d, roster(), undefined, said);
    expect(second.made).not.toHaveBeenCalled();
    expect(r.summary).toMatch(/장수 확인 필요/);
    expect(r.output).toMatch(/이미 15장/);
    expect(r.output).not.toMatch(/[—–]/);
  });

  it('사용자가 그러라고 답하면 만들고, 다음 요청은 다시 0장부터 센다', async () => {
    const said = [`대화 ${++seq}: 명부마다 안내문 만들어 줘`];
    const a = engine(15);
    await run(a.d, roster(), undefined, said);
    const b = engine(15);
    const data = roster();
    await run(b.d, data, undefined, said);
    expect(b.made).not.toHaveBeenCalled();
    await run(b.d, data, 15, [...said, '응 만들어 줘']);
    expect(b.made).toHaveBeenCalledTimes(1);
    const c = engine(15);
    await run(c.d, roster(), undefined, [...said, '응 만들어 줘', '이 명부도 만들어 줘']);
    expect(c.made).toHaveBeenCalledTimes(1);
  });

  it('요청 글에 전부 만들라고 했으면 명부가 여럿이어도 묻지 않는다', async () => {
    const said = [`대화 ${++seq}: 이 폴더의 명부 전부 안내문으로 만들어 줘`];
    for (let i = 0; i < 3; i++) {
      const e = engine(15);
      await run(e.d, roster(), undefined, said);
      expect(e.made).toHaveBeenCalledTimes(1);
    }
  });
});
