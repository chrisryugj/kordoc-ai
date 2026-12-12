//! 실행 인자(`--shell <동작> <파일…>`·파일만)와 kordoc:// 주소를 (동작, 파일)로 풀고, 링크로 온 빠른 동작을 가린다

use super::*;
use std::path::PathBuf;

/// 드라이브 맨 위 폴더의 빈 곳을 우클릭하면 명령줄이 `"D:\"` 로 끝나고, Windows 인자 규칙은 `\"` 를 따옴표 글자로 읽어
/// 인자가 `D:"` 가 된다 → 끝의 따옴표를 역슬래시로 되돌린다 (경로에는 따옴표가 올 수 없다)
fn unquote_root(arg: &str) -> String {
    match arg.strip_suffix('"') {
        Some(head) => format!("{head}\\"),
        None => arg.to_string(),
    }
}

/// 네트워크 경로인가 — 앞 두 글자가 빗금·역빗금(`\\서버\…` · `//서버/…` · `/\서버\…`). `\\?\C:\…` 는 긴 경로 표기의 로컬 파일이다
fn is_network_path(a: &str) -> bool {
    let b = a.as_bytes();
    let slash = |c: u8| c == b'/' || c == b'\\';
    if b.len() < 2 || !slash(b[0]) || !slash(b[1]) {
        return false;
    }
    let local = b.len() >= 6 && b[2] == b'?' && slash(b[3]) && b[4].is_ascii_alphabetic() && b[5] == b':';
    !local
}

/// 상대 경로는 그 실행을 한 폴더(base) 기준으로 — 켜진 앱으로 넘어온 인자를 첫 인스턴스의 작업 폴더에서 확인하면 파일이 말없이 버려지고,
/// 꺼진 앱이면 엔진(설치 폴더 안에서 뜸)이 엉뚱한 곳을 찾았다. 드라이브 문자·네트워크 경로는 어느 OS 에서든 그대로 둔다
fn absolutize(base: &std::path::Path, a: &str) -> String {
    let b = a.as_bytes();
    let drive = b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/');
    if drive || is_network_path(a) || std::path::Path::new(a).is_absolute() {
        return a.to_string();
    }
    if std::path::Path::new(a).components().next().is_some_and(|c| matches!(c, std::path::Component::Prefix(_))) {
        if let Ok(p) = std::path::absolute(a) { return p.to_string_lossy().into_owned(); }
    }
    base.join(a).to_string_lossy().into_owned()
}

/// `--shell <동작> <파일…>` 실행의 동작 이름 (파일이 있는지는 보지 않는다: 켤 때 창을 띄울지 정하는 데만 쓴다)
pub fn shell_action(args: &[String]) -> Option<String> {
    let rest: Vec<&String> = args.iter().skip(1).collect();
    (rest.len() >= 3 && rest[0] == "--shell" && is_action(rest[1])).then(|| rest[1].clone())
}

type ArgsJob = Box<dyn FnOnce() + Send>;
static ARGS_LINE: std::sync::OnceLock<std::sync::mpsc::Sender<ArgsJob>> = std::sync::OnceLock::new();

/// 실행 인자 풀기(parse_args)를 주 스레드 밖의 한 줄(스레드 하나)에서 들어온 차례대로 한다. 파일만 준 실행은 파일이 있는지 보는데(is_file),
/// 네트워크 드라이브(Z:) 파일이면 그 서버 접속 시간 초과까지 멈춘다: 두 번째 실행의 인자는 Windows 에서 창 메시지 스레드(주 스레드)로 와
/// 그동안 앱 화면 전체가 멈췄고, 첫 실행은 창을 띄우기 전에 멈췄다. 한 줄로 도니 탐색기가 넘긴 파일 차례(합치기 차례)는 그대로다
pub fn off_main(job: impl FnOnce() + Send + 'static) {
    let line = ARGS_LINE.get_or_init(|| {
        let (tx, rx) = std::sync::mpsc::channel::<ArgsJob>();
        let spawned = std::thread::Builder::new().name("shell-args".into()).spawn(move || {
            while let Ok(job) = rx.recv() {
                job();
            }
        });
        if let Err(e) = spawned {
            tracing::error!("실행 인자 스레드를 띄우지 못했습니다: {}", e);
        }
        tx
    });
    if let Err(std::sync::mpsc::SendError(job)) = line.send(Box::new(job)) {
        // 스레드를 못 띄웠으면 그 자리에서 (멈출 수는 있어도 동작은 잃지 않는다)
        job();
    }
}

