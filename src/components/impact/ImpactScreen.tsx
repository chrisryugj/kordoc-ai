/**
 * 효과 — 일 종류별 처리 건수 × 기준 시간(가정치) = 아낀 시간. 담백한 표 하나.
 * 기준 시간은 기관 실정에 맞게 바꾸고(impact.baselines), 기관 보고용 HWPX 로 저장한다.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, FileDown, RotateCcw, Save } from "lucide-react";
import type { UsageReport } from "../../lib/contract";
import { useApp } from "../../state/app";
import { rpc, errorText } from "../../lib/rpc";
import { num } from "../../lib/format";
import { useTask } from "../../hooks/useTask";
import { useGongmunMeta } from "../../hooks/useGongmunMeta";
import { ScreenHeader } from "../shell/ScreenHeader";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";
import { Seg } from "../common/Field";
import { ErrorLine, Note, SavedFile, Working } from "../common/Status";
import { BASELINE_MAX, editedBaselines, keepEdits } from "./baselines";
import { PolicyLock, useLocked } from "../settings/PolicyLock";
import { UsageBrokenNote } from "./BrokenNote";
import { unitText } from "./units";

/** 분을 먼저 반올림한 뒤 시간으로 나눈다 (59.5분이 "60분", 119.5분이 "1시간 60분"이었다) */
const hm = (min: number) => {
  // 손으로 고친 기록의 음수가 "-2시간 -30분"으로 나왔다 (엔진이 거르지만 화면도 0 아래로 보이지 않는다)
  const total = Math.max(0, Math.round(min));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h ? `${num(h)}시간${m ? ` ${m}분` : ""}` : `${m}분`;
};
const day = (ymd: string) => { const [y, m, d] = ymd.split("-").map(Number); return y ? `${y}. ${m}. ${d}.` : ymd; };

