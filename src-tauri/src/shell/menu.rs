//! 우클릭 메뉴 넣기·빼기·상태 (Windows 레지스트리 · macOS Finder 빠른 동작) 와 그 화면 명령·배포 스크립트용 인자

use super::*;
use std::sync::Mutex;

// ── 메뉴 설치 ──

/// 넣기·빼기·켤 때 다시 깔기를 하나씩 (켤 때 다시 깔기가 사용자가 막 뺀 메뉴를 되살리지 않게)
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
static MENU_LOCK: Mutex<()> = Mutex::new(());

#[derive(serde::Serialize)]
pub struct MenuStatus {
    supported: bool,
    installed: bool,
    /// "registry"(Windows) · "quick-action"(macOS) · "none"
    kind: &'static str,
}

/// macOS 빠른 동작 파일(~/Library/Services)을 못 쓴 까닭을 화면 문장으로. 운영체제 글 그대로("Permission denied (os error 13)")는
/// 영어라 무엇을 할지 몰랐다. 화면은 앞에 "메뉴를 넣지 못했습니다: " 를 붙인다
#[cfg_attr(not(any(test, target_os = "macos")), allow(dead_code))]
fn menu_io_error(e: &std::io::Error) -> String {
    use std::io::ErrorKind;
    match e.kind() {
        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => "내 계정이 라이브러리의 Services 폴더에 쓸 권한이 없습니다. Finder에서 이동 › 폴더로 이동에 ~/Library/Services 를 넣어 연 뒤, 그 폴더의 정보 가져오기에서 내 계정을 읽기 및 쓰기로 바꾸고 다시 넣으세요.".into(),
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => "디스크 공간이 모자라 메뉴 파일을 쓰지 못했습니다. 공간을 비운 뒤 다시 넣으세요.".into(),
        _ => match e.raw_os_error() {
            Some(n) => format!("메뉴 파일을 쓰지 못했습니다(오류 번호 {n}). 앱을 다시 켠 뒤 다시 넣으세요."),
            None => "메뉴 파일을 쓰지 못했습니다. 앱을 다시 켠 뒤 다시 넣으세요.".into(),
        },
    }
}