/// 실행 인자 → (동작, 파일들). `--shell <동작> <파일…>` 또는 파일만(= open). base: 그 실행의 작업 폴더.
/// 파일만 준 실행은 파일이 있는지 본다: 주 스레드에서 부르지 말고 off_main 으로
pub fn parse_args(args: &[String], base: &std::path::Path) -> Option<(String, Vec<String>)> {
    let rest: Vec<&String> = args.iter().skip(1).collect();
    if rest.is_empty() {
        return None;
    }
    if rest[0] == "--shell" && rest.len() >= 3 && is_action(rest[1]) {
        return Some((rest[1].clone(), rest[2..].iter().map(|s| absolutize(base, &unquote_root(s))).collect()));
    }
    // 주소(kordoc://…)로 켜진 실행은 그 주소 하나만 다룬다. 주소 속 `|` 나 따옴표로 갈라져 나온 나머지 토큰을 파일로 보면
    // 링크 하나로 임의 파일이 "앱에서 열기"로 뜬다 (single-instance 플러그인 2.5.5 는 작업 폴더와 인자를 NUL 로 이어 보내고 NUL 로 자른다.
    // 옛 판 플러그인의 둘째 실행이 보낸 것만 `|` 로 이어 와 `|` 가 든 인자가 갈린다)
    // (스킴은 대소문자를 가리지 않는다: "KORDOC://…" 도 같은 주소다)
    if rest.iter().any(|a| a.get(..7).is_some_and(|s| s.eq_ignore_ascii_case("kordoc:"))) {
        return None;
    }
    // 네트워크 경로(\\서버\공유)는 있는지 찔러 보지 않는다: is_file() 만으로 그 서버에 접속이 나가고(계정 인증이 따라간다),
    // 응답 없는 서버면 이 호출이 도는 화면 스레드가 접속 시간 초과까지 멈춘다.
    // 찔러 보지 않고 그대로 넘긴다: 엔진이 열지 않고 "네트워크 경로는 쓸 수 없습니다"로 알린다 (말없이 버리면 빈 창만 뜬다)
    let files: Vec<String> = rest
        .iter()
        .filter(|a| !a.starts_with("-"))
        .map(|a| absolutize(base, a))
        .filter(|a| is_network_path(a) || std::path::Path::new(a.as_str()).is_file())
        .collect();
    (!files.is_empty()).then(|| ("open".to_string(), files))
}

/// kordoc://<동작>?path=… 이면 (동작, 경로). batch 등 그 밖은 None(그대로 프론트로)
pub fn parse_action_url(url: &str) -> Option<(String, String)> {
    let u = tauri::Url::parse(url).ok()?;
    if u.scheme() != "kordoc" {
        return None;
    }
    let action = url_action(&u);
    if !is_action(&action) {
        return None;
    }
    let path = u.query_pairs().find(|(k, _)| k == "path").map(|(_, v)| v.into_owned())?;
    Some((action, path))
}

/// 주소의 동작 이름. host 자리("kordoc://convert?…")에 오고, "//" 없이 쓴 주소("kordoc:convert?…" · "kordoc:/convert?…")는
/// host 가 비고 경로 첫 토막에 온다. 둘 다 같은 동작으로 읽는다: 여기서 못 읽은 주소를 화면이 따로 풀면
/// 주소로 온 빠른 동작이 "여러 파일 화면에 올리기"를 건너뛰고 확인 없이 바로 돈다
fn url_action(u: &tauri::Url) -> String {
    match u.host_str() {
        Some(h) if !h.is_empty() => h.to_ascii_lowercase(),
        _ => u.path().trim_start_matches('/').split('/').next().unwrap_or_default().to_ascii_lowercase(),
    }
}

/// 묶음 주소(kordoc://batch?manifest=…)인가 — 동작 주소가 아닌 것 가운데 화면으로 넘기는 것은 이것뿐이다
pub fn is_batch_url(url: &str) -> bool {
    tauri::Url::parse(url).map(|u| u.scheme() == "kordoc" && url_action(&u) == "batch").unwrap_or(false)
}

