/** 64차 리뷰: 첫 화면이 Pretendard OTF 네 굵기 6.3MB 를 받았다 → 같은 글꼴을 WOFF2 로 감싼 파일(표는 그대로, 한글 11,172 음절 포함)로 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const css = readFileSync(join(__dirname, "variables.css"), "utf8");
const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);

describe("앱 화면 글꼴", () => {
  it("네 굵기 모두 WOFF2 이고 파일이 저장소에 있으며 한 굵기 1MB 아래", () => {
    expect(faces.map((f) => f.match(/font-weight:\s*(\d+)/)?.[1])).toEqual(["400", "500", "600", "700"]);
    let total = 0;
    for (const f of faces) {
      const url = f.match(/url\('([^']+)'\)\s*format\('([^']+)'\)/);
      expect(url?.[2]).toBe("woff2");
      const file = join(ROOT, "public", url![1]);
      expect(existsSync(file), file).toBe(true);
      // WOFF2 머리표 'wOF2'
      expect(readFileSync(file).subarray(0, 4).toString("latin1")).toBe("wOF2");
      const size = statSync(file).size;
      expect(size).toBeLessThan(1_000_000);
      total += size;
      expect(f).toMatch(/font-display:\s*swap/);
    }
    expect(total).toBeLessThan(3_500_000);
  });

  it("라이선스(OFL) 파일을 그대로 싣는다", () => {
    expect(readFileSync(join(ROOT, "public", "fonts", "OFL.txt"), "utf8")).toContain("SIL OPEN FONT LICENSE");
  });
});
