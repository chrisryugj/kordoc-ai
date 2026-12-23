/** 97차 5회(k21): 암호 문서의 내보내기 탭은 "암호 문서는 아직 PDF·한글로 저장할 수 없습니다." 로만 끝나 할 일이 없었다.
 *  같은 문서의 인쇄 도구·흐려진 탭 안내는 "암호를 푼 사본을 저장해 여세요" 까지 적는다(문구 규칙: 안내는 할 일까지) */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("암호 문서의 내보내기 안내", () => {
  it("저장할 수 없다는 말 뒤에 할 일을 적는다 (인쇄 도구와 같은 말)", () => {
    const hint = /info\.encrypted \? `\$\{desc\} ([^`]+)`/.exec(read("./ExportTool.tsx"))?.[1] ?? "";
    expect(hint).toContain("저장할 수 없습니다");
    const todo = "암호를 푼 사본을 저장해 여세요";
    expect(read("./PrintTool.tsx")).toContain(todo);
    expect(hint).toContain(todo);
  });
});
