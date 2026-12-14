/** 65차 screens-6: BMP 는 그림 도구 셋(그림을 한글로·용량 줄이기·크기 바꾸기)만 받는다. 엔진이 문서로 읽지 못해 다른 일에 넣으면 늘 실패한다 */
import { expect, it } from "vitest";
import { TASKS, accepts } from "./tasks";

it("BMP 는 그림 도구 셋만, 다른 그림은 전처럼", () => {
  const files = TASKS.filter((t) => t.min > 0);
  const takes = (path: string) => files.filter((t) => accepts(t, { path, format: "image" })).map((t) => t.id);
  expect(takes("/가온/현장사진.bmp").sort()).toEqual(["imghwpx", "imgresize", "imgshrink"]);
  expect(takes("/가온/현장사진.BMP")).toHaveLength(3);
  expect(takes("/가온/현장사진.jpg")).toEqual(expect.arrayContaining(["imghwpx", "imgresize", "imgshrink", "receipt", "ocr", "redact", "convert"]));
});
