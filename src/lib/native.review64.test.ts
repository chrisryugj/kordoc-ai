/** 64차: 문서 고르기 확장자에 bmp 가 있어 글 보기·바꾸기·PDF 작업에 BMP 를 넣으면 늘 실패했다(엔진은 BMP 를 문서로 읽지 않는다).
 *  그림 도구(크기 바꾸기·그림을 한글로)는 BMP 를 받으니 여러 파일 고르기의 두 번째 거르기(그림)로만 */
import { describe, expect, it } from "vitest";
import { DOC_EXTENSIONS, FILTERS, PICTURE_EXTENSIONS } from "./native";
import { readFileSync } from "node:fs";

describe("파일 고르기 확장자", () => {
  it("문서 확장자에는 BMP 가 없고, 그림 거르기에만 있다", () => {
    expect(DOC_EXTENSIONS).not.toContain("bmp");
    expect(PICTURE_EXTENSIONS).toContain("bmp");
    expect(FILTERS.docs[0].extensions).toBe(DOC_EXTENSIONS);
    expect(FILTERS.docs[1].extensions).toContain("bmp");
  });

  it("엔진이 문서로 읽는 형식 표(files/format.ts)에 없는 그림 확장자는 문서 확장자에도 없다", () => {
    const src = readFileSync(new URL("../../node-sidecar/src/core/files/format.ts", import.meta.url), "utf8");
    for (const ext of DOC_EXTENSIONS) expect(src, ext).toContain(`'.${ext}'`);
  });
});