/// 밖에서 온 묶음 주소(Windows MSIX 우클릭 런처가 여러 파일을 고르면 만든다)를 (동작, 파일들)로. 링크로도 올 수 있어
/// 한 파일 주소(`routed_action`)와 같이 빠른 동작·문서 수합은 "여러 파일" 화면에 올리기만 한다. 화면에 주소를 그대로 넘기면
/// 화면이 목록의 동작을 그대로 돌린다. 목록은 엔진(read_batch_manifest)이 받는 곳·이름 꼴만: 임시 폴더의 kordoc-batch-<숫자>.json.
/// 그 밖의 경로(네트워크 경로 등)는 열어 보지도 않는다 (여는 것만으로 그 서버로 접속·계정 인증이 나간다). 못 읽으면 None
pub fn routed_batch(url: &str) -> Option<(String, Vec<String>)> {
    let u = tauri::Url::parse(url).ok()?;
    let manifest = u.query_pairs().find(|(k, _)| k == "manifest").map(|(_, v)| v.into_owned())?;
    let path = std::path::Path::new(&manifest);
    let name = path.file_name()?.to_str()?;
    let digits = name.strip_prefix("kordoc-batch-")?.strip_suffix(".json")?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let norm = |p: &std::path::Path| p.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_lowercase();
    let parent = norm(path.parent()?);
    let temps = [Some(std::env::temp_dir()), std::env::var_os("TMP").map(PathBuf::from), std::env::var_os("TEMP").map(PathBuf::from)];
    if parent.is_empty() || !temps.iter().flatten().any(|t| norm(t) == parent) {
        return None;
    }
    if std::fs::metadata(path).ok()?.len() > 1024 * 1024 {
        return None;
    }
    let body: serde_json::Value = serde_json::from_slice(&std::fs::read(path).ok()?).ok()?;
    let files: Vec<String> = body["files"].as_array()?.iter().filter_map(|f| f.as_str().map(String::from)).collect();
    let action = body["action"].as_str().filter(|a| is_action(a)).unwrap_or("open");
    if (is_quick(action) || action == "collect") && !from_quick_action(url) {
        return Some(("tools".into(), files));
    }
    Some((action.to_string(), files))
}

/// 주소(kordoc://…)로 온 동작을 어떻게 돌릴지. 빠른 동작(창 없이 바로 처리)과 문서 수합은 그대로 돌리지 않고
/// "여러 파일 한꺼번에" 화면에 파일만 올려 둔다: 주소는 웹·메일·문서 속 링크로도 올 수 있어, 누른 사람이 모르는 사이
/// 폴더 안 문서 수천 개를 바꾸거나 글 사본·수합 엑셀을 만들 수 있다. 탐색기 우클릭은 실행 인자(--shell)로 오므로 그대로 바로 돈다.
/// macOS Finder 빠른 동작은 주소로 들어오지만 설치 때 만든 이 PC 의 표지(k)를 붙여 오므로, 표지가 맞는 주소만 그대로 돌린다
pub fn routed_action(url: &str) -> Option<(String, String)> {
    let (action, path) = parse_action_url(url)?;
    if (is_quick(&action) || action == "collect") && !from_quick_action(url) {
        return Some(("tools".into(), path));
    }
    Some((action, path))
}

