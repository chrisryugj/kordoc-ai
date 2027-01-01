use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{oneshot, Mutex, RwLock};
use tokio::time::timeout;

use tauri::{Emitter, Manager};

use super::diagnostics::{summarize_response, summarize_value};
use super::hung::{fingerprint, hung_words, killer_words, Ended, HangBook, ENGINE_RESET_CALL};
use super::protocol::{JsonRpcRequest, JsonRpcResponse};
use crate::error::{AppError, AppResult};

type Pending = Arc<std::sync::Mutex<HashMap<u64, oneshot::Sender<JsonRpcResponse>>>>;
/// 엔진 입력으로 보낼 줄을 받는 곳 (엔진 세대, 보내기). 세대는 옛 엔진의 stdout 스레드가 새 엔진의 입력을 닫지 않게
type Input = Arc<std::sync::Mutex<Option<(u64, Sender<Vec<u8>>)>>>;

/// Node 사이드카 프로세스 관리 + JSON-RPC 다중 호출.
///
/// v1 은 호출을 한 줄로 직렬화해서(AI 답 하나 기다리는 동안 미리보기·변환이 다 막힘)
/// v2 는 응답 id 로 갈라 받는다: 요청마다 oneshot 을 pending 표에 걸고,
/// stdout 읽는 OS 스레드가 id 를 보고 해당 oneshot 으로 넘긴다.
/// 알림(id 없음: progress·ai_token·watch_event)은 Tauri 이벤트 `sidecar:notify` 로 그대로.
///
/// stdout 은 tokio async pipe 대신 OS 스레드 blocking 읽기 — Windows 에서 async reader 가
/// 몇 번 읽은 뒤 깨어나지 않던 문제(v1 실측) 때문에 유지.
/// stdin 쓰기도 전용 OS 스레드(`spawn_writer`)가 한다: 엔진이 멈춰 안 읽으면 파이프가 차서 쓰기가 끝없이 막히는데,
/// 그것을 async 작업 스레드에서 잠금을 쥐고 하면 다른 호출과 앱 끄기(stop)까지 그 잠금을 기다리며 같이 멈췄다.
pub struct SidecarManager {
    child: std::sync::Mutex<Option<std::process::Child>>,
    stdin: Input,
    pending: Pending,
    start_lock: Mutex<()>,
    status: Arc<RwLock<SidecarStatus>>,
    next_id: AtomicU64,
    app_handle: RwLock<Option<tauri::AppHandle>>,
    /// 엔진을 켤 때마다 오른다. 옛 엔진의 stdout 스레드가 뒤늦게 끝나면서 새 엔진의 대기 표·상태를 건드리지 않게
    generation: Arc<AtomicU64>,
    /// ping 답을 받아 켜짐을 확인한 엔진의 세대 (화면이 한 번 다시 켜짐에 여러 길로 온 알림을 하나로 묶는다: sidecar_generation)
    ready_generation: AtomicU64,
    /// 마지막으로 엔진을 켠 때 (겹쳐 온 다시 켜기를 하나로)
    last_start: std::sync::Mutex<Option<Instant>>,
    /// 엔진을 멈추게 했을 호출 장부 (멈춤 감시가 다시 켤 때 그 호출은 다시 보내지 않게 알리고, 잇달아 멈추게 하면 막는다)
    hang: HangBook,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum SidecarStatus {
    Stopped,
    Starting,
    Ready,
    Error(String),
}

/// 응답 대기 상한(초). 묶음 변환·검색·수합처럼 파일 수만큼 늘어나는 작업이 거짓으로 끊기지 않게 기본을 넉넉히 둔다.
/// AI·셀프테스트는 내장 모델이 CPU 에서 수 분이라 더 길게, 엔진 켜짐 확인(ping)만 짧게.
fn timeout_for(method: &str) -> u64 {
    if method == "ping" {
        return 120;
    }
    // 파일 수만큼 늘어나는 묶음 작업: 한글 문서 수백 개를 PDF 로 바꾸면 30분을 넘는다. 30분에 끊으면 하던 일이 날아가고
    // 처음부터 다시 해야 한다. 멈추는 것은 화면의 멈추기 단추로 (AI 도구 실행도 안에서 묶음 작업을 부른다)
    // 내장 AI 모델 받기(2.5~5GB)도 여기: 느린 회선에서는 1시간을 넘는다. 폐쇄망의 모델 가져오기(USB·공유 드라이브)도 같은 크기라 느린 매체면 30분을 넘는다
    // 묶음인지를 "ai_" 보다 먼저 본다: 문서마다 모델을 부르는 항목 뽑기(ai_extract)가 답 하나짜리 AI 호출의 1시간에 끊겼다
    if method.ends_with("_batch") || matches!(method, "llm_download" | "llm_import" | "models_import") || BATCH_METHODS.contains(&method) {
        return 6 * 3600;
    }
    if method.starts_with("ai_") || method == "engine_selftest" {
        return 3600;
    }
    // 한 파일이라도 쪽 수만큼 늘어나는 글자 읽기(OCR): 긴 스캔·AI OCR(쪽마다 모델 한 번)은 30분을 넘는다.
    // 멈춘 엔진은 ping 감시(HUNG_AFTER)가 따로 잡으므로 상한은 넉넉히
    if matches!(method, "ocr" | "convert" | "to_hwpx") {
        return 6 * 3600;
    }
    1800
}

/// 시간 초과로 끊었을 때 화면에 보일 문장 (할 일까지)
fn timeout_message(method: &str) -> &'static str {
    match method {
        "ping" => "문서 엔진이 제때 켜지지 않았습니다. 앱을 다시 켜세요.",
        // 받기에는 줄일 파일이 없다. 받던 조각은 엔진이 남겨 두어 다음 받기가 거기서 잇는다
        "llm_download" => "모델 받기가 너무 오래 걸려 멈췄습니다. 다시 받기를 누르면 받은 데까지 이어서 받습니다.",
        "llm_import" | "models_import" => "모델 가져오기가 너무 오래 걸려 멈췄습니다. 모델 파일을 이 PC의 폴더로 먼저 복사한 뒤 그곳에서 다시 가져오세요.",
        "ocr" | "convert" | "to_hwpx" => "글자 읽기가 너무 오래 걸려 멈췄습니다. 쪽 범위를 나누거나 PDF 나누기로 쪽을 줄인 뒤 다시 시도하세요.",
        _ => "작업이 너무 오래 걸려 멈췄습니다. 파일 수를 줄이거나 다시 시도하세요.",
    }
}

/// 호출이 걸려 있는 동안 엔진 주 스레드가 살아 있는지 보는 간격과, ping 답을 기다리는 한도.
/// 무거운 일(pdf.js·rhwp·OCR)은 작업자 스레드에서 돌아 주 스레드는 그동안에도 ping 에 답한다. 주 스레드에 남은 동기 일
/// (실측: 800쪽 PDF 읽기 20초, 작업자로 옮기기 전)이 정상적으로 길어져도 죽이지 않게 한도를 넉넉히 둔다
const WATCH_EVERY: Duration = Duration::from_secs(15);
const HUNG_AFTER: Duration = Duration::from_secs(120);

/// 답을 기다리는 상한을 나눠 세는 간격. Windows 의 시계(QueryPerformanceCounter)는 절전한 시간도 세어 한 번에 기다리면 밤새 절전한 PC 가
/// 깨자마자 상한이 지난다: 10분 일한 묶음 변환이 "너무 오래 걸려 멈췄습니다"로 취소되고, 답하던 엔진이 멈춘 것으로 보여 다시 켜졌다
const AWAKE_STEP: Duration = Duration::from_secs(15);

/// 깨어 있는 시간으로 limit 까지 기다린다 (절전은 그것이 걸린 한 간격으로만 센다). 넘으면 Err
async fn awake_timeout<F: std::future::Future>(limit: Duration, fut: F) -> Result<F::Output, ()> {
    let mut fut = std::pin::pin!(fut);
    let mut left = limit;
    while !left.is_zero() {
        let step = left.min(AWAKE_STEP);
        if let Ok(out) = timeout(step, &mut fut).await {
            return Ok(out);
        }
        left -= step;
    }
    Err(())
}

