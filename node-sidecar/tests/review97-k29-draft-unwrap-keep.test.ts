/** 97차 k29: 초안 답을 감싼 글 걷기(unwrapDraft)가 문서의 글을 지웠다.
 *  민원 답변의 끝 문장 "이번 답변이 도움이 되셨기를 바랍니다.", 안내문의 "변경이 있으면 10. 5.까지 총무과로 알려 주세요." 가 맺음 인사로 걷혔고,
 *  영문 서한은 끝의 두 문장("We are pleased …"·"Thank you for your cooperation.")이 모두 걷혀 제목만 남았다.
 *  제목 없는 전산 안내문은 앞뒤 안내 문장이 걷혀 울타리 안의 명령어 한 줄만 남았다 */

import { describe, it, expect } from 'vitest';
import { unwrapDraft } from '../src/core/ai/prompts.js';

const BODY = '# 체육대회 개최 알림\n\n1. 관련: 총무과-1234(2026. 3. 5.)\n2. 체육대회를 개최하고자 합니다.  끝.';

describe('97차 k29: 문서의 끝 문장은 맺음 인사가 아니다', () => {
  it.each([
    ['민원 답변의 맺음', '# 민원 답변\n\n1. 귀하의 민원은 검토 중입니다.\n\n이번 답변이 도움이 되셨기를 바랍니다.'],
    ['받을 곳을 적은 안내', '# 대청소 안내\n\n대청소를 10. 5.에 합니다.\n\n추가로 궁금한 점은 동 주민센터(02-123-4567)로 알려 주세요.'],
    ['기한을 적은 안내', '# 참석 안내\n\n회의를 엽니다.\n\n참석 인원에 변경이 있으면 10. 5.까지 총무과로 알려 주세요.'],
    ['담당자에게', '# 신청 안내\n\n신청을 받습니다.\n\n필요한 서류는 담당자에게 말씀해 주세요.'],
    ['영문 서한', '# Invitation to the 2026 Forum\n\nWe are pleased to invite you to the forum.\n\nThank you for your cooperation.'],
    ['제목 없는 영문 서한', 'Dear Sir or Madam,\n\nWe are pleased to invite you to the forum.\n\nWe look forward to your reply.\n\nSincerely yours,'],
    ['제목 위에서 읽는 사람을 부르는 줄', '주민 여러분께 알려 드립니다.\n\n# 도로 공사 안내\n\n공사를 합니다.'],
  ])('%s', (_name, text) => {
    expect(unwrapDraft(text)).toBe(text);
  });

  it('제목 없는 안내문의 명령어 울타리를 문서 전체로 보지 않는다', () => {
    const doc = '다음 명령어를 실행하시기 바랍니다.\n\n```\nipconfig /flushdns\n```\n\n실행한 뒤 결과를 전산팀으로 알려 주세요.';
    expect(unwrapDraft(doc)).toBe(doc);
  });
});

describe('97차 k29: 모델이 건넨 말은 종전대로 걷는다', () => {
  it.each([
    ['맺음 인사', `${BODY}\n\n도움이 되셨길 바랍니다.`],
    ['초안을 말하는 맺음', `${BODY}\n\n이 초안이 도움이 되셨길 바랍니다.`],
    ['고칠 곳을 묻는 맺음', `${BODY}\n\n수정이 필요하시면 언제든지 말씀해 주세요.`],
    ['더할 것을 묻는 맺음', `${BODY}\n\n추가로 필요한 내용이 있으면 알려 주세요.`],
    ['영어 머리말·맺음말', `Sure! Here is the draft:\n\n${BODY}\n\nLet me know if you need any changes.`],
    ['울타리로 감싼 초안', `네, 작성해 드리겠습니다.\n\n\`\`\`markdown\n${BODY}\n\`\`\`\n\n도움이 되셨길 바랍니다.`],
    ['제목 없이 울타리로 감싼 초안', '아래는 초안입니다.\n\n```\n1. 체육대회를 개최하고자 합니다.\n2. 많은 참여 바랍니다.  끝.\n```\n\n도움이 되셨길 바랍니다.'],
  ])('%s', (_name, text) => {
    expect(unwrapDraft(text)).toBe(text.includes('1. 관련') ? BODY : '1. 체육대회를 개최하고자 합니다.\n2. 많은 참여 바랍니다.  끝.');
  });

  it('영문 초안 뒤의 영어 맺음말', () => {
    const doc = '# Invitation to the 2026 Forum\n\nWe are pleased to invite you to the forum.';
    expect(unwrapDraft(`Sure! Here is the draft:\n\n${doc}\n\nLet me know if you need any changes.`)).toBe(doc);
  });
});
