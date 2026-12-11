/** 61차: 한글이 줄 배치 정보를 저장하지 않은 한글 문서는 엔진이 쪽 수를 어림으로 센다(page_estimated). 화면은 "약 n쪽" */
import { describe, expect, it } from "vitest";
import { pagesLabel } from "./format";

describe("쪽 수 표시", () => {
  it("어림이면 약 n쪽, 센 값이면 n쪽, 쪽이 없으면 빈 글", () => {
    expect(pagesLabel({ page_count: 1234, page_estimated: true })).toBe("약 1,234쪽");
    expect(pagesLabel({ page_count: 12 })).toBe("12쪽");
    expect(pagesLabel({ page_count: 12, page_estimated: false })).toBe("12쪽");
    expect(pagesLabel({ page_count: 0, page_estimated: true })).toBe("");
    expect(pagesLabel({})).toBe("");
  });
});