/// 넣은 파일 수만큼 오래 걸리는 메서드 (이름이 _batch 로 끝나는 것 말고)
const BATCH_METHODS: [&str; 21] = [
    "collect_gather", "collect_run", "search_files", "inbox_add", "style_apply", "mail_merge", "merge_files", "bundle_pdf",
    "pdf_compose", "pdf_to_images", "print_files", "receipt_read", "org_corpus_add", "template_add", "agent_tool_run", "images_to_hwpx",
    // 용량 줄이기: 한도를 주면 그림 줄이기 세 단계·쪽을 그림으로 두 단계를 모든 쪽에 한다 (쪽 수에 비례, 스캔 5,000쪽이면 맥북에서 34분)
    "ai_extract", "collect_fields", "pdf_shrink", "values_scan", "values_replace",
];

/// 엔진을 다시 켰을 때 화면에 보내는 이벤트 (화면 src/state/app.tsx 가 듣고 폴더 지켜보기를 다시 건다)
const ENGINE_RESTARTED: &str = "sidecar:restarted";

/// 편집기 중계 페이지가 개발 화면 서버(127.0.0.1·localhost)를 부모로 받는 엔진 표지 (node-sidecar/src/core/editor-server 와 같은 이름)
const EDITOR_DEV_ENV: &str = "KORDOC_EDITOR_DEV";

/// 엔진이 죽었거나 아직 안 켜졌을 때. 프론트(src/lib/rpc.ts DEAD)가 "프로세스 종료" 글자를 보고 엔진을 다시 켜서 한 번 더 부른다
const ENGINE_STOPPED: &str = "문서 엔진이 멈췄습니다(프로세스 종료). 잠시 뒤 다시 시도하세요. 계속되면 앱을 다시 켜세요.";

/// 시간 초과된 호출을 엔진에서도 멈추는 요청. id 를 꼭 싣는다 (없으면 router 가 돌던 작업을 전부 취소한다)
fn cancel_request(id: u64, target: u64) -> JsonRpcRequest {
    JsonRpcRequest::new(id, "cancel", Some(serde_json::json!({ "id": target })))
}

/// 줄 하나 읽기. UTF-8 이 아닌 줄(한국어 Windows 에서 네이티브 모듈이 CP949 로 쓴 로그 등)은 깨진 글자로 바꿔 넘기고
/// 계속 읽는다. 끝(EOF)·읽기 오류에서만 None: 읽기를 멈추면 파이프가 차서 Node 가 쓰다가 멈춘다.
fn read_line_lossy(reader: &mut impl std::io::BufRead) -> Option<String> {
    let mut buf = Vec::new();
    match reader.read_until(b'\n', &mut buf) {
        Ok(0) | Err(_) => None,
        Ok(_) => {
            while matches!(buf.last(), Some(b'\n' | b'\r')) {
                buf.pop();
            }
            Some(String::from_utf8(buf).unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
        }
    }
}

/// 읽지 못한 답을 기다리던 호출이 받는 오류. 화면이 다시 보내는 표지("프로세스 종료")를 넣지 않는다: 같은 답이 또 온다
const ENGINE_UNREADABLE: &str = "문서 엔진의 답을 읽지 못했습니다. 다시 시도하고, 같은 문서에서 계속되면 한글에서 열어 다른 이름으로 저장한 뒤 그 파일로 해 보세요.";

/// 짝 없는 서로게이트 이스케이프(`\ud800`~`\udfff`)를 `\ufffd` 로 바꾼 줄 (바꿀 것이 없으면 None). 역슬래시는 JSON 글 안에만 있다.
/// 엔진은 응답의 글 값만 고쳐 보내고(main.ts wellFormed) 객체 열쇠는 그대로 낸다: 글자 중간에서 잘린 칸 이름이 열쇠인 답을 serde_json 이 거절했다
fn mend_surrogates(line: &str) -> Option<String> {
    let b = line.as_bytes();
    let unit = |i: usize| -> Option<u16> {
        let hex = (b.get(i) == Some(&b'\\') && b.get(i + 1) == Some(&b'u')).then(|| line.get(i + 2..i + 6)).flatten()?;
        hex.bytes().all(|c| c.is_ascii_hexdigit()).then(|| u16::from_str_radix(hex, 16).ok()).flatten()
    };
    let mut out = String::new();
    let (mut i, mut from) = (0, 0);
    while i < b.len() {
        if b[i] != b'\\' {
            i += 1;
            continue;
        }
        match unit(i) {
            Some(hi) if (0xD800..0xDC00).contains(&hi) && unit(i + 6).is_some_and(|lo| (0xDC00..0xE000).contains(&lo)) => i += 12,
            Some(u) if (0xD800..0xE000).contains(&u) => {
                out.push_str(&line[from..i]);
                out.push_str("\\ufffd");
                i += 6;
                from = i;
            }
            Some(_) => i += 6,
            None => i += 2,
        }
    }
    (from > 0).then(|| out + &line[from..])
}

/// 엔진 stdout 한 줄을 응답·알림으로 읽는다. 짝 없는 서로게이트 때문에 못 읽은 줄은 고쳐 다시 읽고, 그래도 못 읽으면(128겹 넘는 값 등)
/// 줄 머리의 id 로 그 호출에 오류 답을 만들어 준다: 버리기만 하면 기다리던 호출이 응답 상한(30분~6시간)까지 매달렸다.
/// 엔진은 응답을 `{"jsonrpc":"2.0","id":<숫자>,…` 차례로 쓴다(main.ts writeResponse). id 를 못 찾으면(알림·엔진 것이 아닌 줄) None
fn parse_line(line: &str) -> Option<JsonRpcResponse> {
    let err = match serde_json::from_str::<JsonRpcResponse>(line) {
        Ok(r) => return Some(r),
        Err(e) => e,
    };
    if let Some(r) = mend_surrogates(line).and_then(|mended| serde_json::from_str::<JsonRpcResponse>(&mended).ok()) {
        return Some(r);
    }
    tracing::warn!("[sidecar] stdout 파싱 실패: {} ({}B)", err, line.len());
    let rest = line.strip_prefix(r#"{"jsonrpc":"2.0","id":"#)?;
    let id = rest[..rest.find(|c: char| !c.is_ascii_digit()).unwrap_or(rest.len())].parse().ok()?;
    Some(JsonRpcResponse::failed(id, ENGINE_UNREADABLE))
}

/// 엔진 입력을 쓰는 스레드. 보내기(Sender)가 버려지면 남은 줄을 다 쓰고 stdin 을 닫는다(엔진은 스스로 끝난다).
/// 쓰다 실패하면(엔진 종료) 받는 쪽을 버려 그 뒤의 보내기는 바로 실패한다
fn spawn_writer(mut stdin: impl Write + Send + 'static) -> std::io::Result<Sender<Vec<u8>>> {
    let (tx, rx) = std::sync::mpsc::channel::<Vec<u8>>();
    std::thread::Builder::new().name("sidecar-stdin".into()).spawn(move || {
        while let Ok(line) = rx.recv() {
            if let Err(e) = stdin.write_all(&line).and_then(|_| stdin.flush()) {
                tracing::warn!("[sidecar] stdin 쓰기 실패: {}", e);
                return;
            }
        }
    })?;
    Ok(tx)
}

/// Windows resource_dir 이 `\\?\C:\…` 로 오면 Node 가 import.meta.url 을 이상하게 만든다 — 접두어만 뗀다
fn plain_path(p: PathBuf) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        if !rest.starts_with("UNC\\") {
            return PathBuf::from(rest);
        }
    }
    p
}

