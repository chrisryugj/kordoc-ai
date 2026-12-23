/** 경로·형식 표기 도우미 — Windows 경로와 슬래시 경로 둘 다 */

import { describe, it, expect } from "vitest";
import { baseName, dirName, extOf, formatOf, joinPath, stem, timeAgo } from "./format";

describe("format", () => {
  it("이름·폴더·확장자", () => {
    expect(baseName("C:\\업무\\보고서.hwpx")).toBe("보고서.hwpx");
    expect(dirName("C:\\업무\\보고서.hwpx")).toBe("C:\\업무");
    expect(stem("/a/b/계획.v2.hwp")).toBe("계획.v2");
    expect(extOf("A.HWPX")).toBe("hwpx");
    expect(extOf("폴더.이름/파일")).toBe("");
  });
  it("드라이브 맨 위의 파일은 폴더가 드라이브 뿌리(D:\\)다", () => {
    // 97차 k31: "D:" 를 돌려줬다. Windows 에서 "D:" 는 그 드라이브의 현재 폴더를 뜻하는 상대 경로라 엔진이
    // "상대 경로(D:)는 … 쓸 수 없습니다" 로 거절해, D:\ 바로 아래 파일의 나누기(원본 옆 저장)·저장한 폴더 열기가 실패했다
    expect(dirName("D:\\보고.hwpx")).toBe("D:\\");
    expect(dirName("d:/보고.hwpx")).toBe("d:/");
    expect(joinPath(dirName("D:\\보고.hwpx"), "보고_합본.pdf")).toBe("D:\\보고_합본.pdf");
    expect(baseName(dirName("D:\\보고.hwpx"))).toBe("D:");
    // 그 밖은 그대로
    expect(dirName("D:\\업무\\보고.hwpx")).toBe("D:\\업무");
    expect(dirName("/Users/kim/보고.hwpx")).toBe("/Users/kim");
    expect(dirName("보고.hwpx")).toBe("");
  });
  it("폴더 구분자를 따라 붙인다", () => {
    expect(joinPath("C:\\업무", "a.pdf")).toBe("C:\\업무\\a.pdf");
    expect(joinPath("/tmp/", "a.pdf")).toBe("/tmp/a.pdf");
  });
  it("형식", () => {
    expect(formatOf("x.hml")).toBe("hwpml");
    expect(formatOf("x.zip")).toBe("unknown");
  });
  it("얼마 전: 어제는 지난 시간이 아니라 달력 날짜로", () => {
    const at = (d: number, h: number) => new Date(2026, 10, d, h, 0, 0).getTime();
    expect(timeAgo(at(11, 9), at(11, 9) + 30_000)).toBe("방금");
    expect(timeAgo(at(10, 23), at(11, 1))).toBe("2시간 전");
    expect(timeAgo(at(10, 9), at(11, 10))).toBe("어제");
    // 그저께 밤 → 오늘 새벽: 26시간 전이지만 어제가 아니다
    expect(timeAgo(at(9, 23), at(11, 1))).toBe("11. 9.");
  });
  it("얼마 전: 날짜는 기한·판 목록과 같은 공문 표기로, 해가 다르면 해까지", () => {
    // "12월 20일"만 보여 작년 12월에 연 문서가 이번 달 것으로 읽혔다 (기한은 "12. 20.(일)", 판 목록은 "2025. 12. 20. 14:00")
    const now = new Date(2026, 11, 24, 9, 0, 0).getTime();
    expect(timeAgo(new Date(2026, 11, 20, 9, 0, 0).getTime(), now)).toBe("12. 20.");
    expect(timeAgo(new Date(2025, 11, 20, 9, 0, 0).getTime(), now)).toBe("2025. 12. 20.");
  });
});