#[cfg(windows)]
mod platform {
    use super::*;
    use super::super::registry::*;
    use std::sync::atomic::Ordering;
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn reg(args: &[&str]) -> Result<(), String> {
        let out = std::process::Command::new("reg")
            .args(args)
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            // reg 의 오류 글은 윈도 코드 페이지(CP949)라 그대로 옮기면 깨져 보인다 → 종료 코드와 할 일을 한국어로.
            // 조회(query)는 메뉴가 없을 때도 실패로 끝나니 적지 않는다
            if args.first() != Some(&"query") {
                tracing::warn!("reg {} 실패 (종료 코드 {:?})", args.first().copied().unwrap_or(""), out.status.code());
            }
            Err("레지스트리를 바꾸지 못했습니다. 기관에서 레지스트리 편집을 막았을 수 있습니다. 정보통신 담당자에게 문의하세요.".into())
        }
    }

    pub fn status() -> MenuStatus {
        MenuStatus { supported: true, installed: reg(&["query", &key(".hwpx")]).is_ok(), kind: "registry" }
    }

    /// 깔린 메뉴가 옛 판이면 다시 깐다 (켤 때 한 번, 뒤에서). 사용자의 넣기·빼기와 겹치지 않게 잠근 뒤 다시 본다
    pub fn refresh_if_stale() {
        let _lock = MENU_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let base = key(".hwpx");
        let Ok(out) = reg_out(&["query", &base]) else { return };
        if newer_owner(&out, APP_VERSION, other_exe_exists) {
            return;
        }
        let current = out.lines().any(|l| l.contains("KorDocMenu") && l.split_whitespace().last() == Some(MENU_VERSION));
        // 다른 폴더에 다시 깔았거나 설치 방식을 바꿨으면 메뉴가 없어진 옛 실행 파일을 가리킨다. 깔 때 적어 둔 실행 파일 표지(KorDocExe)와 견준다:
        // 경로 글자를 그대로 견주면 reg 출력이 윈도 코드 페이지라 사용자 이름이 한글인 PC 에서 늘 다르다고 나와 켤 때마다 메뉴를 다시 깔았다.
        // 개발 빌드는 깔린 메뉴를 자기 경로로 바꾸지 않는다
        let exe = std::env::current_exe().ok().map(|p| exe_mark(&p.to_string_lossy()));
        let moved = !cfg!(debug_assertions) && exe.map(|e| !out.contains(&e)).unwrap_or(false);
        if !current || moved {
            if let Err(e) = install_unlocked() {
                tracing::warn!("우클릭 메뉴 다시 깔기 실패: {}", e);
            }
        }
    }

    fn reg_out(args: &[&str]) -> Result<String, String> {
        let out = std::process::Command::new("reg").args(args).creation_flags(CREATE_NO_WINDOW).output().map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(String::from_utf8_lossy(&out.stdout).to_string())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
        }
    }

    /// .reg 글을 UTF-16(BOM)으로 써서 reg import 한 번 (reg import 는 다 되어도 안내 글을 stderr 로 내서 종료 코드만 본다)
    fn import(script: &str) -> Result<(), String> {
        static SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let path = std::env::temp_dir().join(format!("kordoc-menu-{}-{}.reg", std::process::id(), SEQ.fetch_add(1, Ordering::SeqCst)));
        let mut bytes = vec![0xFF, 0xFE];
        for u in script.encode_utf16() {
            bytes.extend(u.to_le_bytes());
        }
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        let r = reg(&["import", &path.to_string_lossy()]);
        let _ = std::fs::remove_file(&path);
        r
    }

    /// 윈도 알림이 켜져 있는가: 알림 전체(ToastEnabled)와 이 앱(Enabled) 스위치. 값이 없으면 켜진 것이다.
    /// 윈도는 알림 권한 물음이 늘 "허용"으로 돌아와, 꺼 둔 PC 에서는 창 없이 한 일의 결과가 아무 데도 안 보인다
    pub fn toasts_enabled() -> bool {
        const BASE: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion";
        let read = |key: String, value: &str| reg_out(&["query", &key, "/v", value]).unwrap_or_default();
        let off = |key: String, value: &str| toast_switch_off(&read(key, value));
        // 기관이 그룹 정책으로 알림을 끈 PC (사용자·컴퓨터 정책)
        const POLICY: &str = r"Software\Policies\Microsoft\Windows\CurrentVersion\PushNotifications";
        let banned = |root: &str| reg_value_is_one(&read(format!(r"{}\{}", root, POLICY), "NoToastApplicationNotification"));
        !off(format!(r"{}\PushNotifications", BASE), "ToastEnabled") && !off(format!(r"{}\Notifications\Settings\{}", BASE, APP_ID), "Enabled") && !banned("HKCU") && !banned("HKLM")
    }

    pub fn install() -> Result<(), String> {
        let _lock = MENU_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        install_unlocked()
    }

    fn install_unlocked() -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe = exe.to_string_lossy().trim_start_matches(r"\\?\").to_string();
        import(&reg_script(&exe))
    }

    pub fn uninstall() -> Result<(), String> {
        let _lock = MENU_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        import(&reg_remove_script())
    }

    /// 설치 프로그램 제거용(`--shell-menu uninstall-owned`): 이 실행 파일이 건 키와 표지 없는 옛 키만 지운다(지금 사용자).
    /// MSI 가 PowerShell 이 막힌 PC 에서도 메뉴가 남지 않게 부른다. 사용자가 누르는 빼기(uninstall)는 표지와 상관없이 지운다
    pub fn uninstall_owned() -> Result<(), String> {
        let _lock = MENU_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let mark = exe_mark(&exe.to_string_lossy());
        for k in uninstall_keys() {
            // 없는 키는 조회가 실패한다: 지울 것이 없다
            if reg_out(&["query", &k]).is_ok_and(|out| removable_by(&out, &mark)) {
                reg(&["delete", &k, "/f"])?;
            }
        }
        Ok(())
    }

    /// kordoc:// 주소 키 (deep-link 플러그인 register_all 이 쓰는 곳)
    const LINK_KEY: &str = r"HKCU\Software\Classes\kordoc";

    pub fn may_claim_links() -> bool {
        // 키가 없거나 못 읽으면 건다
        reg_out(&["query", LINK_KEY]).map(|out| !newer_owner(&out, APP_VERSION, other_exe_exists)).unwrap_or(true)
    }

    pub fn mark_links_claimed() {
        let Ok(exe) = std::env::current_exe() else { return };
        let script = format!("Windows Registry Editor Version 5.00\r\n\r\n[{}]\r\n{}\r\n", reg_root(LINK_KEY), owner_values(&exe.to_string_lossy()));
        if let Err(e) = import(&script) {
            tracing::warn!("kordoc:// 주소 판 표지 쓰기 실패: {}", e);
        }
    }
}

