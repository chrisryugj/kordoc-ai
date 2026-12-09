import { describe, expect, it } from 'vitest';
import { LOOPBACK_HOST } from '../src/core/editor-server/index.js';

describe('편집기 서버 Host 검사', () => {
  it('이 PC 주소(127.0.0.1·localhost, 포트 붙음 포함)만 받는다', () => {
    for (const h of ['127.0.0.1:47613', '127.0.0.1', 'localhost:51234', 'LOCALHOST:1']) expect(LOOPBACK_HOST.test(h)).toBe(true);
  });
  it('다른 이름으로 127.0.0.1 을 가리키게 한 요청(DNS 재바인딩)은 막는다', () => {
    for (const h of ['evil.example:47613', '127.0.0.1.evil.example', 'localhost.evil.example:80', '', '127.0.0.2:47613']) expect(LOOPBACK_HOST.test(h)).toBe(false);
  });
});
