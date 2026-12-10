/** 이 PC 안 AI — 추천 모델 받기·가진 파일 가져오기·고르기·미리 올려 두기 */

import { useCallback, useEffect, useState } from "react";
import { Download, FileUp, Flame, Square, Trash2 } from "lucide-react";
import type { LlmCatalogItem } from "../../lib/contract";
import { useApp } from "../../state/app";
import { rpc, errorText, isAbort } from "../../lib/rpc";
import { downloadModel, importModelFile, stopModelDownload, stopModelImport, useModelDownload, useModelImport } from "../../lib/model-download";
import { FILTERS, pickFiles } from "../../lib/native";
import { baseName, fileSize, num } from "../../lib/format";
import { useTask } from "../../hooks/useTask";
import { Button } from "../ui/Button";
import { ConfirmRemove } from "../ui/ConfirmRemove";
import { Field, Seg, SelectField } from "../common/Field";
import { ErrorLine, Note, StatusLine, Working } from "../common/Status";
import { Advanced } from "./dirty";

interface Props {
  modelPath: string;
  contextSize: number;
  gpu: "auto" | "off";
  onChange: (p: { model_path?: string; context_size?: number; gpu?: "auto" | "off" }) => void;
  /** 화면의 내장 모델 설정이 저장된 것과 같은가: 미리 올려 두기는 저장된 설정으로 올린다 */
  saved: boolean;
}