impl SidecarManager {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            child: std::sync::Mutex::new(None),
            stdin: Arc::new(std::sync::Mutex::new(None)),
            pending: Arc::new(std::sync::Mutex::new(HashMap::new())),
            start_lock: Mutex::new(()),
            status: Arc::new(RwLock::new(SidecarStatus::Stopped)),
            next_id: AtomicU64::new(1),
            app_handle: RwLock::new(None),
            generation: Arc::new(AtomicU64::new(0)),
            ready_generation: AtomicU64::new(0),
            last_start: std::sync::Mutex::new(None),
            hang: HangBook::default(),
        })
    }

    /// 켜짐을 확인한 엔진의 세대 (아직 한 번도 못 켰으면 0). 켜는 중인 새 엔진은 ping 답을 받기 전까지 세지 않는다
    pub fn ready_generation(&self) -> u64 {
        self.ready_generation.load(Ordering::SeqCst)
    }

    /// 엔진에 걸어 둔 호출이 아직 답을 기다리는가 (창 없이 켜진 앱을 끄기 전에 본다: 도는 일을 같이 죽이지 않게)
    pub fn busy(&self) -> bool {
        !self.pending.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
    }

    fn child_alive(&self) -> bool {
        let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
        guard.as_mut().map(|c| matches!(c.try_wait(), Ok(None))).unwrap_or(false)
    }

    pub async fn set_app_handle(&self, handle: tauri::AppHandle) {
        *self.app_handle.write().await = Some(handle);
    }

    pub async fn start(&self) -> AppResult<()> {
        let result = self.start_inner().await;
        if let Err(e) = &result {
            // 켜지 못했으면 "켜는 중"에 머물지 않게 오류 상태로 둔다. 그대로 두면 화면은 끝없이 "켜는 중"이고
            // (백신이 막았는지 확인하라는 안내가 안 보인다) 다시 켜기도 먹지 않는다(오류·멈춤일 때만 다시 켠다)
            *self.status.write().await = SidecarStatus::Error(e.to_string());
        }
        result
    }

    async fn start_inner(&self) -> AppResult<()> {
        let _guard = self.start_lock.lock().await;
        // 엔진이 죽으면 기다리던 호출마다 다시 켜기를 부른다. 차례로 다 돌리면 앞사람이 방금 켠 엔진을 뒷사람이 다시 죽여
        // 앞사람의 재시도가 "엔진이 멈췄습니다"로 끝난다 → 방금(2초 안) 켜졌고 살아 있으면 그대로 쓴다
        let fresh = self.last_start.lock().unwrap_or_else(|e| e.into_inner()).map(|t| t.elapsed() < Duration::from_secs(2)).unwrap_or(false);
        if fresh && *self.status.read().await == SidecarStatus::Ready && self.child_alive() {
            return Ok(());
        }
        // 세대를 먼저 올린 뒤 끈다: 끄고 나서 올리면 그 사이 끝난 옛 엔진의 stdout 스레드가 아직 제 세대로 보고 새 엔진의
        // 상태(Starting)를 "프로세스 종료됨"으로 덮거나 새 엔진의 ping 대기를 지웠다
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        self.kill_child();
        *self.status.write().await = SidecarStatus::Starting;

        let handle = self.app_handle.read().await.clone();
        let (sidecar_dir, entry) = self.locate_sidecar(handle.as_ref())?;
        let node = Self::locate_node(handle.as_ref())?;
        tracing::info!("Starting sidecar: {:?} {:?} (cwd {:?})", node, entry, sidecar_dir);

        let mut cmd = std::process::Command::new(&node);
        cmd.arg(&entry)
            .current_dir(&sidecar_dir)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove(EDITOR_DEV_ENV);
        // 개발 빌드만: 화면이 개발 서버(127.0.0.1:5173)에서 떠서 편집기 중계 페이지가 그 출처를 부모로 받아야 한다.
        // 설치본은 지운 채로 띄워 사용자 환경 변수로도 켜지지 않는다 (core/editor-server devParents)
        if cfg!(debug_assertions) {
            cmd.env(EDITOR_DEV_ENV, "1");
        }
        if let Some(h) = handle.as_ref() {
            if let Ok(dir) = h.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&dir);
                cmd.env("KORDOC_AI_DATA_DIR", plain_path(dir));
            }
        }
        if let Some(key) = crate::secrets::settings_key() {
            cmd.env("KORDOC_SECRET_KEY", key);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn().map_err(|e| {
            tracing::error!("사이드카 실행 실패 {:?} (cwd {:?}): {}", node, sidecar_dir, e);
            AppError::Sidecar(spawn_error_text(&e))
        })?;
        let stdin = child.stdin.take().ok_or_else(|| AppError::Sidecar("문서 엔진을 켜지 못했습니다. 앱을 다시 켜세요.".into()))?;
        let stdout = child.stdout.take().ok_or_else(|| AppError::Sidecar("문서 엔진을 켜지 못했습니다. 앱을 다시 켜세요.".into()))?;

        if let Some(stderr) = child.stderr.take() {
            let h = handle.clone();
            std::thread::Builder::new()
                .name("sidecar-stderr".into())
                .spawn(move || {
                    let mut reader = std::io::BufReader::new(stderr);
                    while let Some(line) = read_line_lossy(&mut reader) {
                        tracing::info!(target: "sidecar::stderr", "{}", line);
                        if let Some(h) = h.as_ref() {
                            let _ = h.emit("sidecar:log", &line);
                        }
                    }
                })?;
        }

        let pending = Arc::clone(&self.pending);
        let status = Arc::clone(&self.status);
        let current = Arc::clone(&self.generation);
        let input = Arc::clone(&self.stdin);
        let h = handle.clone();
        std::thread::Builder::new()
            .name("sidecar-stdout".into())
            .spawn(move || {
                let mut reader = std::io::BufReader::new(stdout);
                while let Some(line) = read_line_lossy(&mut reader) {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let Some(resp) = parse_line(trimmed) else { continue };
                    if resp.is_notification() {
                        if let Some(h) = h.as_ref() {
                            let method = resp.method.clone().unwrap_or_default();
                            let params = resp.params.clone().unwrap_or_default();
                            let _ = h.emit("sidecar:notify", serde_json::json!({ "method": method, "params": params }));
                        }
                        continue;
                    }
                    if let Some(id) = resp.id {
                        let tx = pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
                        match tx {
                            Some(tx) => {
                                let _ = tx.send(resp);
                            }
                            None => tracing::warn!("[sidecar] 주인 없는 응답 id={}", id),
                        }
                    }
                }
                // 그새 새 엔진이 켜졌으면 이 스레드는 옛 엔진 것이다: 새 엔진의 대기 표·상태는 건드리지 않는다
                if current.load(Ordering::SeqCst) != generation {
                    tracing::info!("stdout reader thread exiting (옛 엔진)");
                    return;
                }
                // 프로세스 종료: 입력부터 막고(뒤에 온 호출이 바로 "엔진이 멈췄습니다"를 받게) 기다리던 호출을 전부 깨운다 (sender drop → 수신 측 오류).
                // 거꾸로 하면 그 틈에 들어온 호출은 깨워 줄 이가 없어 시간 초과(30분)까지 기다린다
                {
                    let mut input = input.lock().unwrap_or_else(|e| e.into_inner());
                    if input.as_ref().is_some_and(|(g, _)| *g == generation) {
                        *input = None;
                    }
                }
                // 쓰기 직전에 세대를 다시 본다 (위 확인 뒤에 새 엔진이 켜지기 시작했을 수 있다). 잠금을 쥔 채 보므로
                // 새 엔진의 대기(ping)·상태(Starting)는 이 확인 전에 들어왔으면 세대가 이미 바뀌어 있다
                {
                    let mut p = pending.lock().unwrap_or_else(|e| e.into_inner());
                    if current.load(Ordering::SeqCst) != generation {
                        return;
                    }
                    p.clear();
                }
                if let Ok(mut s) = status.try_write() {
                    if current.load(Ordering::SeqCst) == generation && (*s == SidecarStatus::Ready || *s == SidecarStatus::Starting) {
                        *s = SidecarStatus::Error("프로세스 종료됨".into());
                    }
                }
                tracing::info!("stdout reader thread exiting");
            })?;

        *self.stdin.lock().unwrap_or_else(|e| e.into_inner()) = Some((generation, spawn_writer(stdin)?));
        *self.child.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);

        let pinged = Instant::now();
        match self.call("ping", None).await {
            Ok(resp) if resp.result.as_ref().and_then(|v| v.as_str()) == Some("pong") => {
                *self.status.write().await = SidecarStatus::Ready;
                self.ready_generation.store(generation, Ordering::SeqCst);
                // 막 켠 엔진은 답하고 있다 (멈춤 감시가 탓을 고를 때 이 뒤에 보낸 호출을 먼저 본다)
                self.hang.answered(pinged);
                *self.last_start.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
                tracing::info!("Sidecar ready");
                // 다시 켠 것이면 화면에 알린다. 폴더 지켜보기는 엔진 메모리에만 있어 화면이 기억한 목록으로 다시 거는데, 화면의 3초 주기
                // 상태 확인은 "켜는 중"을 못 보고 지나갈 수 있다 (멈춘 엔진을 watchdog 이 다시 켰고, 걸려 있던 호출이 다시 보내지 않는 것뿐일 때)
                if generation > 1 {
                    if let Some(h) = handle.as_ref() {
                        let _ = h.emit(ENGINE_RESTARTED, generation);
                    }
                }
                Ok(())
            }
            Ok(_) => {
                let msg = "문서 엔진이 켜졌지만 응답이 맞지 않습니다. 앱을 다시 켜고, 계속되면 앱을 다시 설치하세요.";
                *self.status.write().await = SidecarStatus::Error(msg.into());
                Err(AppError::Sidecar(msg.into()))
            }
            Err(e) => {
                *self.status.write().await = SidecarStatus::Error(e.to_string());
                Err(e)
            }
        }
    }

    /// 쓰기 스레드에 넘기기만 한다 (엔진이 안 읽어도 여기서 막히지 않는다)
    fn write_line(&self, request: &JsonRpcRequest) -> AppResult<()> {
        let mut line = serde_json::to_string(request)?;
        line.push('\n');
        let sent = {
            let guard = self.stdin.lock().unwrap_or_else(|e| e.into_inner());
            let (_, tx) = guard.as_ref().ok_or_else(|| AppError::Sidecar(ENGINE_STOPPED.into()))?;
            tx.send(line.into_bytes()).is_ok()
        };
        if !sent {
            // 쓰기 스레드가 쓰다 실패해 끝났다(엔진이 입력을 닫음). 프로세스가 살아 있으면 상태는 Ready 그대로라 다시 켜지지 않고(그 뒤 호출이 모두
            // 바로 실패), 쓰다 실패한 줄의 호출은 응답 상한까지 매달렸다. 더 보낼 길이 없는 엔진을 끝내 "엔진이 꺼짐" 길로 넘긴다:
            // stdout 스레드가 기다리던 호출을 깨우고 상태를 오류로 두어 화면의 다시 켜기가 먹는다 (기다리는 호출만 있을 때는 멈춤 감시의 ping 이 이 길을 탄다)
            if let Some(child) = self.child.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
                let _ = child.kill();
            }
            return Err(AppError::Sidecar(ENGINE_STOPPED.into()));
        }
        Ok(())
    }

    pub async fn call(&self, method: &str, params: Option<serde_json::Value>) -> AppResult<JsonRpcResponse> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        // 엔진을 멈추게 했을 호출 장부에 적는다 (ping·cancel 은 엔진을 멈추게 하지 않는다)
        let tracked = method != "ping" && method != "cancel";
        let fp = if tracked { fingerprint(method, params.as_ref()) } else { 0 };
        if tracked && self.hang.blocked(fp) {
            tracing::warn!("[sidecar] {} id={} 엔진을 잇달아 멈추게 한 요청이라 보내지 않음", method, id);
            return Err(AppError::Sidecar(killer_words(params.as_ref()).into()));
        }
        let request = JsonRpcRequest::new(id, method, params);

        // cancel 은 응답을 기다리지 않는다 (취소 대상이 끝나길 기다리면 의미가 없다)
        if method == "cancel" {
            self.write_line(&request)?;
            return Ok(JsonRpcResponse::synthetic(id, serde_json::json!({ "cancelled": true })));
        }

        let secs = timeout_for(method);
        let started = Instant::now();
        self.emit_runtime_log(format!("[sidecar.call] -> {} id={} params={}", method, id, summarize_value(request.params.as_ref())))
            .await;

        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).insert(id, tx);
        if tracked {
            self.hang.sent(id, fp);
        }
        if let Err(e) = self.write_line(&request) {
            self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
            if tracked {
                self.hang.finished(id, fp, false);
            }
            return Err(e);
        }

        let result = match awake_timeout(Duration::from_secs(secs), rx).await {
            Ok(Ok(resp)) => {
                if tracked {
                    self.hang.finished(id, fp, true);
                }
                Ok(resp)
            }
            // 멈춤 감시가 이 호출을 멈춤의 탓으로 표시했으면 화면이 다시 보내지 않는 문장으로 (spawn_watchdog)
            // 멈춤 감시가 다시 켤 때 걸려 있었으나 탓을 정하지 못한 호출도 다시 보내지 않는 문장으로
            Ok(Err(_)) => Err(AppError::Sidecar(
                match if tracked { self.hang.finished(id, fp, false) } else { Ended::Plain } {
                    Ended::Hung => hung_words(request.params.as_ref()),
                    Ended::Restarted => ENGINE_RESET_CALL,
                    Ended::Plain => ENGINE_STOPPED,
                }
                .into(),
            )),
            Err(_) => {
                if tracked {
                    self.hang.finished(id, fp, false);
                }
                self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
                // 엔진 쪽 작업도 멈춘다 (받을 곳이 없는데 계속 돌며 차선을 막지 않게). 못 보내도 그만
                let _ = self.write_line(&cancel_request(self.next_id.fetch_add(1, Ordering::SeqCst), id));
                tracing::warn!("[sidecar] {} id={} {}초 시간 초과, 취소 요청", method, id, secs);
                Err(AppError::Sidecar(timeout_message(method).into()))
            }
        };
        let elapsed = started.elapsed().as_secs_f32();
        match &result {
            Ok(resp) => self.emit_runtime_log(format!("[sidecar.call] <- {} {:.1}s {}", method, elapsed, summarize_response(resp))).await,
            Err(e) => self.emit_runtime_log(format!("[sidecar.call] !! {} {:.1}s {}", method, elapsed, e)).await,
        }
        result
    }

    /// 엔진 주 스레드가 막혔으면(큰 문서 정규식·그림 풀기처럼 끝나지 않는 동기 일) 죽이고 다시 켠다. 예전에는 시간 초과 때 cancel 만 보내고
    /// 다시 켜기는 프로세스가 죽었을 때만이라, 앱을 다시 켤 때까지 모든 호출이 30분씩 기다렸다.
    /// 호출이 걸려 있을 때만 ping 을 보내고, HUNG_AFTER 동안 답이 없을 때만 다시 켠다. ping 은 쓰기 스레드로 가서, 멈춘 엔진에 큰 요청을 쓰다
    /// 막혀 있어도 이것까지 막히지 않는다
    pub fn spawn_watchdog(self: &Arc<Self>) {
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::time::sleep(WATCH_EVERY).await;
                if !me.busy() || *me.status.read().await != SidecarStatus::Ready {
                    continue;
                }
                me.restart_if_hung(HUNG_AFTER).await;
            }
        });
    }

    /// 주 스레드가 wait 안에 ping 에 답하지 않으면 엔진을 다시 켠다(true). 다시 켜기 전에 멈춤을 불렀을 호출을 장부에 표시해,
    /// 그 호출은 "엔진이 멈췄습니다(프로세스 종료)" 대신 ENGINE_HUNG 으로 끝난다: 화면이 그 읽기 호출을 새 엔진에 그대로 다시 보내
    /// 새 엔진도 같은 자리에서 멈췄다. 멈춘 뒤에 보낸 호출은 예전대로 끝나 화면이 읽기 호출이면 한 번 더 보낸다
    async fn restart_if_hung(&self, wait: Duration) -> bool {
        let generation = self.generation.load(Ordering::SeqCst);
        let asked = Instant::now();
        let answered = self.answers_ping(wait).await;
        if self.generation.load(Ordering::SeqCst) != generation || !self.child_alive() {
            return false;
        }
        if answered {
            self.hang.answered(asked);
            return false;
        }
        let blamed = self.hang.blame(asked);
        tracing::warn!("[sidecar] {}초 동안 ping 에 답하지 않아 엔진을 다시 켭니다 (멈춤을 불렀을 호출 {}개)", wait.as_secs(), blamed);
        self.emit_runtime_log(format!("[sidecar] 엔진이 {}초 동안 답하지 않아 다시 켭니다", wait.as_secs())).await;
        if let Err(e) = self.start().await {
            tracing::error!("엔진 다시 켜기 실패: {}", e);
        }
        true
    }

    /// 주 스레드가 wait 안에 ping 에 답하는가. 답 없이 시간만 지났을 때만 false (엔진이 죽었거나 그새 다시 켜졌으면 true: 그건 다른 길이 맡는다).
    /// 실행 기록에는 남기지 않는다 (긴 일 동안 15초마다 줄이 쌓인다)
    async fn answers_ping(&self, wait: Duration) -> bool {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).insert(id, tx);
        let answered = self.write_line(&JsonRpcRequest::new(id, "ping", None)).is_err() || awake_timeout(wait, rx).await.is_ok();
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
        answered
    }

    pub async fn status(&self) -> SidecarStatus {
        let mut status_guard = self.status.write().await;
        if *status_guard == SidecarStatus::Ready {
            let crashed = {
                let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
                guard.as_mut().map(|c| matches!(c.try_wait(), Ok(Some(_)))).unwrap_or(false)
            };
            if crashed {
                *status_guard = SidecarStatus::Error("프로세스 종료됨".into());
            }
        }
        status_guard.clone()
    }

    pub async fn restart_if_crashed(&self) -> AppResult<()> {
        match self.status().await {
            SidecarStatus::Error(_) | SidecarStatus::Stopped => {
                tracing::info!("Sidecar crashed or stopped, restarting...");
                self.start().await
            }
            _ => Ok(()),
        }
    }

    fn kill_child(&self) {
        if let Some(mut child) = self.child.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        *self.stdin.lock().unwrap_or_else(|e| e.into_inner()) = None;
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }

    pub async fn stop(&self) {
        // stdin 을 닫으면 사이드카가 스스로 종료한다 (rl close → exit). 3초 안에 안 끝나면 kill.
        // (쓰기 스레드가 멈춘 엔진에 쓰다 막혀 있으면 닫히지 않는다: kill 하면 그 쓰기도 실패로 풀린다)
        *self.stdin.lock().unwrap_or_else(|e| e.into_inner()) = None;
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let exited = {
                let mut guard = self.child.lock().unwrap_or_else(|e| e.into_inner());
                guard.as_mut().map(|c| matches!(c.try_wait(), Ok(Some(_)))).unwrap_or(true)
            };
            if exited || Instant::now() >= deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        self.kill_child();
        *self.status.write().await = SidecarStatus::Stopped;
    }

    /// Node 런타임: 설치본은 리소스 폴더의 동봉 node, 개발은 src-tauri/resources/node → 시스템 node
    fn locate_node(handle: Option<&tauri::AppHandle>) -> AppResult<PathBuf> {
        let exe = if cfg!(windows) { "node.exe" } else { "node" };
        #[cfg(debug_assertions)]
        if let Ok(p) = std::env::var("KORDOC_NODE_PATH") {
            let p = PathBuf::from(p);
            if p.exists() {
                return Ok(p);
            }
        }
        if let Some(dir) = handle.and_then(|h| h.path().resource_dir().ok()) {
            let bundled = plain_path(dir).join("node").join(exe);
            if bundled.exists() {
                return Ok(bundled);
            }
        }
        #[cfg(debug_assertions)]
        for c in ["resources/node", "src-tauri/resources/node"] {
            let p = PathBuf::from(c).join(exe);
            if p.exists() {
                return Ok(p);
            }
        }
        // 시스템 Node 는 개발 실행에서만 — 설치본이 몰래 시스템 Node 로 돌면 묶음이 깨져도 개발 PC 에선 멀쩡해 보이고,
        // Node 가 없는 PC 에서만 터진다 (버전이 다른 Node 로 도는 것도 막는다)
        #[cfg(debug_assertions)]
        let which = if cfg!(windows) { "where" } else { "which" };
        #[cfg(debug_assertions)]
        if let Ok(out) = std::process::Command::new(which).arg("node").output() {
            if out.status.success() {
                if let Some(line) = String::from_utf8_lossy(&out.stdout).lines().next() {
                    let p = PathBuf::from(line.trim());
                    if p.exists() {
                        return Ok(p);
                    }
                }
            }
        }
        Err(AppError::Sidecar("문서 엔진 실행 파일(Node)이 없습니다. 앱을 다시 설치하세요.".into()))
    }

    /// (작업 폴더, 진입 파일). 설치본: <resources>/node-sidecar/dist/bundle.mjs.
    /// 개발: ../node-sidecar 의 tsc 출력(dist/main.js, node_modules 사용).
    fn locate_sidecar(&self, handle: Option<&tauri::AppHandle>) -> AppResult<(PathBuf, PathBuf)> {
        #[cfg(debug_assertions)]
        {
            let mut candidates: Vec<PathBuf> = vec![PathBuf::from("../node-sidecar"), PathBuf::from("node-sidecar")];
            if let Ok(dir) = std::env::var("KORDOC_SIDECAR_DIR") {
                candidates.insert(0, PathBuf::from(dir));
            }
            for c in candidates {
                if c.join("dist/main.js").exists() && c.join("node_modules").exists() {
                    return Ok((c, PathBuf::from("dist/main.js")));
                }
            }
        }
        if let Some(dir) = handle.and_then(|h| h.path().resource_dir().ok()) {
            let prod = plain_path(dir).join("node-sidecar");
            if prod.join("dist/bundle.mjs").exists() {
                return Ok((prod, PathBuf::from("dist/bundle.mjs")));
            }
        }
        Err(AppError::Sidecar("문서 엔진 파일이 없습니다. 앱을 다시 설치하세요.".into()))
    }

    async fn emit_runtime_log(&self, line: String) {
        tracing::info!(target: "sidecar::rpc", "{}", line);
        if let Some(handle) = self.app_handle.read().await.clone() {
            let _ = handle.emit("sidecar:log", &line);
        }
    }
}

