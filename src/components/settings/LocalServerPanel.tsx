/** AI 연결 › 이 PC에서 · 켜 둔 AI 프로그램 — 켜진 Ollama·LM Studio·llama.cpp 서버 등을 찾아 고르거나 주소를 직접 넣는다 */

import { useEffect, useState, type ReactNode } from "react";
import { RefreshCw, Search } from "lucide-react";
import type { LocalModelServer, Settings } from "../../lib/contract";
import { rpc } from "../../lib/rpc";
import { isThisPcUrl } from "../../lib/links";
import { useTask } from "../../hooks/useTask";
import { Button } from "../ui/Button";
import { Field, TextField } from "../common/Field";
import { ErrorLine, Note, Working } from "../common/Status";
import { lockProps, useLocked } from "./PolicyLock";
import { Advanced } from "./dirty";

type Local = Settings["ai"]["local"];

/** 저절로 고를 때는 이 PC 에서 도는 글 모델을 — 임베딩 모델(nomic-embed 등)은 대화에 못 쓰고,
 *  Ollama 클라우드 모델(이름 끝 ":cloud"·"-cloud")은 127.0.0.1 로 불러도 문서가 ollama.com 으로 간다 */
export const isCloudModelName = (m: string) => /(?:^|[:-])cloud$/i.test(m.trim());
export const firstChatModel = (models: string[]) => models.find((m) => !/embed/i.test(m) && !isCloudModelName(m)) ?? "";