export function EmbeddedModels({ modelPath, contextSize, gpu, onChange, saved }: Props) {
  const { settings, toast } = useApp();
  const offline = settings?.privacy.offline;
  const [catalog, setCatalog] = useState<LlmCatalogItem[]>([]);
  const [files, setFiles] = useState<Array<{ path: string; name: string; size: number }>>([]);
  // 받는 중인 것은 화면 밖에 둔다: 다른 갈래를 골랐다 돌아와도 진행이 보이고 멈출 수 있게
  const down = useModelDownload();
  const [error, setError] = useState("");
  const warm = useTask<{ gpu: string | false; context_size: number }>();
  // 가져오기는 수 GB 를 복사한다: 도는 동안 단추를 막고 진행·멈추기를 보인다 (또 누르면 같은 임시 파일에 겹쳐 써 실패했다).
  // 받기처럼 화면 밖에 둔다: 갈래를 옮겼다 돌아와도 진행이 보이고 단추가 막혀 있게
  const imp = useModelImport();
  const [impError, setImpError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [c, l] = await Promise.all([rpc("llm_catalog", {}), rpc("llm_list", {})]);
      setCatalog(c);
      setFiles(l);
    } catch (e) { setError(errorText(e)); }
  }, []);
  // 처음 열 때, 받기·가져오기가 시작·끝날 때마다 (이 칸이 내려간 사이에 끝났거나 다른 곳에서 받은 것도 목록에 보이게)
  const downId = down?.id;
  const impPath = imp?.path;
  useEffect(() => { void refresh(); }, [refresh, downId, impPath]);

  const pathOf = (item: LlmCatalogItem) => files.find((f) => f.name === item.file)?.path;

  const download = async (item: LlmCatalogItem) => {
    setError("");
    try {
      const r = await downloadModel(item.id);
      onChange({ model_path: r.path });
      toast(`${item.name} 모델을 받았습니다. 저장을 누르면 이 모델을 씁니다.`, "success");
    } catch (e) {
      if (isAbort(e)) toast("받기를 멈췄습니다. 다시 받기를 누르면 받은 데까지 이어서 받습니다.", "info");
      else setError(errorText(e));
    }
  };

  const importFile = async () => {
    const [p] = await pickFiles({ multiple: false, filters: FILTERS.gguf });
    if (!p) return;
    setError("");
    setImpError("");
    try {
      const r = await importModelFile(p);
      onChange({ model_path: r.path });
    } catch (e) {
      setImpError(isAbort(e) ? "멈췄습니다" : errorText(e));
    }
  };

  const remove = async (path: string) => {
    try { await rpc("llm_delete", { path }); if (path === modelPath) onChange({ model_path: "" }); void refresh(); }
    catch (e) { setError(errorText(e)); }
  };

  const extra = files.filter((f) => !catalog.some((c) => c.file === f.name));

  return (
    <div className="flex flex-col gap-4">
      <div className="kd-rows">
        {catalog.map((item) => {
          const have = pathOf(item);
          const using = !!have && have === modelPath;
          const busy = down?.id === item.id;
          return (
            <div key={item.id} className="kd-row items-start">
              <span className="kd-row-main">
                <span className="kd-row-title flex flex-wrap items-center gap-1.5">
                  {item.name}
                  {item.recommended && <span className="kd-badge" data-tone="accent">추천</span>}
                  {using && <span className="kd-badge" data-tone="ok">쓰는 중</span>}
                </span>
                <span className="kd-row-desc block kd-num">{item.size_gb}GB · 메모리 {item.ram_gb}GB 이상 · {item.license}</span>
                <span className="kd-small block mt-0.5" style={{ color: "var(--color-text-secondary)" }}>{item.description}</span>
                {busy && <span className="block mt-1.5"><StatusLine tone="busy">{down?.p?.message || "받는 중"}</StatusLine></span>}
                {!have && !busy && item.part && <span className="kd-small block mt-1 kd-num">받다 만 조각 {fileSize(item.part.size)} · 이어 받기를 누르면 여기서부터 받습니다</span>}
              </span>
              <span className="kd-row-aside">
                {have ? (
                  <>
                    {!using && <Button size="sm" variant="secondary" onClick={() => onChange({ model_path: have })}>이 모델 쓰기</Button>}
                    <ConfirmRemove ask="모델 파일을 지울까요?" onConfirm={() => void remove(have)}>
                      {(open) => <button type="button" className="kd-icon-btn" onClick={open} aria-label={`${item.name} 지우기`} data-tip={`받은 모델 파일(${item.size_gb}GB)을 이 PC에서 지웁니다. 다시 쓰려면 다시 받아야 합니다`}><Trash2 size={14} /></button>}
                    </ConfirmRemove>
                  </>
                ) : busy ? (
                  <Button size="sm" variant="ghost" onClick={stopModelDownload} data-tip="받은 데까지 남겨 두고 멈춥니다. 다시 받으면 이어서 받습니다"><Square size={13} /> 멈추기</Button>
                ) : (
                  <>
                    <Button size="sm" variant="secondary" disabled={!!down || offline} title={offline ? "폐쇄망 모드에서는 받지 않습니다" : undefined} onClick={() => void download(item)} data-tip={offline ? undefined : item.part ? "받은 데까지 이어서 받습니다" : `${item.size_gb}GB를 한 번 받습니다`}>
                      <Download size={13} /> {item.part ? "이어 받기" : "받기"}
                    </Button>
                    {item.part && (
                      <ConfirmRemove ask="받다 만 조각을 지울까요?" onConfirm={() => void remove(item.part!.path)}>
                        {(open) => <Button size="sm" variant="ghost" disabled={!!down} onClick={open} data-tip="받다 만 조각을 지워 디스크 공간을 비웁니다. 다시 받으면 처음부터 받습니다"><Trash2 size={13} /> 조각 지우기</Button>}
                      </ConfirmRemove>
                    )}
                  </>
                )}
              </span>
            </div>
          );
        })}
        {extra.map((f) => (
          <div key={f.path} className="kd-row">
            <span className="kd-row-main">
              <span className="kd-row-title flex items-center gap-1.5">{f.name}{f.path === modelPath && <span className="kd-badge" data-tone="ok">쓰는 중</span>}</span>
              <span className="kd-row-desc block">가져온 모델 · {fileSize(f.size)}</span>
            </span>
            <span className="kd-row-aside">
              {f.path !== modelPath && <Button size="sm" variant="secondary" onClick={() => onChange({ model_path: f.path })}>이 모델 쓰기</Button>}
              <ConfirmRemove ask="모델 파일을 지울까요?" onConfirm={() => void remove(f.path)}>
                {(open) => <button type="button" className="kd-icon-btn" onClick={open} aria-label={`${f.name} 지우기`} data-tip="앱에 가져온 모델 파일을 이 PC에서 지웁니다. 다시 쓰려면 파일을 다시 가져와야 합니다"><Trash2 size={14} /></button>}
              </ConfirmRemove>
            </span>
          </div>
        ))}
      </div>
      {offline && <Note tone="info">폐쇄망 모드라 인터넷에서 받지 않습니다. 인터넷이 되는 PC에서 받은 모델 파일을 USB로 옮겨 가져오세요.</Note>}
      <div><Button variant="secondary" disabled={!!imp} onClick={() => void importFile()} data-tip="다른 PC에서 받아 USB로 옮긴 모델 파일(.gguf)을 씁니다"><FileUp size={14} /> 가진 모델 파일 가져오기</Button></div>
      {imp && <Working label="모델 파일 가져오는 중" progress={imp.p} onCancel={stopModelImport} />}
      <ErrorLine message={impError} />
      {modelPath && <p className="kd-small kd-muted">고른 모델: {baseName(modelPath)}</p>}
      <ErrorLine message={error} />

      <Advanced>
        <div className="flex flex-wrap items-start gap-4">
          <div style={{ width: 220 }}>
            <SelectField label="한 번에 읽는 글 양" hint="길게 할수록 긴 문서를 한 번에 보지만 메모리를 더 씁니다." value={String(contextSize)} onChange={(v) => onChange({ context_size: Number(v) })}
              options={([[4096, "보통"], [8192, "길게"], [16384, "더 길게"], [32768, "아주 길게"]] as const).map(([n, l]) => ({ value: String(n), label: `${l} (${num(n)})` }))} />
          </div>
          <Field label="그래픽 칩"><Seg label="그래픽 칩" value={gpu} onChange={(v) => onChange({ gpu: v })} options={[{ value: "auto", label: "있으면 쓰기" }, { value: "off", label: "쓰지 않기" }]} /></Field>
        </div>
        <p className="kd-small kd-muted">괄호 안 숫자는 AI가 글을 나눠 세는 조각(토큰) 수입니다. 그래픽 칩(GPU)이 없으면 저절로 CPU로 돌립니다. 가져올 모델 파일은 .gguf 형식입니다.</p>
      </Advanced>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="ghost" disabled={warm.busy || !modelPath || !saved} onClick={() => void warm.run(() => rpc("ai_warmup", {}))} data-tip={saved ? "처음 쓸 때 기다리지 않도록 모델을 메모리에 올립니다" : "고른 모델을 먼저 저장하면 올릴 수 있습니다"}><Flame size={14} /> {warm.busy ? "올리는 중" : "미리 올려 두기"}</Button>
      </div>
      {warm.result && <Note tone="ok">준비됐습니다. {warm.result.gpu ? "그래픽 칩으로 돌립니다." : "그래픽 칩 없이 돌립니다."}</Note>}
      <ErrorLine message={warm.error} />
    </div>
  );
}