/// 엔진을 띄우지 못한 까닭 → 화면 문장. 운영체제 영어 원문("Permission denied (os error 13)")을 문장 끝에 붙이지 않고
/// 까닭에 맞는 할 일을 적는다. 원문은 로그(tracing)에만 남는다. 모르는 까닭은 오류 번호만 덧붙인다
fn spawn_error_text(e: &std::io::Error) -> String {
    use std::io::ErrorKind;
    let head = "문서 엔진을 켜지 못했습니다.";
    match e.kind() {
        ErrorKind::NotFound => format!("{head} 엔진 실행 파일을 찾지 못했습니다. 백신 프로그램이 파일을 지웠거나 옮겼는지 확인하고, 앱을 다시 설치하세요."),
        ErrorKind::PermissionDenied => format!("{head} 엔진 실행 파일을 실행할 권한이 없습니다. 백신·기관 보안 프로그램이 막았는지 확인해 이 앱을 허용하고, 계속되면 정보화 담당자에게 문의하세요."),
        ErrorKind::OutOfMemory => format!("{head} 메모리가 부족합니다. 다른 프로그램을 닫고 앱을 다시 켜세요."),
        _ => match e.raw_os_error() {
            Some(code) => format!("{head} 백신 프로그램이 막았는지 확인하고, 계속되면 앱을 다시 설치하세요(오류 번호 {code})."),
            None => format!("{head} 백신 프로그램이 막았는지 확인하고, 계속되면 앱을 다시 설치하세요."),
        },
    }
}