export function LocalServerPanel({ value, onChange, keyInput, onKey, masked, keyAction }: {
  value: Local; onChange: (p: Partial<Local>) => void; keyInput: string; onKey: (v: string) => void; masked: string;
  /** 키 칸 아래 (저장된 키 지우기) */
  keyAction?: ReactNode;
}) {
  const lk = useLocked();
  const lp = (label: string, path: string) => lockProps(label, lk(path));
  const find = useTask<LocalModelServer[]>();
  const list = useTask<void>();
  // 목록은 그 목록을 받은 주소와 함께 둔다 — 주소를 바꾸면 이전 서버의 모델이 보이지 않게
  const [models, setModels] = useState<{ url: string; items: string[] }>({ url: "", items: [] });
  const shown = models.url === value.base_url.trim() ? models.items : [];
  const urlLocked = lk("ai.local.base_url");

  const scan = () => void find.run(async ({ signal }) => (await rpc("ai_local_servers", {}, { signal })).servers);
  // 처음 열면 한 번 찾아 본다 (127.0.0.1 만, 1초 남짓)
  useEffect(() => { if (!urlLocked) scan(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (s: LocalModelServer) => {
    setModels({ url: s.base_url, items: s.models });
    // 기관이 모델을 고정했으면 주소만 바꾼다(잠긴 모델 값이 바뀌어 보이고 저장해도 「저장 안 함」이 남았다)
    onChange({ base_url: s.base_url, ...(lk("ai.local.model") ? {} : { model: s.models.includes(value.model) ? value.model : firstChatModel(s.models) }) });
  };

  const loadModels = () => void list.run(async ({ signal }) => {
    // 붙여 넣은 주소·키 끝의 빈칸은 떼고 묻는다 (저장도 같은 값으로: ai-tidy)
    const url = value.base_url.trim();
    const r = await rpc("ai_list_models", { base_url: url, slot: "local", ...(keyInput.trim() ? { api_key: keyInput.trim() } : {}) }, { signal });
    setModels({ url, items: r.models });
    if (!value.model && r.models.length) onChange({ model: firstChatModel(r.models) });
  });

  const found = find.result ?? [];
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {find.busy ? <Working label="이 PC에서 켜진 서버를 찾는 중" /> : (
          <Button variant="secondary" onClick={scan} disabled={urlLocked} data-tip="Ollama(11434)·LM Studio(1234)·llama.cpp 서버(8080)·vLLM(8000) 등 자주 쓰는 자리를 봅니다"><Search size={13} /> 이 PC에서 찾기</Button>
        )}
      </div>
      {find.result && (found.length ? (
        <div className="flex flex-col gap-2" role="radiogroup" aria-label="찾은 AI 프로그램">
          {found.map((s) => (
            <button key={s.base_url} type="button" role="radio" aria-checked={value.base_url === s.base_url} className="kd-ai-tile" disabled={urlLocked} onClick={() => pick(s)}>
              <span className="kd-row-title block">{s.name}</span>
              <span className="kd-row-desc block">{s.base_url} · 모델 {s.models.length}개{s.models.length ? ` (${s.models.slice(0, 3).join(", ")}${s.models.length > 3 ? " 외" : ""})` : ""}</span>
            </button>
          ))}
        </div>
      ) : (
        <Note tone="info">켜 둔 AI 프로그램을 찾지 못했습니다. Ollama나 LM Studio를 켜고(LM Studio는 개발자 탭에서 서버 시작) 다시 찾거나, 아래에 주소를 직접 넣으세요.</Note>
      ))}
      <ErrorLine message={find.error} />

      <div className="kd-fieldgrid">
        <div className="kd-span2"><TextField {...lp("주소", "ai.local.base_url")} hint="찾은 서버를 고르면 채워집니다. 직접 넣을 때는 보통 http://127.0.0.1:포트/v1" value={value.base_url} onChange={(v) => onChange({ base_url: v })} /></div>
        <Field label={lp("모델", "ai.local.model").label}>
          <div className="flex gap-2">
            {shown.length ? (
              <select className="kd-select" disabled={lk("ai.local.model")} value={value.model} onChange={(e) => onChange({ model: e.target.value })} aria-label="모델">
                {!shown.includes(value.model) && <option value={value.model}>{value.model || "고르세요"}</option>}
                {shown.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            ) : (
              <input className="kd-input" disabled={lk("ai.local.model")} value={value.model} onChange={(e) => onChange({ model: e.target.value })} placeholder="예: gemma4" aria-label="모델" />
            )}
            <Button variant="secondary" onClick={loadModels} disabled={list.busy || !value.base_url.trim() || lk("ai.local.model")} data-tip="이 주소의 프로그램에 있는 모델 이름을 가져옵니다"><RefreshCw size={13} /> 불러오기</Button>
          </div>
        </Field>
      </div>
      <ErrorLine message={list.error} />
      <Advanced>
        <div className="kd-fieldgrid">
          <div className="flex flex-col">
            <TextField {...lp("키(선택)", "ai.local.api_key")} type="password" hint="키를 요구하는 서버만 넣습니다" value={keyInput} placeholder={masked} onChange={onKey} />
            {keyAction}
          </div>
        </div>
      </Advanced>
      {/* PC 밖으로 나가지 않는다는 말은 주소가 이 PC 이고 모델도 이 PC 에서 돌 때만 (다른 컴퓨터 주소면 그 컴퓨터로, Ollama 클라우드 모델이면 ollama.com 으로 간다) */}
      {isCloudModelName(value.model)
        ? <Note tone="warn">고른 모델({value.model})은 Ollama 클라우드에서 돌아 문서 내용이 인터넷(ollama.com)으로 나갑니다. 보내기 전 자동 가림을 거치고, 폐쇄망 모드에서는 쓸 수 없습니다. 문서를 이 PC 안에 두려면 이름 끝에 cloud 가 없는 모델을 고르세요.</Note>
        : !value.base_url.trim() || isThisPcUrl(value.base_url)
        ? <Note tone="ok">이 PC 안(127.0.0.1)으로만 묻고 답해 문서가 PC 밖으로 나가지 않습니다. 폐쇄망 모드에서도 됩니다.</Note>
        : <Note tone="warn">이 PC 주소(http://127.0.0.1 또는 http://localhost 로 시작)가 아닙니다. 다른 컴퓨터의 주소라면 문서 내용이 그 컴퓨터로 갑니다. 기관이 운영하는 서버는 기관 AI 서버 갈래에 넣으세요.</Note>}
    </>
  );
}
