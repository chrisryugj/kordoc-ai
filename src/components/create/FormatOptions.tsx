/** 서식 옵션 — 기관 서식·표지·결재란·목차·쪽 번호·끝 표시·견본 서식 학습 (locked = 우리 기관 견본 서식 그대로라 쓰지 않을 때 그 까닭) */

import { ChevronDown, FileUp, X } from "lucide-react";
import { useGongmunMeta } from "../../hooks/useGongmunMeta";
import { FILTERS, pickFiles } from "../../lib/native";
import { baseName } from "../../lib/format";
import { Check, Field, SelectField } from "../common/Field";
import type { GenerateParams, PresetParts } from "../../../node-sidecar/src/types/rpc-contract";

export interface FormatOpts {
  agency: string;
  /** 표지·목차를 아직 고르지 않았으면 비워 두고 그 갈래의 처음 값을 쓴다 */
  cover?: boolean;
  coverOrg: string;
  coverDate: string;
  approval: string;
  toc?: boolean;
  pageNumbers: boolean;
  endMark: boolean;
  levelsFrom: string;
  profileFrom: string;
}

/** 지금 갈래에서 실제로 쓰는 값: 서식에 자리가 없는 것은 뺀다 (기안문의 표지처럼 켜도 문서에 나오지 않는다) */
function inUse(v: FormatOpts, parts?: PresetParts) {
  const on = (k: "cover" | "toc") => (parts && parts[k] === undefined ? undefined : v[k] ?? parts?.[k] ?? false);
  return { cover: on("cover"), toc: on("toc"), approval: parts?.approval === false ? [] : v.approval.split(",").map((s) => s.trim()).filter(Boolean) };
}

/** 서식 옵션 → 만들기 요청 값 */
export function formatParams(v: FormatOpts, parts?: PresetParts): Partial<GenerateParams> {
  const use = inUse(v, parts);
  return {
    ...(v.agency ? { agency: v.agency } : {}),
    cover: use.cover ? { org: v.coverOrg, date: v.coverDate } : false,
    toc: !!use.toc, page_numbers: v.pageNumbers, end_mark: v.endMark, approval: use.approval,
    ...(v.levelsFrom ? { levels_from: v.levelsFrom } : {}), ...(v.profileFrom ? { profile_from: v.profileFrom } : {}),
  };
}

function FilePick({ label, hint, value, onChange }: { label: string; hint: string; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={label} hint={hint}>
      <div className="kd-inset flex items-center gap-2 px-2.5 py-1.5">
        <span className="kd-path flex-1">{value ? baseName(value) : "쓰지 않음"}</span>
        {value && <button type="button" className="kd-icon-btn" onClick={() => onChange("")} aria-label={`${label} 빼기`}><X size={13} /></button>}
        <button type="button" className="kd-link kd-small flex-none" onClick={() => void pickFiles({ multiple: false, filters: FILTERS.hwpx }).then((p) => p[0] && onChange(p[0]))}>
          <FileUp size={12} className="inline -mt-0.5" /> 고르기
        </button>
      </div>
    </Field>
  );
}

export function FormatOptions({ value, onChange, open, onToggle, locked, parts }: { value: FormatOpts; onChange: (v: FormatOpts) => void; open: boolean; onToggle: () => void; locked?: string; parts?: PresetParts }) {
  const meta = useGongmunMeta();
  const use = inUse(value, parts);
  const set = <K extends keyof FormatOpts>(k: K, v: FormatOpts[K]) => onChange({ ...value, [k]: v });
  const summary = locked ? "우리 기관 견본 서식 그대로" : [value.agency || "공통 서식", use.approval.length ? `결재 ${use.approval.length}칸` : "", use.cover ? "표지" : "", use.toc ? "목차" : "", value.levelsFrom ? "견본 학습" : ""].filter(Boolean).join(" · ");

  return (
    <section className="kd-fold" data-open={open}>
      <button type="button" className="kd-fold-head" aria-expanded={open} onClick={onToggle}>
        <span className="kd-h3">서식 옵션</span>
        <span className="kd-small kd-muted flex-1 text-left">{summary}</span>
        <ChevronDown size={16} className="kd-fold-chev" />
      </button>
      {open && locked && <div className="kd-fold-body"><p className="kd-small kd-muted">{locked}</p></div>}
      {open && !locked && (
        <div className="kd-fold-body">
          <div className="kd-form-row">
            <SelectField label="기관 서식" value={value.agency} onChange={(v) => set("agency", v)}
              options={[{ value: "", label: "공통 서식" }, ...(meta?.agencies ?? []).filter((a) => a !== "공통").map((a) => ({ value: a, label: a }))]} />
            {parts?.approval !== false && (
              <Field label="결재란" hint="직위를 쉼표로 구분. 비우면 결재란 없음">
                <input className="kd-input" value={value.approval} onChange={(e) => set("approval", e.target.value)} placeholder="담당, 팀장, 과장" aria-label="결재란 직위" />
              </Field>
            )}
          </div>
          <div className="kd-checkrow">
            {use.cover !== undefined && <Check label="표지" checked={use.cover} onChange={(v) => set("cover", v)} />}
            {use.toc !== undefined && <Check label="목차" checked={use.toc} onChange={(v) => set("toc", v)} />}
            <Check label="쪽 번호" checked={value.pageNumbers} onChange={(v) => set("pageNumbers", v)} />
            <Check label="끝 표시" desc="본문 끝에 “끝.”" checked={value.endMark} onChange={(v) => set("endMark", v)} />
          </div>
          {use.cover && (
            <div className="kd-form-row">
              <Field label="표지 기관명"><input className="kd-input" value={value.coverOrg} onChange={(e) => set("coverOrg", e.target.value)} aria-label="표지 기관명" /></Field>
              <Field label="표지 날짜"><input className="kd-input" value={value.coverDate} onChange={(e) => set("coverDate", e.target.value)} aria-label="표지 날짜" /></Field>
            </div>
          )}
          <div className="kd-form-row">
            <FilePick label="견본 서식 학습" hint="항목 기호 단계별 글꼴·크기를 견본대로" value={value.levelsFrom} onChange={(v) => set("levelsFrom", v)} />
            <FilePick label="표 서식 참고" hint="표 테두리·칸 색을 이 문서처럼" value={value.profileFrom} onChange={(v) => set("profileFrom", v)} />
          </div>
        </div>
      )}
    </section>
  );
}
