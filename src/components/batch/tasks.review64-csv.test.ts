/** 64차: 엔진 표 뽑기가 CSV 를 받게 되어, 여러 파일 한꺼번에 › 표 뽑기도 CSV 를 "이 일에는 쓰지 않는 형식"으로 빼지 않는다 */
import { expect, it } from "vitest";
import { TASKS, accepts } from "./tasks";

it("표 뽑기는 CSV 를 받고, 글(txt·md)·그림은 그대로 뺀다", () => {
  const tables = TASKS.find((t) => t.id === "tables")!;
  const takes = (format: "csv" | "xlsx" | "txt" | "md" | "image") => accepts(tables, { path: `/가온/a.${format}`, format });
  expect(takes("csv")).toBe(true);
  expect(takes("xlsx")).toBe(true);
  expect(takes("txt")).toBe(false);
  expect(takes("md")).toBe(false);
  expect(takes("image")).toBe(false);
});
