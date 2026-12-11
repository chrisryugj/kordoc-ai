import { expect, it } from "vitest";
import { addFile, EMPTY, planCuts, planEvery, toggleCut, type Board } from "./model";
import { splitCount } from "./SavePanel";

it("저장 칸은 나눌 파일 수만 세고 원본이나 쪽 목록을 다시 읽지 않는다", () => {
  const b = addFile(EMPTY, { name: "가.pdf", source: "/가.pdf", path: "/가.pdf", converted: false, secured: false, sizes: Array(5).fill({ width: 500, height: 800 }) });
  for (const board of [EMPTY, b, toggleCut(b, b.items[2].key)]) {
    const sizes: Board = { ...board, get files(): Board["files"] { throw new Error("파일을 다시 탐색했습니다"); } };
    expect(splitCount(sizes, { split: "cuts", every: 1 })).toBe(planCuts(board).length);
    expect(splitCount(sizes, { split: "each", every: 2 })).toBe(planEvery(board, 1).length);
    expect(splitCount(sizes, { split: "every", every: 2 })).toBe(planEvery(board, 2).length);
  }
});
