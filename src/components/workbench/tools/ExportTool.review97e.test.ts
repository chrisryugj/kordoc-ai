/** 97차 5회(k21): 암호 문서의 내보내기 탭은 "암호 문서는 아직 PDF·한글로 저장할 수 없습니다." 로만 끝나 할 일이 없었다.
 *  안내는 할 일까지 적는다(문구 규칙). 한글 문서는 머리의 단추, 앱이 풀지 못하는 형식은 다른 프로그램에서 풀어 온 사본 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { lockedTodo } from "../locked";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

describe("암호 문서의 안내", () => {
  it("쓸 수 없다는 말 뒤에 할 일을 적는다 (내보내기·인쇄·정보·흐려진 탭이 같은 말)", () => {
    for (const file of ["./ExportTool.tsx", "./PrintTool.tsx", "./InfoTool.tsx", "../ToolPanel.tsx"]) expect(read(file)).toMatch(/\{lockedTodo\((info|i)\.format\)\}/);
  });
  it("한글 문서는 머리의 단추 이름을 그대로 적고, PDF 는 풀어 온 사본을 열게 한다", () => {
    const label = /"(암호를 푼 사본 열기)"/.exec(read("../WorkbenchScreen.tsx"))?.[1] ?? "없음";
    for (const f of ["hwp", "hwpx", "hwp3"] as const) expect(lockedTodo(f)).toContain(label);
    expect(lockedTodo("pdf")).toBe("암호를 푼 사본을 저장해 여세요");
  });
});