// args.rs 의 from_quick_action 이 quick_token 을 부른다
#[cfg(target_os = "macos")]
pub(super) mod platform {
    use super::*;
    use std::path::PathBuf;

    const WFLOW: &str = include_str!("../../resources/quick-action/document.wflow");

    fn services_dir() -> Option<PathBuf> {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Services"))
    }

    fn bundle_name(label: &str) -> String {
        format!("KorDoc - {}.workflow", label)
    }

    fn xml_escape(s: &str) -> String {
        s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
    }

    /// 예전 판의 맡기기 이름 (ACTIONS[0] 이름이 바뀌기 전에 깐 PC 도 깔린 것으로 보고 다시 깐다)
    const LEGACY_ASK: &str = "KorDoc AI 에게 맡기기…";
    /// 예전 판의 빠른 동작 이름 (다시 깔 때 지운다)
    const LEGACY: &[&str] = &[LEGACY_ASK, "PDF로 내보내기", "글(마크다운)로 바꾸기", "한글 문서(HWPX)로 바꾸기", "PDF 쪽 정리 (나누기·뽑기·돌리기)"];

    fn mac_actions() -> impl Iterator<Item = &'static Action> {
        ACTIONS.iter().filter(|a| a.mac)
    }

    /// 지금 이름이나 옛 맡기기 이름으로 깔려 있나
    fn installed_in(dir: &std::path::Path) -> bool {
        dir.join(bundle_name(ACTIONS[0].label)).exists() || dir.join(bundle_name(LEGACY_ASK)).exists()
    }

    /// 판 표시 파일: 맨 앞(맡기기) 묶음 안
    fn version_file(dir: &std::path::Path) -> PathBuf {
        dir.join(bundle_name(ACTIONS[0].label)).join("Contents").join("kordoc-menu-version")
    }

    /// 빠른 동작 표지 파일 (판 표시 파일 옆). 깔 때마다 새로 만든다
    fn token_file(dir: &std::path::Path) -> PathBuf {
        dir.join(bundle_name(ACTIONS[0].label)).join("Contents").join("kordoc-menu-key")
    }

    /// 깔린 빠른 동작이 주소에 붙이는 표지 (깔리지 않았으면 None)
    pub fn quick_token() -> Option<String> {
        let dir = services_dir()?;
        std::fs::read_to_string(token_file(&dir)).ok().map(|t| t.trim().to_string()).filter(|t| !t.is_empty())
    }

    fn new_token() -> Result<String, String> {
        use std::io::Read;
        let mut b = [0u8; 16];
        std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).map_err(|e| e.to_string())?;
        Ok(b.iter().map(|x| format!("{x:02x}")).collect())
    }

    pub fn status() -> MenuStatus {
        let installed = services_dir().map(|d| installed_in(&d)).unwrap_or(false);
        MenuStatus { supported: true, installed, kind: "quick-action" }
    }

    /// 맥은 알림 권한 물음이 실제 상태를 돌려준다 (화면이 그것으로 판단)
    pub fn toasts_enabled() -> bool {
        true
    }

    pub fn refresh_if_stale() {
        let _lock = MENU_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let Some(dir) = services_dir() else { return };
        if !installed_in(&dir) {
            return;
        }
        if std::fs::read_to_string(version_file(&dir)).map(|v| v.trim() == MENU_VERSION).unwrap_or(false) {
            return;
        }
        if let Err(e) = install_unlocked() {
            tracing::warn!("Finder 빠른 동작 다시 깔기 실패: {}", e);
        }
    }

    pub fn install() -> Result<(), String> {
        let _lock = MENU_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        install_unlocked()
    }

    fn install_unlocked() -> Result<(), String> {
        let dir = services_dir().ok_or("사용자 폴더를 찾을 수 없습니다")?;
        remove_all(&dir);
        let token = new_token()?;
        for a in mac_actions() {
            let root = dir.join(bundle_name(a.label)).join("Contents");
            std::fs::create_dir_all(&root).map_err(|e| menu_io_error(&e))?;
            let script = format!(
                r#"/usr/bin/osascript -l JavaScript -e 'function run(argv){{var a=Application.currentApplication();a.includeStandardAdditions=true;argv.forEach(function(p){{a.openLocation("kordoc://{}?k={}&path="+encodeURIComponent(p))}})}}' "$@""#,
                a.id, token
            );
            std::fs::write(root.join("document.wflow"), WFLOW.replace("__COMMAND__", &xml_escape(&script)))
                .map_err(|e| menu_io_error(&e))?;
            let plist = format!(
                r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>NSServices</key>
	<array>
		<dict>
			<key>NSMenuItem</key>
			<dict><key>default</key><string>KorDoc AI: {}</string></dict>
			<key>NSMessage</key><string>runWorkflowAsService</string>
			<key>NSRequiredContext</key>
			<dict><key>NSApplicationIdentifier</key><string>com.apple.finder</string></dict>
			<key>NSSendFileTypes</key>
			<array><string>public.item</string></array>
		</dict>
	</array>
</dict>
</plist>
"#,
                xml_escape(a.label)
            );
            std::fs::write(root.join("Info.plist"), plist).map_err(|e| menu_io_error(&e))?;
        }
        std::fs::write(token_file(&dir), &token).map_err(|e| menu_io_error(&e))?;
        std::fs::write(version_file(&dir), MENU_VERSION).map_err(|e| menu_io_error(&e))?;
        let _ = std::process::Command::new("/System/Library/CoreServices/pbs").arg("-flush").status();
        Ok(())
    }

    fn remove_all(dir: &std::path::Path) {
        for label in ACTIONS.iter().map(|a| a.label).chain(LEGACY.iter().copied()) {
            let _ = std::fs::remove_dir_all(dir.join(bundle_name(label)));
        }
    }

    pub fn uninstall() -> Result<(), String> {
        let _lock = MENU_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let dir = services_dir().ok_or("사용자 폴더를 찾을 수 없습니다")?;
        remove_all(&dir);
        let _ = std::process::Command::new("/System/Library/CoreServices/pbs").arg("-flush").status();
        Ok(())
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod platform {
    use super::*;
    pub fn status() -> MenuStatus {
        MenuStatus { supported: false, installed: false, kind: "none" }
    }
    pub fn install() -> Result<(), String> {
        Err("이 운영체제에서는 우클릭 메뉴를 쓸 수 없습니다".into())
    }
    pub fn uninstall() -> Result<(), String> {
        Ok(())
    }
    pub fn refresh_if_stale() {}
    pub fn toasts_enabled() -> bool {
        true
    }
    pub fn may_claim_links() -> bool {
        true
    }
    pub fn mark_links_claimed() {}
}

/// 창 없이 한 일의 결과를 시스템 알림으로 보여 줄 수 있는가 (못 하면 화면이 창을 열어 알린다).
/// reg 프로세스를 띄우니 뒤 스레드에서: async 가 아닌 명령은 주 스레드에서 돌아 그동안 창이 멈춘다
#[tauri::command]
pub async fn shell_toast_ok() -> Result<bool, String> {
    blocking(platform::toasts_enabled).await
}

/// 레지스트리·파일을 만지는 우클릭 메뉴 일을 뒤 스레드에서 (주 스레드를 막지 않게)
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// 켤 때 kordoc:// 를 이 실행 파일로 걸어도 되는가 (더 새 판이 걸어 두었고 그 exe 가 있으면 아니다). 레지스트리를 읽으니 뒤에서 부른다
#[cfg(any(target_os = "linux", target_os = "windows"))]
pub fn may_claim_links() -> bool {
    platform::may_claim_links()
}

/// kordoc:// 를 이 실행 파일로 건 뒤 판·실행 파일 표지를 적는다
#[cfg(any(target_os = "linux", target_os = "windows"))]
pub fn mark_links_claimed() {
    platform::mark_links_claimed()
}

/// 켤 때: 깔린 메뉴가 옛 판이면 새 항목으로 다시 깐다 (뒤에서)
pub fn refresh_menu_if_stale() {
    std::thread::spawn(platform::refresh_if_stale);
}

#[tauri::command]
pub async fn shell_menu_status() -> Result<MenuStatus, String> {
    blocking(platform::status).await
}

#[tauri::command]
pub async fn shell_menu_install() -> Result<MenuStatus, String> {
    blocking(|| { platform::install()?; Ok(platform::status()) }).await?
}

#[tauri::command]
pub async fn shell_menu_uninstall() -> Result<MenuStatus, String> {
    blocking(|| { platform::uninstall()?; Ok(platform::status()) }).await?
}

/// 화면 없이 우클릭 메뉴 넣기·빼기·상태 — 기관 배포 스크립트용 (`kordoc-ai.exe --shell-menu install`).
/// 창을 띄우기 전에 처리하고 종료 코드를 돌려준다. 해당 인자가 없으면 None.
pub fn cli_shell_menu(args: &[String]) -> Option<i32> {
    // 첫 인자일 때만 받는다. 어디에 있든 받으면 `kordoc://x" --shell-menu uninstall "` 같은 링크가
    // 따옴표를 그대로 넘기는 프로그램을 거쳐 사용자의 우클릭 메뉴를 빼 버릴 수 있다
    if args.get(1).map(String::as_str) != Some("--shell-menu") {
        return None;
    }
    let result = match args.get(2).map(String::as_str) {
        Some("install") => platform::install().map(|_| "우클릭 메뉴를 넣었습니다."),
        Some("uninstall") => platform::uninstall().map(|_| "우클릭 메뉴를 뺐습니다."),
        // MSI 제거가 부른다 (이 설치가 건 키와 표지 없는 키만)
        #[cfg(windows)]
        Some("uninstall-owned") => platform::uninstall_owned().map(|_| "이 설치가 넣은 우클릭 메뉴를 뺐습니다."),
        Some("status") => Ok(if platform::status().installed { "우클릭 메뉴가 들어 있습니다." } else { "우클릭 메뉴가 없습니다." }),
        _ => Err("사용법: --shell-menu install | uninstall | status".to_string()),
    };
    Some(match result {
        Ok(msg) => {
            println!("{msg}");
            0
        }
        Err(e) => {
            eprintln!("{e}");
            1
        }
    })
}

// 이 파일의 시험은 unix 전용이다 (Windows 시험 빌드에서 빈 묶음의 use 가 경고로 남지 않게)
#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// 50차 리뷰: 맥 메뉴 넣기가 막히면 운영체제 영어 문장("Permission denied (os error 13)") 대신 까닭과 할 일을 한국어로
    #[cfg(unix)]
    #[test]
    fn menu_write_errors_say_what_to_do_in_korean() {
        use std::os::unix::fs::PermissionsExt;
        let home = std::env::temp_dir().join(format!("kordoc-r50-menu-{}", std::process::id()));
        let lib = home.join("Library");
        std::fs::create_dir_all(&lib).unwrap();
        // install_unlocked 와 같은 꼴: 읽기 전용 라이브러리 아래에 빠른 동작 묶음 폴더를 만든다
        std::fs::set_permissions(&lib, std::fs::Permissions::from_mode(0o555)).unwrap();
        let r = std::fs::create_dir_all(lib.join("Services").join("KorDoc - KorDoc AI에게 맡기기….workflow").join("Contents"));
        std::fs::set_permissions(&lib, std::fs::Permissions::from_mode(0o755)).unwrap();
        let _ = std::fs::remove_dir_all(&home);
        let hangul = |s: &str| s.chars().any(|c| ('가'..='힣').contains(&c));
        // root 로 돌면 막히지 않는다: 그때는 권한 문장만 따로 본다
        let denied = r.err().unwrap_or_else(|| std::io::Error::from_raw_os_error(13));
        for (e, word) in [(denied, "권한"), (std::io::Error::from_raw_os_error(28), "공간"), (std::io::Error::from_raw_os_error(5), "오류 번호 5")] {
            let msg = menu_io_error(&e);
            assert!(hangul(&msg) && msg.contains(word) && msg.ends_with("넣으세요."), "{msg}");
            assert!(!msg.contains("denied") && !msg.contains("os error"), "{msg}");
        }
    }
}
