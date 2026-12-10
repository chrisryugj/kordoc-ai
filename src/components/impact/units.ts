import type { UsageReport } from "../../lib/contract";
import { num } from "../../lib/format";

/** 단위별 처리 수 (0 은 빼고, 건 · 장 · 쪽 · 파일 차례). 쪽·장·파일을 건수와 더해 스캔 300쪽 하나가 "처리 문서 300건"이 됐다.
 *  unit_counts 가 없는 답이면 total_count(건)만 */
export const unitCounts = (r: Pick<UsageReport, "unit_counts" | "total_count">) =>
  (r.unit_counts ?? [{ unit: "건", count: r.total_count }]).filter((u) => u.count > 0);

/** "12건 · 300쪽" (하나도 없으면 "0건") */
export const unitText = (r: Pick<UsageReport, "unit_counts" | "total_count">) =>
  unitCounts(r).map((u) => `${num(u.count)}${u.unit}`).join(" · ") || "0건";