/// 가짜 엔진 시험은 KORDOC_SIDECAR_DIR·KORDOC_NODE_PATH(프로세스 전체 값)를 바꾼다: 함께 돌면 서로의 가짜 엔진을 띄운다
#[cfg(test)]
static FAKE_ENGINE_ENV: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 멈춤 감시가 엔진을 멈추게 한 호출을 다시 보내지 않게 하는 시험 (가짜 엔진)
#[cfg(test)]
#[path = "manager_hang_tests.rs"]
mod hang_tests;

/// 엔진이 낸 응답 줄을 읽지 못해도 기다리던 호출이 매달리지 않는지 보는 시험 (가짜 엔진)
#[cfg(test)]
#[path = "manager_line_tests.rs"]
mod line_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reader_keeps_going_after_non_utf8_line() {
        // 한국어 Windows 네이티브 모듈이 stderr 에 CP949 로 쓴 "한글"(CRLF) 다음 줄도 읽혀야 한다
        let mut r = std::io::Cursor::new(b"{\"id\":1}\n\xc7\xd1\xb1\xdb\r\n{\"id\":2}\r\nlast".to_vec());
        assert_eq!(read_line_lossy(&mut r).as_deref(), Some("{\"id\":1}"));
        assert!(read_line_lossy(&mut r).unwrap().contains('\u{FFFD}'));
        assert_eq!(read_line_lossy(&mut r).as_deref(), Some("{\"id\":2}"));
        assert_eq!(read_line_lossy(&mut r).as_deref(), Some("last"));
        assert_eq!(read_line_lossy(&mut r), None);
    }

    #[test]
    fn spawn_error_is_korean_without_os_text() {
        // 엔진을 못 띄운 문장 끝에 운영체제 영어 원문("Permission denied (os error 13)")이 붙었다
        for e in [
            std::io::Error::from_raw_os_error(13),
            std::io::Error::from_raw_os_error(2),
            std::io::Error::from_raw_os_error(8),
            std::io::Error::new(std::io::ErrorKind::Other, "weird failure"),
        ] {
            let t = spawn_error_text(&e);
            assert!(t.starts_with("문서 엔진을 켜지 못했습니다."), "{t}");
            assert!(!t.chars().any(|c| c.is_ascii_alphabetic()), "영어가 섞임: {t}");
        }
        // 오류 번호는 운영체제마다 다르다(13 은 맥에서 권한, Windows 에서는 자료 오류): 종류로 만든다
        assert!(spawn_error_text(&std::io::ErrorKind::PermissionDenied.into()).contains("권한"));
        assert!(spawn_error_text(&std::io::ErrorKind::NotFound.into()).contains("찾지 못했습니다"));
    }

    #[test]
    fn long_jobs_do_not_time_out_at_two_minutes() {
        for m in ["compare_hwpx", "pdf_stamp", "extract_images", "template_analyze", "law_check"] {
            assert_eq!(timeout_for(m), 1800, "{m}");
        }
        // 파일 수만큼 늘어나는 묶음 작업은 30분에 끊지 않는다
        for m in ["to_hwpx_batch", "convert_batch", "redact_batch", "bundle_pdf", "search_files", "collect_fields", "collect_run", "collect_gather", "inbox_add", "template_add", "agent_tool_run", "values_scan", "values_replace"] {
            assert_eq!(timeout_for(m), 6 * 3600, "{m}");
        }
        for m in ["ai_summarize", "ai_fit_lines", "engine_selftest"] {
            assert_eq!(timeout_for(m), 3600, "{m}");
        }
        assert_eq!(timeout_for("ping"), 120);
        // 한 파일 OCR 도 쪽 수만큼 길어진다
        for m in ["ocr", "convert", "to_hwpx"] {
            assert_eq!(timeout_for(m), 6 * 3600, "{m}");
            assert!(timeout_message(m).contains("쪽 범위"), "{m}");
        }
    }

    #[test]
    fn model_download_gets_hours_and_its_own_timeout_words() {
        // 5GB 모델은 느린 회선에서 1시간을 넘는다. 끊겼을 때는 줄일 파일이 없으니 이어 받는다고 알린다
        assert_eq!(timeout_for("llm_download"), 6 * 3600);
        assert!(timeout_message("llm_download").contains("이어서 받습니다"));
        assert!(timeout_message("convert_batch").contains("파일 수를 줄이거나"));
        assert!(timeout_message("ping").contains("앱을 다시 켜세요"));
    }

    #[test]
    fn restart_event_name_matches_the_screen() {
        // 화면이 다른 이름을 들으면 엔진을 다시 켠 뒤 폴더 지켜보기가 알림 없이 멈춘다
        let app = include_str!("../../../src/state/app.tsx");
        assert!(app.contains(&format!("listenEvent(\"{ENGINE_RESTARTED}\"")), "app.tsx 가 {ENGINE_RESTARTED} 를 듣지 않는다");
    }

    #[test]
    fn screen_groups_restart_notices_by_generation() {
        // 화면은 다시 켜짐 알림(세 길)을 엔진 세대로 묶는다: 명령 이름이 어긋나면 세대를 몰라 길마다 다시 걸어 편집기 표를 세 번 받는다
        let app = include_str!("../../../src/state/app.tsx");
        assert!(app.contains("invokeCmd<number>(\"sidecar_generation\")"), "app.tsx 가 sidecar_generation 을 묻지 않는다");
        let lib = include_str!("../lib.rs");
        assert!(lib.contains("commands::sidecar_cmd::sidecar_generation,"), "lib.rs 에 sidecar_generation 명령이 없다");
    }

    #[test]
    fn editor_dev_marker_matches_the_engine() {
        // 이름이 어긋나면 개발 화면에서 편집기가 안 뜨거나(부모 출처 거절), 설치본이 개발 표지를 지우지 못한다
        let server = include_str!("../../../node-sidecar/src/core/editor-server/index.ts");
        assert!(server.contains(&format!("process.env.{EDITOR_DEV_ENV} === '1'")), "editor-server 가 {EDITOR_DEV_ENV} 를 보지 않는다");
        let relay = include_str!("../../../scripts/dev-relay.mjs");
        assert!(relay.contains(&format!("{EDITOR_DEV_ENV}: '1'")), "화면 검증 중계기가 {EDITOR_DEV_ENV} 를 켜지 않는다");
    }

    #[test]
    fn timeout_cancel_names_only_that_call() {
        let v = serde_json::to_value(cancel_request(8, 7)).unwrap();
        assert_eq!(v, serde_json::json!({ "jsonrpc": "2.0", "id": 8, "method": "cancel", "params": { "id": 7 } }));
    }

    /// 65차 rust-shell-2: Windows 의 시계는 절전한 시간도 세어, 10분 일하고 밤새 절전한 묶음 변환이 깨자마자 "너무 오래 걸려 멈췄습니다"로
    /// 취소됐다. 시계를 한 번에 건너뛰는 것(advance)이 절전이고, sleep 은 깨어 있는 동안 흐르는 시간이다
    // Windows 시험 실행 파일에는 설치본의 매니페스트(공용 컨트롤 6)가 없다: call 을 부르면 창 코드까지 링크돼 시험 전체가
    // STATUS_ENTRYPOINT_NOT_FOUND 로 켜지지 않는다. 시계 셈은 운영체제와 상관없어 맥에서만 돌린다
    #[cfg(not(windows))]
    #[tokio::test(start_paused = true)]
    async fn sleeping_pc_does_not_use_up_the_limit() {
        async fn sleep_pc(secs: u64) {
            tokio::time::advance(Duration::from_secs(secs)).await;
            for _ in 0..20 {
                tokio::task::yield_now().await;
            }
        }
        #[derive(Clone, Default)]
        struct Sent(Arc<std::sync::Mutex<Vec<u8>>>);
        impl Write for Sent {
            fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().extend_from_slice(b);
                Ok(b.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let sent = Sent::default();
        let mgr = SidecarManager::new();
        *mgr.stdin.lock().unwrap() = Some((1, spawn_writer(sent.clone()).unwrap()));
        for (method, worked, slept) in [("convert_batch", 600, 54_000), ("export_pdf", 60, 3_000), ("ai_draft", 60, 4_200)] {
            let m = Arc::clone(&mgr);
            let call = tokio::spawn(async move { m.call(method, None).await });
            tokio::time::sleep(Duration::from_secs(worked)).await;
            sleep_pc(slept).await;
            assert!(!call.is_finished(), "{method}: {worked}초 일하고 {slept}초 절전했는데 끊겼다");
            // 깬 뒤 하던 일을 마친다
            tokio::time::sleep(Duration::from_secs(60)).await;
            let (id, tx) = mgr.pending.lock().unwrap().drain().next().expect("기다리는 호출");
            let _ = tx.send(JsonRpcResponse::synthetic(id, serde_json::json!("ok")));
            assert!(call.await.unwrap().is_ok(), "{method}");
        }
        // 멈춤 감시의 ping 도: 보낸 채 절전했다 깨면 바로 죽이지 않고 답할 틈을 준다
        let m = Arc::clone(&mgr);
        let ping = tokio::spawn(async move { m.answers_ping(HUNG_AFTER).await });
        tokio::time::sleep(Duration::from_secs(1)).await;
        sleep_pc(54_000).await;
        assert!(!ping.is_finished(), "절전에서 깨자마자 멀쩡한 엔진을 멈춘 것으로 봤다");
        let (id, tx) = mgr.pending.lock().unwrap().drain().next().expect("기다리는 ping");
        let _ = tx.send(JsonRpcResponse::synthetic(id, serde_json::json!("pong")));
        assert!(ping.await.unwrap());
        // 깨어 있는 동안은 상한 그대로 (앞뒤로 절전이 있어도)
        let m = Arc::clone(&mgr);
        let call = tokio::spawn(async move { m.call("export_pdf", None).await });
        tokio::time::sleep(Duration::from_secs(1_000)).await;
        sleep_pc(3_000).await;
        tokio::time::sleep(Duration::from_secs(700)).await;
        assert!(!call.is_finished());
        tokio::time::sleep(Duration::from_secs(101)).await;
        assert!(call.await.unwrap().err().unwrap().to_string().contains("너무 오래 걸려"));
        let t = tokio::time::Instant::now();
        assert!(!mgr.answers_ping(HUNG_AFTER).await);
        assert_eq!(t.elapsed().as_secs(), HUNG_AFTER.as_secs());
        // 엔진에 간 취소는 정말 상한을 넘긴 것 하나
        *mgr.stdin.lock().unwrap() = None;
        std::thread::sleep(Duration::from_millis(200));
        let lines = String::from_utf8(sent.0.lock().unwrap().clone()).unwrap();
        assert_eq!(lines.matches("\"cancel\"").count(), 1, "{lines}");
    }

    /// 97차 k15: 항목 뽑기(ai_extract)는 문서마다 모델을 한 번 부르고 엑셀은 다 끝난 뒤에 쓰는 묶음 일인데, 이름이 "ai_" 로 시작해
    /// 답 하나짜리 AI 호출의 1시간 상한을 받았다: 내장 모델(CPU, 문서마다 몇 분)로 수십 문서를 뽑으면 1시간에 끊겨 뽑은 줄이 모두 사라졌다
    #[cfg(not(windows))]
    #[tokio::test(start_paused = true)]
    async fn extracting_from_many_documents_is_not_cut_at_one_hour() {
        let mgr = SidecarManager::new();
        *mgr.stdin.lock().unwrap() = Some((1, spawn_writer(std::io::sink()).unwrap()));
        let m = Arc::clone(&mgr);
        let call = tokio::spawn(async move { m.call("ai_extract", Some(serde_json::json!({ "paths": ["/가온/신청서 1.hwpx", "/가온/신청서 2.hwpx"], "columns": ["성명"] }))).await });
        tokio::time::sleep(Duration::from_secs(2 * 3600)).await;
        assert!(!call.is_finished(), "문서 40개를 3분씩 뽑는 중에 끊겼다");
        let (id, tx) = mgr.pending.lock().unwrap().drain().next().expect("기다리는 호출");
        let _ = tx.send(JsonRpcResponse::synthetic(id, serde_json::json!({ "rows": [] })));
        assert!(call.await.unwrap().is_ok());
        // 답 하나짜리 AI 호출의 상한은 그대로
        assert_eq!((timeout_for("ai_summarize"), timeout_for("ai_chat"), timeout_for("ai_extract")), (3600, 3600, 6 * 3600));
    }

    /// 97차 k17: 문서 수합의 칸 찾기(collect_fields)는 넣은 문서를 하나씩 읽는 일이고, 바로 뒤 단계인 모으기(collect_run)와 문서마다 하는 일이
    /// 같다(둘 다 문서마다 docFields 한 번, 글자 읽기 없이). 모으기는 묶음 상한(6시간)인데 칸 찾기만 30분이라, 모으기가 30분 넘게 걸릴
    /// 제출물 묶음(수천 개, 느린 공유 폴더)은 앞 단계인 칸 찾기에서 끊겨 모으기까지 가지 못한다
    #[cfg(not(windows))]
    #[tokio::test(start_paused = true)]
    async fn finding_fields_in_many_submissions_is_not_cut_at_thirty_minutes() {
        let mgr = SidecarManager::new();
        *mgr.stdin.lock().unwrap() = Some((1, spawn_writer(std::io::sink()).unwrap()));
        let m = Arc::clone(&mgr);
        let call = tokio::spawn(async move { m.call("collect_fields", Some(serde_json::json!({ "paths": ["/가온/제출 1.pdf", "/가온/제출 2.pdf"] }))).await });
        tokio::time::sleep(Duration::from_secs(45 * 60)).await;
        assert!(!call.is_finished(), "제출물 수천 개의 칸을 찾는 중에 끊겼다");
        let (id, tx) = mgr.pending.lock().unwrap().drain().next().expect("기다리는 호출");
        let _ = tx.send(JsonRpcResponse::synthetic(id, serde_json::json!({ "fields": [] })));
        assert!(call.await.unwrap().is_ok());
        assert_eq!(timeout_for("collect_fields"), timeout_for("collect_run"));
    }

    /// 97차 k27: 용량 줄이기(pdf_shrink)는 한도(target_mb)를 주면 그림 줄이기를 세 단계(가볍게·보통·강하게) 모두 모든 그림에, 쪽을 그림으로
    /// 바꾸기를 두 단계 모두 모든 쪽에 한다. 쪽 수에 비례한다(맥북 실측 A4 300dpi 스캔 200쪽 81초·500쪽은 그 2.5배, 쪽당 0.4초:
    /// 쪽 상한 5,000쪽이면 34분, 서너 배 느린 사무용 PC 는 1,500쪽부터 30분을 넘는다). 같은 꼴로 쪽 수에 비례하는 글자 읽기·쪽마다 그림 저장은
    /// 6시간인데 이것만 30분이라, 다 줄여 가던 일이 "작업이 너무 오래 걸려 멈췄습니다"로 버려진다. 진행 알림·멈추기는 그림·쪽마다 있다
    #[cfg(not(windows))]
    #[tokio::test(start_paused = true)]
    async fn shrinking_a_long_scan_is_not_cut_at_thirty_minutes() {
        let mgr = SidecarManager::new();
        *mgr.stdin.lock().unwrap() = Some((1, spawn_writer(std::io::sink()).unwrap()));
        let m = Arc::clone(&mgr);
        let call = tokio::spawn(async move { m.call("pdf_shrink", Some(serde_json::json!({ "path": "/가온/스캔 3000쪽.pdf", "target_mb": 10, "allow_raster": true }))).await });
        tokio::time::sleep(Duration::from_secs(45 * 60)).await;
        assert!(!call.is_finished(), "긴 스캔 문서를 줄이는 중에 끊겼다");
        let (id, tx) = mgr.pending.lock().unwrap().drain().next().expect("기다리는 호출");
        let _ = tx.send(JsonRpcResponse::synthetic(id, serde_json::json!({ "output_path": null })));
        assert!(call.await.unwrap().is_ok());
        assert_eq!(timeout_for("pdf_shrink"), timeout_for("pdf_to_images"));
    }

    #[cfg(unix)]
    #[test]
    fn stop_kills_engine_even_while_a_write_is_stuck() {
        // 엔진이 멈춰 stdin 을 안 읽는다: 파이프(수십 KB)보다 큰 요청은 쓰다 막힌다. 그래도 호출은 막히지 않고, 앱 끄기는 엔진을 죽이고 끝난다
        let mgr = SidecarManager::new();
        let mut child = std::process::Command::new("sleep").arg("30").stdin(std::process::Stdio::piped()).spawn().unwrap();
        let pid = child.id().to_string();
        let stdin = child.stdin.take().unwrap();
        *mgr.child.lock().unwrap() = Some(child);
        *mgr.stdin.lock().unwrap() = Some((1, spawn_writer(stdin).unwrap()));
        let big = JsonRpcRequest::new(1, "write_file", Some(serde_json::json!({ "data": "x".repeat(4 << 20) })));
        let (tx, rx) = std::sync::mpsc::channel();
        let m = Arc::clone(&mgr);
        std::thread::spawn(move || {
            let r = m.write_line(&big).and_then(|_| m.write_line(&cancel_request(2, 1)));
            let _ = tx.send(r.is_ok());
        });
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)), Ok(true), "엔진이 안 읽는 동안 호출이 쓰기에서 막혔다");
        let (tx, rx) = std::sync::mpsc::channel();
        let m = Arc::clone(&mgr);
        std::thread::spawn(move || {
            tauri::async_runtime::block_on(m.stop());
            let _ = tx.send(());
        });
        assert!(rx.recv_timeout(Duration::from_secs(8)).is_ok(), "엔진이 요청을 안 읽는 사이 앱 끄기가 멈췄다");
        let alive = std::process::Command::new("kill").args(["-0", &pid]).status().map(|s| s.success()).unwrap_or(false);
        assert!(!alive, "엔진이 살아 있다");
    }

    #[cfg(unix)]
    #[test]
    fn hung_engine_fails_the_ping_check_only() {
        tauri::async_runtime::block_on(async {
            // 주 스레드가 막힌 엔진 (stdin 을 안 읽고 답도 없다): ping 확인이 실패하고, 확인에 쓴 대기 표 줄은 남지 않는다
            let mgr = SidecarManager::new();
            let mut child = std::process::Command::new("sleep").arg("30").stdin(std::process::Stdio::piped()).spawn().unwrap();
            let stdin = child.stdin.take().unwrap();
            *mgr.child.lock().unwrap() = Some(child);
            *mgr.stdin.lock().unwrap() = Some((1, spawn_writer(stdin).unwrap()));
            assert!(!mgr.answers_ping(Duration::from_millis(300)).await);
            assert!(!mgr.busy());
            // 엔진이 이미 죽었으면(입력이 닫힘) 막힌 것으로 보지 않는다: 죽은 엔진은 기존 길(상태 오류 → 다시 켜기)이 맡는다
            mgr.kill_child();
            assert!(mgr.answers_ping(Duration::from_millis(300)).await);
        });
    }

    /// 55차 리뷰 낮음3: 다시 켜기를 거듭할 때 옛 엔진의 stdout 스레드가 세대 확인을 세대 올리기보다 먼저 지나면, 새 엔진을 켜는 중(Starting)인
    /// 상태를 "프로세스 종료됨"으로 덮거나 새 엔진의 ping 대기를 지웠다(150번에 2~5번). ping 에만 답하는 가짜 엔진으로 다시 켜기를 거듭하며 상태를 엿본다
    #[cfg(unix)]
    #[test]
    fn restart_keeps_new_engine_state_from_old_reader() {
        use std::sync::atomic::AtomicBool;
        let _env = FAKE_ENGINE_ENV.lock().unwrap_or_else(|e| e.into_inner());
        // 절대 경로로 준다: 개발 실행의 상대 경로(resources/node/node)는 엔진 작업 폴더 기준으로 풀려 못 띄운다
        let node = std::process::Command::new("which").arg("node").output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
        if node.is_empty() {
            println!("node 가 없어 건너뜀");
            return;
        }
        std::env::set_var("KORDOC_NODE_PATH", &node);
        let dir = std::env::temp_dir().join(format!("kordoc-fake-engine-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("dist")).unwrap();
        std::fs::create_dir_all(dir.join("node_modules")).unwrap();
        std::fs::write(
            dir.join("dist").join("main.js"),
            r#"let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let req;
    try { req = JSON.parse(line); } catch { continue; }
    if (req.method === 'ping') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: 'pong' }) + '\n');
  }
});
process.stdin.on('end', () => process.exit(0));
"#,
        )
        .unwrap();
        std::env::set_var("KORDOC_SIDECAR_DIR", &dir);
        let mgr = SidecarManager::new();
        let starting = Arc::new(AtomicBool::new(false));
        let stop = Arc::new(AtomicBool::new(false));
        let overwritten = Arc::new(AtomicU64::new(0));
        let spy = {
            let (mgr, starting, stop, overwritten) = (Arc::clone(&mgr), Arc::clone(&starting), Arc::clone(&stop), Arc::clone(&overwritten));
            std::thread::spawn(move || {
                // 한 번의 다시 켜기 안에서 Starting 을 본 뒤 "프로세스 종료됨"이 보이면 센다 (Starting 전은 옛 엔진이 죽은 상태라 맞다)
                let (mut saw_starting, mut counted) = (false, false);
                while !stop.load(Ordering::SeqCst) {
                    if !starting.load(Ordering::SeqCst) {
                        (saw_starting, counted) = (false, false);
                    } else if let Ok(s) = mgr.status.try_read() {
                        match &*s {
                            SidecarStatus::Starting => saw_starting = true,
                            SidecarStatus::Error(m) if m.contains("프로세스 종료") && saw_starting && !counted => {
                                counted = true;
                                overwritten.fetch_add(1, Ordering::SeqCst);
                            }
                            _ => {}
                        }
                    }
                    std::thread::sleep(Duration::from_micros(20));
                }
            })
        };
        let mut fails = Vec::new();
        tauri::async_runtime::block_on(async {
            for i in 0..150 {
                // 2초 안에 켠 엔진은 그대로 쓰는 묶기를 건너뛰어 매번 다시 켠다
                *mgr.last_start.lock().unwrap() = None;
                starting.store(true, Ordering::SeqCst);
                let r = mgr.start().await;
                starting.store(false, Ordering::SeqCst);
                if let Err(e) = r {
                    fails.push(format!("{i}: {e}"));
                }
            }
            mgr.stop().await;
        });
        stop.store(true, Ordering::SeqCst);
        let _ = spy.join();
        let _ = std::fs::remove_dir_all(&dir);
        let n = overwritten.load(Ordering::SeqCst);
        assert!(fails.is_empty() && n == 0, "다시 켜는 중 옛 stdout 스레드가 새 엔진을 건드렸다: 실패 {fails:?}, 켜는 중 상태 덮음 {n}번");
    }

    #[test]
    fn engine_stopped_keeps_frontend_retry_marker() {
        // src/lib/rpc.ts 의 DEAD = /not started|closed|write failed|프로세스 종료/i
        assert!(ENGINE_STOPPED.contains("프로세스 종료"));
    }
}