export function ImpactScreen({ active }: { active: boolean }) {
  const { go, ready, settings, saveSettings, toast } = useApp();
  const meta = useGongmunMeta();
  const [range, setRange] = useState<"month" | "all">("month");
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState("");
  /** 고친 기준 시간만 (안 고친 칸은 집계 값을 보인다). 다시 읽어도(다른 화면 다녀옴·기간 바꿈) 고친 것은 남는다 */
  const [base, setBase] = useState<Record<string, string>>({});
  const exp = useTask<string>();
  const locked = useLocked();
  // 고정된 칸은 친 값이 남아 있어도(고정 전에 친 것) 집계 값을 보인다
  const baseOf = (i: UsageReport["items"][number]) => (locked(`impact.baselines.${i.key}`) ? String(i.baseline_min) : base[i.key] ?? String(i.baseline_min));

  /** 늦게 온 앞 기간의 집계가 새 기간을 덮지 않게 */
  const loadSeq = useRef(0);
  // 칸을 채운 집계 (다시 읽을 때 저장 안 한 칸을 가려내려고)
  const shownReport = useRef<UsageReport | null>(null);
  const load = useCallback(async () => {
    const my = ++loadSeq.current;
    try {
      const r = await rpc("usage_report", { range });
      if (my !== loadSeq.current) return;
      const before = shownReport.current?.items;
      shownReport.current = r;
      setReport(r);
      // 화면에 다시 들어오거나 기간을 바꿔도 저장 안 한 기준 시간이 말없이 되돌아가지 않게
      setBase((b) => keepEdits(before, r.items, b));
      setError("");
    } catch (e) { if (my === loadSeq.current) setError(errorText(e)); }
  }, [range]);
  useEffect(() => { if (active && ready) void load(); }, [active, ready, load]);

  const changed = report?.items.some((i) => baseOf(i) !== String(i.baseline_min)) ?? false;

  /** 저장을 막은 이유 (비운 칸·숫자가 아닌 칸) */
  const [baseError, setBaseError] = useState("");
  const saveBase = async () => {
    const r = editedBaselines((report?.items ?? []).filter((i) => !locked(`impact.baselines.${i.key}`)), base);
    if ("bad" in r) {
      setBaseError(r.bad.empty
        ? `${r.bad.label}의 기준 시간 칸이 비어 있습니다. 한 건에 걸리는 분을 적은 뒤 저장하세요.`
        : `${r.bad.label}의 기준 시간은 0에서 ${num(BASELINE_MAX)}까지의 분(정수)으로 적어야 합니다. 고친 뒤 저장하세요.`);
      document.querySelector<HTMLInputElement>(`.kd-impact-table input[data-base="${r.bad.key}"]`)?.focus();
      return;
    }
    setBaseError("");
    const baselines = { ...(settings?.impact.baselines ?? {}), ...r.values };
    if (await saveSettings({ impact: { baselines } })) { toast("기준 시간을 저장했습니다", "success"); await load(); setBase({}); }
  };

  /** 깨진 기록 안내 닫기: 엔진이 표지를 지운 뒤 다시 읽는다 */
  const dismissBroken = async () => {
    try { await rpc("usage_dismiss_broken", {}); void load(); } catch (e) { toast(errorText(e), "error"); }
  };

  const [confirmReset, setConfirmReset] = useState(false);
  const reset = async () => {
    setConfirmReset(false);
    try { await rpc("usage_reset", {}); void load(); } catch (e) { toast(errorText(e), "error"); }
  };

  const exportHwpx = () => void exp.run(async () => {
    if (!report) throw new Error("집계를 아직 읽지 못했습니다");
    const [y, m] = report.since.split("-").map(Number);
    // 제목은 보고서에 싣는 집계의 기간으로 (고른 기간 단추를 따르면 "전체"를 누르고 집계가 오기 전 저장한 이번 달 숫자에 "○○부터"가 붙었다)
    const title = `KorDoc AI 활용 효과 (${report.range === "month" ? `${y}년 ${m}월` : `${day(report.since)}부터`})`;
    const now = new Date();
    const md = [
      `# ${title}`, "",
      `- 집계 시작: ${day(report.since)}`,
      `- 작성일: ${now.getFullYear()}. ${now.getMonth() + 1}. ${now.getDate()}.`,
      // 쪽·장·파일은 건수와 더하지 않고 따로 적는다
      `- 처리: ${unitText(report)}`,
      `- 아낀 시간: 약 ${hm(report.total_saved_min)} (아래 기준 시간 가정치로 계산)`, "",
      "| 일 | 건수 | 한 건 기준 시간 | 아낀 시간 |", "|---|---|---|---|",
      ...report.items.map((i) => `| ${i.label} | ${num(i.count)}${i.unit} | ${i.baseline_min}분 | ${hm(i.saved_min)} |`), "",
      Object.keys(settings?.impact.baselines ?? {}).length
        ? "※ 기준 시간은 손으로 할 때 걸리는 시간의 가정치로, 기관에서 정한 값으로 계산했습니다."
        : "※ 기준 시간은 손으로 할 때 걸리는 시간의 가정치입니다. 앱의 효과 화면에서 기관 실정에 맞게 바꿀 수 있습니다.",
    ].join("\n");
    const preset = meta?.presets.find((p) => p.id === "report" || p.label.includes("보고서"))?.id;
    const r = await rpc("generate_hwpx", { markdown: md, no_usage: true, ...(preset ? { preset } : {}) });
    if (!r.output_path) throw new Error("보고서를 저장하지 못했습니다");
    return r.output_path;
  });

  return (
    <div className="kd-screen" hidden={!active}>
      <ScreenHeader title="효과" sub="이 PC에서 처리한 문서 수와, 손으로 할 때보다 아낀 시간입니다."
        actions={<Button variant="ghost" onClick={() => go("home")}><ArrowLeft size={15} /> 홈으로</Button>} />
      <div className="kd-body">
        <div className="kd-impact">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Seg label="집계 기간" value={range} onChange={setRange} options={[{ value: "month", label: "이번 달" }, { value: "all", label: "전체" }]} />
            {report && <span className="kd-small kd-muted">{day(report.since)}부터 · 이 PC에만 기록하고 어디에도 보내지 않습니다</span>}
          </div>
          <ErrorLine message={error} />
          {report?.broken && <UsageBrokenNote broken={report.broken} onDismiss={() => void dismissBroken()} />}
          {report && (
            <>
              <p className="kd-impact-total kd-num">처리 <b>{unitText(report)}</b> · 아낀 시간 약 <b>{hm(report.total_saved_min)}</b></p>
              <table className="kd-table kd-impact-table">
                <thead><tr><th>일</th><th className="text-right">건수</th><th className="text-right">한 건 기준 시간</th><th className="text-right">아낀 시간</th></tr></thead>
                <tbody>
                  {report.items.map((i) => (
                    <tr key={i.key}>
                      <td>{i.label}</td>
                      <td className="text-right kd-num">{num(i.count)}{i.unit}</td>
                      <td className="text-right">
                        <span className="inline-flex items-center gap-1.5">
                          {/* 기관이 고정한 기준 시간은 고칠 수 없다: 고쳐 저장하면 "저장했습니다" 뒤 값이 되돌아갔다 */}
                          {locked(`impact.baselines.${i.key}`) && <PolicyLock />}
                          <input className="kd-input kd-num text-right" style={{ width: 72, height: 30 }} inputMode="numeric" value={baseOf(i)} aria-label={`${i.label} 한 건 기준 분`} data-base={i.key}
                            disabled={locked(`impact.baselines.${i.key}`)}
                            onChange={(e) => { setBaseError(""); setBase((b) => ({ ...b, [i.key]: e.target.value.replace(/\D/g, "") })); }} />
                          <span className="kd-small kd-muted">분</span>
                        </span>
                      </td>
                      <td className="text-right kd-num">{hm(i.saved_min)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <Note tone="info">기준 시간은 손으로 할 때 걸리는 시간의 가정치입니다. 기관 실정에 맞게 바꾸세요. 바꾼 값은 아낀 시간 계산에만 씁니다.</Note>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" disabled={!changed} onClick={() => void saveBase()}><Save size={14} /> 기준 시간 저장</Button>
                {/* 고친 기준 시간을 저장하지 않았으면 보고서를 막는다: 보고서는 저장된 값으로 계산해 칸에 보이는 값과 다른 숫자가 나간다 */}
                {exp.busy ? <Working label="보고서를 만드는 중" /> : <Button disabled={changed} onClick={exportHwpx}><FileDown size={14} /> 기관 보고용 HWPX로 저장</Button>}
                {changed && <span className="kd-small kd-muted">고친 기준 시간을 먼저 저장하세요. 보고서는 저장한 값으로 만듭니다.</span>}
                <span className="flex-1" />
                <Button variant="ghost" size="sm" onClick={() => setConfirmReset(true)}><RotateCcw size={13} /> 기록 지우기</Button>
              </div>
              <ErrorLine message={baseError} />
              <ErrorLine message={exp.error} />
              {exp.result && <SavedFile path={exp.result} label="기관 보고용 문서를 저장했습니다" />}
            </>
          )}
        </div>
      </div>
      <Modal isOpen={confirmReset} onClose={() => setConfirmReset(false)} title="처리 기록 지우기" size="sm"
        footer={<div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setConfirmReset(false)}>취소</Button><Button variant="danger" onClick={() => void reset()}>지우기</Button></div>}>
        <p className="kd-text">이 PC에 쌓인 처리 기록을 모두 지울까요? 지우면 되돌리지 못합니다.</p>
      </Modal>
    </div>
  );
}