/// 이 PC 의 Finder 빠른 동작이 보낸 주소인가 (링크를 만든 쪽은 표지를 모른다)
pub fn from_quick_action(url: &str) -> bool {
    #[cfg(target_os = "macos")]
    if let Some(token) = platform::quick_token() {
        return tauri::Url::parse(url).map(|u| u.query_pairs().any(|(k, v)| k == "k" && v == token.as_str())).unwrap_or(false);
    }
    let _ = url;
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn args_are_read_off_the_main_thread_in_arrival_order() {
        // 파일 있는지 보기(is_file)는 네트워크 드라이브에서 접속 시간 초과까지 멈춘다: 주 스레드(Windows 창 메시지)에서 하지 않는다.
        // 한 줄로 차례대로 돌아 탐색기가 넘긴 파일 차례(합치기)는 그대로다
        let me = std::thread::current().id();
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let (tx, rx) = std::sync::mpsc::channel();
        for i in 0..5 {
            let seen = std::sync::Arc::clone(&seen);
            let tx = tx.clone();
            off_main(move || {
                if i == 0 {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                seen.lock().unwrap().push((i, std::thread::current().id(), std::thread::current().name().map(String::from)));
                let _ = tx.send(());
            });
        }
        for _ in 0..5 {
            rx.recv_timeout(std::time::Duration::from_secs(5)).expect("인자 풀기가 돌지 않았다");
        }
        let seen = seen.lock().unwrap();
        assert_eq!(seen.iter().map(|s| s.0).collect::<Vec<_>>(), vec![0, 1, 2, 3, 4]);
        assert!(seen.iter().all(|s| s.1 != me && s.2.as_deref() == Some("shell-args")));
        // 켤 때 창을 띄울지는 파일을 보지 않고 --shell 동작 이름만으로
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(shell_action(&a(&["app", "--shell", "pdf", "Z:\\공유\\a.hwp"])), Some("pdf".into()));
        assert_eq!(shell_action(&a(&["app", "--shell", "evil", "Z:\\a.hwp"])), None);
        assert_eq!(shell_action(&a(&["app", "Z:\\공유\\a.hwp"])), None);
        // 켤 때·두 번째 실행 모두 이 길로 (lib.rs)
        let lib = include_str!("../lib.rs");
        assert_eq!(lib.matches("shell::off_main(move ||").count(), 2, "실행 인자 풀기가 주 스레드에 남았다");
    }

    #[test]
    fn parses_shell_args() {
        let a = vec!["app".into(), "--shell".into(), "redact".into(), "C:\\a.hwp".into()];
        assert_eq!(parse_args(&a, std::path::Path::new("/")), Some(("redact".into(), vec!["C:\\a.hwp".into()])));
        assert_eq!(parse_args(&["app".into(), "--shell".into(), "evil".into(), "x".into()], std::path::Path::new("/")), None);
    }

    #[test]
    fn relative_args_resolve_against_the_launching_folder() {
        // 스크립트·start 로 "kordoc-ai 보고.hwp" 처럼 상대 경로를 주면, 그 실행의 작업 폴더 기준으로 찾아 절대 경로로 넘긴다
        let me = std::env::current_exe().unwrap();
        let (dir, name) = (me.parent().unwrap(), me.file_name().unwrap().to_string_lossy().into_owned());
        let want = dir.join(&name).to_string_lossy().into_owned();
        assert_eq!(parse_args(&["app".into(), name.clone()], dir), Some(("open".into(), vec![want.clone()])));
        assert_eq!(parse_args(&["app".into(), "--shell".into(), "redact".into(), name.clone()], dir), Some(("redact".into(), vec![want])));
        // 다른 폴더 기준이면 없는 파일이라 열지 않는다
        assert_eq!(parse_args(&["app".into(), name], std::path::Path::new("/")), None);
    }

    #[test]
    fn deep_link_launch_never_opens_other_tokens_as_files() {
        // 실제로 있는 파일을 인자로 줘도, 주소(kordoc:)가 섞인 실행이면 파일로 열지 않는다
        let me = std::env::current_exe().unwrap().to_string_lossy().into_owned();
        assert_eq!(parse_args(&["app".into(), me.clone()], std::path::Path::new("/")), Some(("open".into(), vec![me.clone()])));
        assert_eq!(parse_args(&["app".into(), "kordoc://x?".into(), me.clone()], std::path::Path::new("/")), None);
        assert_eq!(parse_args(&["app".into(), me.clone(), "kordoc://open?path=a".into()], std::path::Path::new("/")), None);
        assert_eq!(parse_args(&["app".into(), "KORDOC://x?".into(), me.clone()], std::path::Path::new("/")), None);
        // 네트워크 경로는 있는지 찔러 보지 않고 그대로 넘긴다 (엔진이 열지 않고 까닭을 알린다). 주소가 섞였으면 그것도 버린다
        for unc in ["\\\\192.0.2.1\\share\\a.hwp", "//192.0.2.1/share/a.hwp", "/\\192.0.2.1\\share\\a.hwp", "\\\\?\\UNC\\192.0.2.1\\share\\a.hwp"] {
            assert!(is_network_path(unc), "{unc}");
            assert_eq!(parse_args(&["app".into(), unc.into()], std::path::Path::new("/")), Some(("open".into(), vec![unc.to_string()])));
            assert_eq!(parse_args(&["app".into(), "kordoc://x?".into(), unc.into()], std::path::Path::new("/")), None);
        }
        // 긴 경로 표기의 로컬 파일·보통 경로는 네트워크 경로가 아니다
        for local in ["\\\\?\\C:\\a\\b.hwp", "C:\\a\\b.hwp", "/Users/a/b.hwp", "Z:\\share\\a.hwp"] {
            assert!(!is_network_path(local), "{local}");
        }
    }

    #[test]
    fn relative_paths_resolve_against_the_launching_folder() {
        let me = std::env::current_exe().unwrap();
        let (dir, name) = (me.parent().unwrap(), me.file_name().unwrap().to_string_lossy().into_owned());
        // 두 번째 실행의 폴더 기준으로 풀어 절대 경로로 넘긴다
        assert_eq!(parse_args(&["app".into(), name.clone()], dir), Some(("open".into(), vec![me.to_string_lossy().into_owned()])));
        // 다른 폴더 기준이면 그 파일이 없다
        assert_eq!(parse_args(&["app".into(), name], dir.parent().unwrap()), None);
    }

    #[test]
    fn parses_action_url() {
        let u = "kordoc://convert?path=%2FUsers%2F%ED%99%8D%2Fa.hwpx";
        assert_eq!(parse_action_url(u), Some(("convert".into(), "/Users/홍/a.hwpx".into())));
        assert_eq!(parse_action_url("kordoc://batch?manifest=x"), None);
    }

    #[test]
    fn slashless_action_urls_are_actions_too() {
        // "//" 없이 쓴 주소도 같은 동작으로 읽는다. 못 읽으면 화면이 따로 풀어, 주소로 온 빠른 동작이 확인 없이 바로 돈다
        for u in ["kordoc:convert?path=D%3A%5C", "kordoc:/convert?path=D%3A%5C", "kordoc:///convert?path=D%3A%5C", "kordoc://CONVERT?path=D%3A%5C"] {
            assert_eq!(parse_action_url(u), Some(("convert".into(), "D:\\".into())), "{u}");
            // 링크로 온 빠른 동작은 바로 돌리지 않고 여러 파일 화면에 올린다 (macOS 도: 빠른 동작 표지가 없는 주소)
            assert_eq!(routed_action(u), Some(("tools".into(), "D:\\".into())), "{u}");
        }
        // 표지가 틀린 주소·링크로 온 문서 수합도 화면에 올리기만 한다 (수합은 폴더 아래 문서 수천 개로 엑셀을 쓴다)
        assert_eq!(routed_action("kordoc://redact?k=00&path=%2FUsers"), Some(("tools".into(), "/Users".into())));
        assert_eq!(routed_action("kordoc://collect?path=D%3A%5C"), Some(("tools".into(), "D:\\".into())));
        // 화면을 여는 동작(빠른 동작 아님)은 그대로
        assert_eq!(routed_action("kordoc://compare?path=D%3A%5Ca.hwpx"), Some(("compare".into(), "D:\\a.hwpx".into())));
        // 동작으로 읽지 못한 주소 가운데 화면으로 넘기는 것은 묶음 주소뿐
        assert!(is_batch_url("kordoc://batch?manifest=x"));
        assert!(is_batch_url("kordoc:batch?manifest=x"));
        for u in ["kordoc://nope?path=x", "kordoc:redactx?path=x", "https://batch/?manifest=x", "kordoc://convert"] {
            assert!(!is_batch_url(u), "{u}");
        }
    }

    #[test]
    fn links_do_not_run_quick_actions_unseen() {
        // 주소로 온 빠른 동작은 바로 돌리지 않고 여러 파일 한꺼번에 화면에 올려 둔다. 맥도 같다: Finder 빠른 동작은 설치 때 만든
        // 표지(k)를 붙여 오고, 웹·메일 링크는 그 값을 모른다
        let quick = routed_action("kordoc://convert?path=C%3A%5CUsers").unwrap();
        assert_eq!(quick, ("tools".to_string(), "C:\\Users".to_string()));
        assert!(!is_quick(&quick.0));
        // 창을 여는 동작은 그대로
        assert_eq!(routed_action("kordoc://pdfwork?path=%2Fa.pdf").unwrap().0, "pdfwork");
        assert_eq!(routed_action("kordoc://batch?manifest=x"), None);
    }

    #[test]
    fn drive_root_background_path_is_repaired() {
        // 드라이브 맨 위 빈 곳 우클릭: 명령줄 "D:\" 가 인자 D:" 로 온다
        let a = vec!["app".into(), "--shell".into(), "join".into(), "D:\"".into()];
        assert_eq!(parse_args(&a, std::path::Path::new("/")), Some(("join".into(), vec!["D:\\".into()])));
        // 보통 경로는 그대로
        let b = vec!["app".into(), "--shell".into(), "join".into(), "D:\\자료 모음".into()];
        assert_eq!(parse_args(&b, std::path::Path::new("/")), Some(("join".into(), vec!["D:\\자료 모음".into()])));
    }

    #[test]
    fn outside_batch_links_only_stage_quick_actions() {
        // MSIX 런처·링크가 넘긴 묶음 주소: 빠른 동작·수합은 한 파일 주소처럼 "여러 파일" 화면에 올리기만, 화면 동작은 그대로
        let url = |p: &std::path::Path| format!("kordoc://batch?manifest={}", urlencoding::encode(&p.to_string_lossy()));
        let files = vec!["C:\\a.hwp".to_string(), "C:\\b.hwp".to_string()];
        for (action, want) in [("pdf", "tools"), ("redact", "tools"), ("collect", "tools"), ("compare", "compare"), ("receipt", "receipt"), ("evil", "open")] {
            let m = write_manifest(action, &files).unwrap();
            assert_eq!(routed_batch(&url(&m)), Some((want.to_string(), files.clone())), "{action}");
            let _ = std::fs::remove_file(&m);
        }
        // 임시 폴더 밖·다른 이름의 목록은 열어 보지도 않는다 (네트워크 경로면 여는 것만으로 접속이 나간다).
        // 밖 자리는 시험이 만든다: 빌드 산출물 폴더(src-tauri/target)는 CARGO_TARGET_DIR 을 다른 곳에 두면 없다
        let outside_dir = std::env::temp_dir().join(format!("kordoc-batch-outside-{}", std::process::id()));
        std::fs::create_dir_all(&outside_dir).unwrap();
        let outside = outside_dir.join("kordoc-batch-1.json");
        std::fs::write(&outside, r#"{"action":"open","files":["a"]}"#).unwrap();
        assert_eq!(routed_batch(&url(&outside)), None);
        let _ = std::fs::remove_dir_all(&outside_dir);
        let renamed = std::env::temp_dir().join("kordoc-batch-x1.json");
        std::fs::write(&renamed, r#"{"action":"open","files":["a"]}"#).unwrap();
        assert_eq!(routed_batch(&url(&renamed)), None);
        let _ = std::fs::remove_file(&renamed);
        assert_eq!(routed_batch("kordoc://batch?manifest=%5C%5C192.0.2.1%5Cs%5Ckordoc-batch-1.json"), None);
    }

    #[test]
    fn parses_new_actions() {
        let a = vec!["app".into(), "--shell".into(), "pdfmerge".into(), "C:\\a.pdf".into(), "C:\\b.pdf".into()];
        assert_eq!(parse_args(&a, std::path::Path::new("/")), Some(("pdfmerge".into(), vec!["C:\\a.pdf".into(), "C:\\b.pdf".into()])));
        assert!(is_quick("pagenum") && is_quick("xlsxmerge") && is_quick("inbox") && is_quick("join") && is_quick("split"));
        assert!(is_quick("pdfsplit") && is_quick("shrink") && !is_quick("pdfwork") && !is_quick("open") && !is_quick("evil"));
        assert_eq!(parse_action_url("kordoc://pdfwork?path=%2Fa.pdf"), Some(("pdfwork".into(), "/a.pdf".into())));
    }

    #[test]
    fn separator_comment_matches_pinned_single_instance_plugin() {
        // 64차: 주석이 옛 판 구분자(`|`)를 지금 것처럼 적었다. 2.5.5 는 NUL(WMCOPYDATA 1543), `|`(1542)는 옛 판 둘째 실행 것만.
        // 플러그인 판을 바꾸면 이 주석도 다시 맞춰 본다
        let toml = include_str!("../../Cargo.toml");
        assert!(toml.contains("tauri-plugin-single-instance = { version = \"=2.5.5\""), "플러그인 판이 바뀌었다: 아래 주석의 구분자를 다시 확인할 것");
        let src = include_str!("args.rs");
        assert!(src.contains("single-instance 플러그인 2.5.5 는 작업 폴더와 인자를 NUL 로 이어 보내고"));
        assert!(!src.contains(concat!("인자를 `|` 로 이어 보내고 ", "다시 `|` 로 자른다)")));
    }
}
