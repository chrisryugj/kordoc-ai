/** 문서 모음 넣기 결과 한 줄: 건너뛴 까닭을 까닭별 수로 (첫 까닭만 보여 나머지를 알 수 없었다) */
import { describe, it, expect, vi } from "vitest";

vi.mock("../state/app", () => ({ useApp: () => ({}) }));
vi.mock("../lib/rpc", () => ({ rpc: vi.fn() }));

import { addSummary } from "./useOrgCorpus";

describe("addSummary", () => {
  it("까닭이 여럿이면 까닭별 수를 보인다", () => {
    const pw = "암호가 걸린 문서는 넣을 수 없습니다.";
    const bad = "이 문서를 읽지 못했습니다.";
    const s = addSummary({ added: 2, skipped: [{ path: "/a/1.hwp", reason: pw }, { path: "/a/2.hwp", reason: pw }, { path: "/a/3.hwpx", reason: bad }, { path: "/a/4.hwpx", reason: "이미 넣은 문서입니다." }] });
    expect(s).toBe(`2건 넣었습니다 · 이미 넣은 문서 1건 · 건너뜀 3건(${pw} 2건 / ${bad} 1건)`);
  });
  it("하나면 파일 이름과 까닭", () => {
    expect(addSummary({ added: 0, skipped: [{ path: "/a/1.hwp", reason: "까닭" }] })).toBe("새로 넣은 문서가 없습니다 · 건너뜀 1건(1.hwp: 까닭)");
  });
});
