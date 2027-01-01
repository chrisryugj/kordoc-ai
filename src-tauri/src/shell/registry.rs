//! Windows 우클릭 메뉴의 .reg 글과 판·실행 파일 표지. 레지스트리에 쓰는 일은 menu.rs 의 Windows 쪽이 한다

use super::*;

/// 확장자별 메뉴 키. 설치 프로그램의 제거 훅(windows/hooks.nsh)도 같은 키를 지운다 (테스트가 맞춰 본다)
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn key(ext: &str) -> String {
    format!(r"HKCU\Software\Classes\SystemFileAssociations\{}\shell\KorDoc", ext)
}

/// 폴더 메뉴 키: 폴더 아이콘 우클릭(%1)·폴더 안 빈 곳 우클릭(%V)
#[cfg_attr(not(windows), allow(dead_code))]
const FOLDER_KEYS: &[(&str, &str)] = &[
    (r"HKCU\Software\Classes\Directory\shell\KorDoc", "%1"),
    (r"HKCU\Software\Classes\Directory\Background\shell\KorDoc", "%V"),
];

/// .reg 글의 키 이름 (HKCU 줄임 → 전체 이름)
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn reg_root(k: &str) -> String {
    k.replacen(r"HKCU\", r"HKEY_CURRENT_USER\", 1)
}

/// .reg 글의 따옴표 안 값
#[cfg_attr(not(windows), allow(dead_code))]
fn reg_q(s: &str) -> String {
    s.replace('\\', r"\\").replace('"', r#"\""#)
}

/// 이 메뉴가 가리키는 실행 파일의 표지 — 경로(소문자)의 UTF-8 바이트를 16진수로. 영문·숫자뿐이라 reg 출력의 코드 페이지와 상관없이 견줄 수 있다
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn exe_mark(exe: &str) -> String {
    exe.trim_start_matches(r"\\?\").to_lowercase().bytes().map(|b| format!("{b:02x}")).collect()
}

/// exe_mark 를 경로(소문자)로 되돌린다
#[cfg_attr(not(windows), allow(dead_code))]
fn exe_of_mark(mark: &str) -> Option<String> {
    if !mark.len().is_multiple_of(2) {
        return None;
    }
    let bytes = (0..mark.len()).step_by(2).map(|i| u8::from_str_radix(mark.get(i..i + 2)?, 16).ok()).collect::<Option<Vec<u8>>>()?;
    String::from_utf8(bytes).ok()
}

/// 이 앱 판. 우클릭 메뉴·kordoc:// 주소 키에 적어 두고, 켤 때 더 새 판이 건 것인지 견준다 (tauri.conf.json 판과 같다: 시험이 맞춰 본다)
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// 메뉴·주소 키에 적는 값: 건 실행 파일 표지와 판
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn owner_values(exe: &str) -> String {
    format!("\"KorDocExe\"=\"{}\"\r\n\"KorDocApp\"=\"{APP_VERSION}\"\r\n", exe_mark(exe))
}

/// a 가 b 보다 새 판인가 (점으로 나눈 숫자를 앞에서부터)
#[cfg_attr(not(windows), allow(dead_code))]
fn version_newer(a: &str, b: &str) -> bool {
    let parts = |v: &str| v.split('.').map(|x| x.chars().take_while(char::is_ascii_digit).collect::<String>().parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    parts(a) > parts(b)
}

/// `reg query <키>` 출력에서 문자열 값 하나 (값에 빈칸이 없는 것만: 판·표지)
#[cfg_attr(not(windows), allow(dead_code))]
fn reg_sz(reg_query_out: &str, name: &str) -> Option<String> {
    reg_query_out.lines().find_map(|l| {
        let mut w = l.split_whitespace();
        (w.next() == Some(name) && w.next() == Some("REG_SZ")).then(|| w.next().unwrap_or_default().to_string())
    })
}

/// 이 메뉴·주소를 건 판이 이 앱보다 새 판이고 그 실행 파일이 아직 있는가 (그러면 옛 판이 덮지 않는다: 남아 있던 옛 exe 를 한 번 켜면
/// 메뉴·주소가 그 exe 로 다시 걸렸다). 새 판을 지운 뒤 남은 것이면(실행 파일 없음) 덮는다: 안 덮으면 없는 exe 를 가리킨 채 남는다
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn newer_owner(reg_query_out: &str, ours: &str, exists: impl Fn(&str) -> bool) -> bool {
    let Some(ver) = reg_sz(reg_query_out, "KorDocApp") else { return false };
    version_newer(&ver, ours) && reg_sz(reg_query_out, "KorDocExe").and_then(|m| exe_of_mark(&m)).is_some_and(|p| exists(&p))
}

/// newer_owner 의 exists: 그 실행 파일이 아직 있고 지금 도는 이 실행 파일이 아니다.
/// 같은 폴더에 옛 판을 다시 깔면 적힌 exe 가 곧 나 자신이라, "더 새 판이 건 것"으로 보고 손을 떼면 새 판 동작 id 가 든 메뉴를 옛 exe 가 받았다
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn other_exe_exists(p: &str) -> bool {
    let me = std::env::current_exe().ok().map(|e| e.to_string_lossy().trim_start_matches(r"\\?\").to_lowercase());
    me.as_deref() != Some(p) && std::path::Path::new(p).exists()
}

/// 메뉴를 지우고 새로 넣는 .reg 글. reg add 를 항목마다 부르면 수백 번이라 10초 넘게 걸려 reg import 한 번으로 깐다.
/// 계단식 메뉴: 부모(이름·아이콘·여러 개 골라도 보이게·판) + 항목마다 하위 키 (이름 앞 두 자리 숫자로 차례, 묶음 사이 구분선은 CommandFlags)
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn reg_script(exe: &str) -> String {
    let mut out = String::from("Windows Registry Editor Version 5.00\r\n\r\n");
    let mut menu = |base: &str, items: Vec<(&Action, &str)>, arg: &str| {
        let root = reg_root(base);
        out += &format!("[-{root}]\r\n\r\n[{root}]\r\n\"MUIVerb\"=\"KorDoc AI\"\r\n\"Icon\"=\"{}\"\r\n\"SubCommands\"=\"\"\r\n", reg_q(&format!("\"{exe}\",0")));
        // 기본(Document)은 15개 넘게 고르면 메뉴를 숨긴다
        out += &format!("\"MultiSelectModel\"=\"Player\"\r\n\"KorDocMenu\"=\"{MENU_VERSION}\"\r\n{}\r\n", owner_values(exe));
        for (i, (a, label)) in items.iter().enumerate() {
            let sub = format!(r"{root}\shell\{:02}{}", i + 1, a.id);
            out += &format!("[{sub}]\r\n@=\"{}\"\r\n\"MultiSelectModel\"=\"Player\"\r\n", reg_q(label));
            // 이 메뉴에 실제로 넣은 바로 앞 항목과 묶음이 다를 때 (묶음 첫 항목이 이 확장자에서 빠져도 구분선이 남게)
            if i > 0 && items[i - 1].0.group != a.group {
                // ECF_SEPARATORBEFORE
                out += "\"CommandFlags\"=dword:00000020\r\n";
            }
            out += &format!("\r\n[{sub}\\command]\r\n@=\"{}\"\r\n\r\n", reg_q(&format!("\"{exe}\" --shell {} \"{arg}\"", a.id)));
        }
    };
    for ext in EXTS {
        menu(&key(ext), file_actions(ext).map(|a| (a, a.label)).collect(), "%1");
    }
    for (k, arg) in FOLDER_KEYS {
        menu(k, ACTIONS.iter().filter_map(|a| a.folder.map(|l| (a, l))).collect(), arg);
    }
    out
}

/// 설치 프로그램 제거가 보는 키: 메뉴 키와 kordoc:// 주소 키 (MSI PowerShell 스크립트 KordocMenuScript 의 목록과 같다)
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn uninstall_keys() -> Vec<String> {
    EXTS.iter().map(|e| key(e)).chain(FOLDER_KEYS.iter().map(|(k, _)| k.to_string())).chain([r"HKCU\Software\Classes\kordoc".to_string()]).collect()
}

/// 제거 프로그램이 이 키를 지워도 되는가 (`reg query <키>` 출력): 표지(KorDocExe)가 이 설치 실행 파일 것이거나 표지가 없을 때만.
/// 같은 사용자의 다른 설치(NSIS·MSI)가 건 메뉴는 남긴다
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn removable_by(reg_query_out: &str, mark: &str) -> bool {
    reg_sz(reg_query_out, "KorDocExe").is_none_or(|m| m.eq_ignore_ascii_case(mark))
}

/// 메뉴 키만 지우는 .reg 글
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn reg_remove_script() -> String {
    let keys = EXTS.iter().map(|e| key(e)).chain(FOLDER_KEYS.iter().map(|(k, _)| k.to_string()));
    let mut out = String::from("Windows Registry Editor Version 5.00\r\n\r\n");
    for k in keys {
        out += &format!("[-{}]\r\n\r\n", reg_root(&k));
    }
    out
}

/// 이 확장자 파일 메뉴에 넣을 동작 (차례대로)
#[cfg_attr(not(windows), allow(dead_code))]
fn file_actions(ext: &str) -> impl Iterator<Item = &'static Action> + '_ {
    ACTIONS.iter().filter(move |a| a.files && (a.only.is_empty() || a.only.contains(&ext)) && !a.skip.contains(&ext))
}

/// tauri.conf.json 의 identifier (윈도 알림 설정이 이 이름으로 남는다)
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) const APP_ID: &str = "com.kordoc-ai.app";

/// `reg query … /v 값` 출력에서 스위치가 꺼졌는가 (REG_DWORD 0x0)
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn toast_switch_off(reg_query_out: &str) -> bool {
    reg_query_out.lines().any(|l| l.contains("REG_DWORD") && l.trim_end().ends_with("0x0"))
}

/// `reg query … /v 값` 출력에서 값이 1 인가 (REG_DWORD 0x1 — 정책이 켜짐)
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn reg_value_is_one(reg_query_out: &str) -> bool {
    reg_query_out.lines().any(|l| l.contains("REG_DWORD") && l.trim_end().ends_with("0x1"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uninstaller_removes_every_menu_key() {
        // NSIS 제거 훅이 shell.rs 가 만드는 키를 빠짐없이 지우는지 (확장자·폴더 메뉴를 늘리면 hooks.nsh 도 같이)
        let nsh = include_str!("../../windows/hooks.nsh");
        for k in EXTS.iter().map(|e| key(e)).chain(FOLDER_KEYS.iter().map(|(k, _)| k.to_string())) {
            let sub = k.strip_prefix(r"HKCU\").unwrap().to_string();
            assert!(nsh.contains(&format!(r#"DeleteRegKey HKCU "{}""#, sub)), "hooks.nsh 에 {} 지우기가 없습니다", k);
        }
        // MSI 제거 동작(windows/fragments/kordoc-hooks.wxs)도 같은 확장자·폴더 메뉴를 지운다 (확장자 목록 + 폴더 키 두 개)
        let wxs = include_str!("../../windows/fragments/kordoc-hooks.wxs");
        for e in EXTS {
            assert!(wxs.contains(&format!("'{e}'")), "kordoc-hooks.wxs 확장자 목록에 {e} 가 없습니다");
        }
        assert!(wxs.contains(r"'Software\Classes\SystemFileAssociations\'+$_+'\shell\KorDoc'"));
        for (k, _) in FOLDER_KEYS {
            let sub = k.strip_prefix(r"HKCU\").unwrap();
            assert!(wxs.contains(&format!("'{sub}'")), "kordoc-hooks.wxs 에 {k} 지우기가 없습니다");
        }
        // 255자 칸(CustomAction.Target)에 긴 스크립트를 넣지 않는다 (ICE03): 명령 줄은 속성 이름만 가리킨다
        for line in wxs.lines().filter(|l| l.trim_start().starts_with("ExeCommand=")) {
            assert!(line.trim().len() < 255, "ExeCommand 가 255자를 넘습니다: {}", line.trim().len());
        }
        // MSI 는 이 설치가 건 키(KorDocExe 표지가 이 설치의 exe_mark)와 표지 없는 옛 키만 지우고, kordoc:// 키도 지운다
        assert!(wxs.contains(r"'Software\Classes\kordoc'") && wxs.contains("-Name KorDocExe") && wxs.contains("'kordoc-ai.exe'"));
        // 32비트 NSIS 가 64비트 PowerShell 을 띄운다 (SysWOW64 PowerShell 은 64비트 node.exe 의 Path 를 못 읽어 엔진을 하나도 못 껐다)
        assert!(nsh.contains("${DisableX64FSRedirection}") && nsh.contains("${EnableX64FSRedirection}"));
        // 메뉴 키는 제거가 실제로 끝난 뒤(NSIS POSTUNINSTALL, MSI 는 파일 사용 검사 뒤)에 지운다
        assert!(nsh.find("NSIS_HOOK_POSTUNINSTALL").unwrap() < nsh.find(r#"DeleteRegKey HKCU "Software\Classes\Directory\shell\KorDoc""#).unwrap());
        assert!(wxs.contains(r#"<Custom Action="KordocRemoveMenus" After="InstallValidate">"#));
        // 제거 때 다른 AI 프로그램의 MCP 등록을 지우는 엔진 호출 (NSIS·MSI 둘 다, 동봉 Node 와 번들 자리)
        assert!(nsh.contains(r#""$INSTDIR\node\node.exe" "$INSTDIR\node-sidecar\dist\bundle.mjs" --mcp-remove"#));
        // MSI 는 숨긴 창·20초 제한으로 띄우고, 번들은 제 폴더에서 상대 경로로 (설치 경로를 큰따옴표로 감싸지 않게)
        assert!(wxs.contains(r"($d+'node\node.exe') -ArgumentList 'bundle.mjs','--mcp-remove' -WorkingDirectory ($d+'node-sidecar\dist')") && wxs.contains("WaitForExit(20000)"));
        // 앱 없이 메뉴를 지우는 파일(MSI 로 지운 뒤 남은 메뉴용, docs/remove-explorer-menu.reg)도 앱의 메뉴 빼기와 같은 글이다
        let file = include_str!("../../../docs/remove-explorer-menu.reg").replace("\r\n", "\n");
        assert_eq!(file, reg_remove_script().replace("\r\n", "\n"), "docs/remove-explorer-menu.reg 을 EXTS·FOLDER_KEYS 에 맞추세요");
        // 앱의 메뉴 빼기도 같은 키를 다 지운다
        let rm = reg_remove_script();
        for k in EXTS.iter().map(|e| key(e)).chain(FOLDER_KEYS.iter().map(|(k, _)| k.to_string())) {
            assert!(rm.contains(&format!("[-{}]", reg_root(&k))), "{} 빼기가 없습니다", k);
        }
    }

    #[test]
    fn installer_cleanup_keeps_other_installs_menus() {
        // 64차 W3: PowerShell 이 막힌 PC 의 MSI 제거가 부르는 uninstall-owned 는 표지가 이 설치 것이거나 없는 키만 지운다
        let me = exe_mark(r"C:\Program Files\KorDoc AI\kordoc-ai.exe");
        let other = exe_mark(r"C:\Users\김가온\AppData\Local\KorDoc AI\kordoc-ai.exe");
        let out = |m: &str| format!("\r\nHKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\.hwp\\shell\\KorDoc\r\n    MUIVerb    REG_SZ    KorDoc AI\r\n    KorDocExe    REG_SZ    {m}\r\n    KorDocApp    REG_SZ    2.3.3\r\n");
        assert!(removable_by(&out(&me), &me));
        assert!(removable_by(&out(&me.to_uppercase()), &me));
        assert!(!removable_by(&out(&other), &me));
        assert!(removable_by("\r\nHKEY_CURRENT_USER\\Software\\Classes\\Directory\\shell\\KorDoc\r\n    MUIVerb    REG_SZ    KorDoc AI\r\n", &me));
        // MSI 스크립트와 같은 키 목록 (메뉴 키 + kordoc:// 주소 키)
        let keys = uninstall_keys();
        let wxs = include_str!("../../windows/fragments/kordoc-hooks.wxs");
        assert_eq!(keys.len(), EXTS.len() + FOLDER_KEYS.len() + 1);
        assert!(keys.iter().any(|k| k == r"HKCU\Software\Classes\kordoc") && wxs.contains(r"'Software\Classes\kordoc'"));
        assert!(wxs.contains(r#"ExeCommand="&quot;[INSTALLDIR]kordoc-ai.exe&quot; --shell-menu uninstall-owned""#));
    }

    #[test]
    fn menu_items_fit_each_extension() {
        let ids = |ext: &str| file_actions(ext).map(|a| a.id).collect::<Vec<_>>();
        assert_eq!(
            ids(".hwp"),
            [
                "ask", "summarize", // 맡기기
                "open", "edit", // 열기
                "pdf", "hwpx", "shrink", "pdfimages", "tables", "convert", // 바꾸기
                "join", "split", "pdfwork", // 합치기·나누기
                "precheck", "redact", "compare", "versions", "inbox", // 점검·가리기
            ]
        );
        assert_eq!(
            ids(".pdf"),
            [
                "ask", "summarize", "open", "hwpx", "shrink", "pagenum", "pdfimages", "tables", "convert", "receipt",
                "join", "split", "pdfwork", "precheck", "redact", "compare", "versions", "inbox",
            ]
        );
        // PDF 는 PDF로 저장 없이 나누기·쪽 번호, 한글 문서에는 한글 문서로 바꾸기 없음, 그림은 표·비교·편집기 없음
        assert!(!ids(".pdf").contains(&"pdf") && ids(".pdf").contains(&"split") && !ids(".pdf").contains(&"edit"));
        assert!(!ids(".hwpx").contains(&"hwpx") && !ids(".hwp").contains(&"pagenum"));
        // 엑셀 합치기는 .xlsx 에만 (.xls 는 엔진이 안 받음), 엑셀 파일에는 표를 엑셀로 뽑기 없음
        assert!(ids(".xlsx").contains(&"xlsxmerge") && !ids(".xls").contains(&"xlsxmerge") && !ids(".pdf").contains(&"xlsxmerge"));
        assert!(!ids(".xlsx").contains(&"tables") && !ids(".xls").contains(&"tables"));
        // 접수는 받은 공문 형식(한글·PDF)에만
        assert!(ids(".hwpx").contains(&"inbox") && !ids(".docx").contains(&"inbox") && !ids(".png").contains(&"inbox"));
        // 마크다운: 보기·한글 문서와 PDF 로 바꾸기·합치기·가리기는 있고, 이미 글이라 글로 바꾸기와 표 뽑기는 없다
        assert_eq!(ids(".md"), ["ask", "summarize", "open", "pdf", "hwpx", "join", "pdfwork", "redact", "versions"]);
        // 나누기는 한글 문서·PDF 에만, 합치기는 어디나 하나
        assert!(ids(".hwpx").contains(&"split") && ids(".pdf").contains(&"split") && !ids(".docx").contains(&"split") && ids(".docx").contains(&"join"));
        // 옛 판 동작(형식별 합치기·나누기)은 메뉴에 없고 주소로만
        for old in ["pdfmerge", "hwpmerge", "pdfsplit", "hwpsplit"] {
            assert!(is_action(old) && is_quick(old));
            assert!(EXTS.iter().all(|e| !ids(e).contains(&old)) && ACTIONS.iter().all(|a| a.id != old || a.folder.is_none()), "{old} 가 메뉴에 있습니다");
        }
        // 영수증으로 지출조서는 그림·PDF 에만 (한글·워드·엑셀에는 없다), 문서 카드 창으로 뜬다
        for e in [".png", ".jpg", ".jpeg", ".pdf"] {
            assert!(ids(e).contains(&"receipt"), "{e} 에 영수증 없음");
        }
        assert!(!ids(".hwp").contains(&"receipt") && !ids(".docx").contains(&"receipt") && !ids(".xlsx").contains(&"receipt"));
        assert!(is_card("receipt") && !is_quick("receipt") && ACTIONS.iter().all(|a| a.id != "receipt" || (a.folder.is_none() && !a.mac)));
        let png = ids(".png");
        assert!(png.contains(&"pdfwork") && !png.contains(&"tables") && !png.contains(&"compare") && !png.contains(&"split"));
        // 그림은 하나로 합치기 대신 PDF·한글 문서 하나로를 따로, 용량 줄이기(창 없이)·크기 바꾸기(화면)도 그림에만
        for e in IMAGES {
            let got = ids(e);
            assert!(!got.contains(&"join") && got.contains(&"imgpdf") && got.contains(&"imghwpx") && got.contains(&"imgshrink") && got.contains(&"imgresize"), "{e}: {got:?}");
        }
        assert!(EXTS.iter().filter(|e| !IMAGES.contains(e)).all(|e| ids(e).iter().all(|id| !id.starts_with("img"))));
        assert!(is_quick("imgpdf") && is_quick("imghwpx") && is_quick("imgshrink") && !is_quick("imgresize"));
        // 폴더에만 있는 것은 파일 메뉴에 없다
        assert!(EXTS.iter().all(|e| !ids(e).contains(&"collect") && !ids(e).contains(&"tools")));
        // 하위 키 이름은 두 자리 숫자로 차례 (10번째 넘어도 탐색기가 차례를 바꾸지 않게)
        assert!(file_actions(".hwp").count() > 9);
    }

    #[test]
    fn toast_switch_reads_reg_query_output() {
        let off = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications\r\n    ToastEnabled    REG_DWORD    0x0\r\n\r\n";
        let on = "\r\nHKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\PushNotifications\r\n    ToastEnabled    REG_DWORD    0x1\r\n\r\n";
        assert!(toast_switch_off(off));
        assert!(!toast_switch_off(on));
        // 값이 없으면(reg 가 오류를 내 빈 출력) 켜진 것으로 본다
        assert!(!toast_switch_off(""));
    }

    #[test]
    fn reg_script_builds_menus_in_one_import() {
        let exe = r"C:\Users\홍 길동\AppData\Local\KorDoc AI\kordoc-ai.exe";
        let s = reg_script(exe);
        assert!(s.starts_with("Windows Registry Editor Version 5.00\r\n"));
        let pdf = reg_root(&key(".pdf"));
        // 옛 항목이 남지 않게 지우고 다시
        assert!(s.contains(&format!("[-{pdf}]\r\n\r\n[{pdf}]\r\n\"MUIVerb\"=\"KorDoc AI\"")));
        assert!(s.contains(&format!("[{pdf}\\shell\\01ask]\r\n@=\"KorDoc AI에게 맡기기…\"\r\n\"MultiSelectModel\"=\"Player\"")));
        assert!(s.contains(&format!("[{pdf}\\shell\\10receipt]\r\n@=\"영수증으로 지출조서 만들기\"")));
        assert!(s.contains(&format!("[{pdf}\\shell\\17versions]\r\n@=\"최종본 찾기\"")));
        assert!(!(1..=30).any(|n| s.contains(&format!("[{pdf}\\shell\\{n:02}pdf]"))));
        // 실행 줄: 경로 역슬래시·따옴표를 .reg 규칙대로
        assert!(s.contains(r#"@="\"C:\\Users\\홍 길동\\AppData\\Local\\KorDoc AI\\kordoc-ai.exe\" --shell join \"%1\"""#));
        assert!(s.contains(&format!("\"KorDocMenu\"=\"{MENU_VERSION}\"")));
        // 묶음 첫 항목 앞에 구분선 (맨 앞 항목·묶음 안 항목에는 없음)
        let hwp = reg_root(&key(".hwp"));
        let sep = |root: &str, n: &str, label: &str| format!("[{root}\\shell\\{n}]\r\n@=\"{label}\"\r\n\"MultiSelectModel\"=\"Player\"\r\n\"CommandFlags\"=dword:00000020");
        let plain = |root: &str, n: &str, label: &str| format!("[{root}\\shell\\{n}]\r\n@=\"{label}\"\r\n\"MultiSelectModel\"=\"Player\"\r\n\r\n");
        assert!(s.contains(&sep(&hwp, "03open", "앱에서 열기")));
        assert!(s.contains(&sep(&hwp, "05pdf", "PDF로 저장")));
        assert!(s.contains(&sep(&hwp, "11join", "하나로 합치기")));
        assert!(s.contains(&sep(&hwp, "14precheck", "결재 전 점검하기")));
        assert!(s.contains(&plain(&hwp, "01ask", "KorDoc AI에게 맡기기…")));
        assert!(s.contains(&plain(&hwp, "02summarize", "AI로 요약하기")));
        assert!(s.contains(&plain(&hwp, "12split", "나누기")) && s.contains(&plain(&hwp, "13pdfwork", "PDF 쪽 편집하기")));
        // .pdf 에는 바꾸기 묶음 첫 항목(PDF로 저장)이 빠져도 다음 항목(한글 문서로 바꾸기)에 구분선
        assert!(s.contains(&sep(&pdf, "04hwpx", "한글 문서로 바꾸기")));
        // 폴더: 아이콘 우클릭은 %1, 빈 곳 우클릭은 %V, 폴더 이름으로
        let bg = reg_root(FOLDER_KEYS[1].0);
        assert!(s.contains(&plain(&bg, "01ask", "KorDoc AI에게 맡기기…")));
        assert!(s.contains(&sep(&bg, "02tools", "여러 파일 한꺼번에 열기")));
        assert!(s.contains(&sep(&bg, "03pdf", "모두 PDF로 저장")));
        assert!(s.contains(&plain(&bg, "04hwpx", "모두 한글 문서로 바꾸기")));
        assert!(s.contains(&sep(&bg, "05join", "하나로 합치기 (이름 차례)")));
        assert!(s.contains(&plain(&bg, "06xlsxmerge", "엑셀 하나로 합치기 (이름 차례)")));
        assert!(s.contains(&plain(&bg, "07collect", "문서 수합하기")));
        assert!(s.contains(&sep(&bg, "08redact", "개인정보 모두 가리기")));
        assert!(s.contains("--shell join \\\"%V\\\""));
        assert!(!s.contains("PDF 하나로 합치기") && !s.contains("한글 문서 하나로 합치기"));
    }

    #[test]
    fn every_menu_keeps_separators_between_groups() {
        // 모든 확장자·폴더 메뉴에서: 묶음이 바뀌는 첫 항목에만 구분선, 맨 앞·묶음 안 항목에는 없음
        // (예전에는 구분선이 항목에 붙어 있어, .hwpx 처럼 그 항목이 빠지는 메뉴에서 구분선이 사라졌다)
        let s = reg_script(r"C:\k.exe");
        let menus = EXTS.iter().map(|e| (key(e), file_actions(e).map(|a| (a, a.label)).collect::<Vec<_>>()))
            .chain(FOLDER_KEYS.iter().map(|(k, _)| (k.to_string(), ACTIONS.iter().filter_map(|a| a.folder.map(|l| (a, l))).collect())));
        for (k, items) in menus {
            let root = reg_root(&k);
            let mut groups = 0;
            for (i, (a, label)) in items.iter().enumerate() {
                let head = format!("[{root}\\shell\\{:02}{}]\r\n@=\"{}\"\r\n\"MultiSelectModel\"=\"Player\"\r\n", i + 1, a.id, reg_q(label));
                let at = s.find(&head).unwrap_or_else(|| panic!("{k} 에 {} 가 없습니다", a.id)) + head.len();
                let first = i == 0 || items[i - 1].0.group != a.group;
                groups += first as usize;
                assert_eq!(s[at..].starts_with("\"CommandFlags\"=dword:00000020"), first && i > 0, "{k} 의 {} 구분선", a.id);
            }
            // 묶음이 둘 이상 (구분선이 하나는 있다)
            assert!(groups >= 2, "{k} 의 묶음 {groups}개");
        }
    }

    #[test]
    fn exe_mark_is_ascii_whatever_the_path() {
        let m = exe_mark(r"\\?\C:\Users\홍길동\AppData\Local\KorDoc AI\kordoc-ai.exe");
        assert!(m.chars().all(|c| c.is_ascii_hexdigit()));
        assert_eq!(m, exe_mark(r"c:\users\홍길동\appdata\local\kordoc ai\KORDOC-AI.EXE"));
        assert!(reg_script(r"C:\App\kordoc-ai.exe").contains(&format!("\"KorDocExe\"=\"{}\"", exe_mark(r"C:\App\kordoc-ai.exe"))));
    }

    #[test]
    fn older_build_does_not_take_over_newer_menu_or_links() {
        let exe = r"C:\Users\홍길동\AppData\Local\KorDoc AI\kordoc-ai.exe";
        assert_eq!(exe_of_mark(&exe_mark(exe)).as_deref(), Some(exe.to_lowercase().as_str()));
        assert_eq!(exe_of_mark("6"), None);
        assert!(version_newer("2.4.0", "2.3.2") && version_newer("2.3.10", "2.3.9") && !version_newer("2.3.2", "2.3.2") && !version_newer("2.3.1", "2.3.2"));
        let out = |ver: &str| {
            format!(
                "\r\nHKEY_CURRENT_USER\\Software\\Classes\\kordoc\r\n    (기본값)    REG_SZ    URL:com.kordoc-ai.app protocol\r\n    URL Protocol    REG_SZ    \r\n    KorDocExe    REG_SZ    {}\r\n    KorDocApp    REG_SZ    {ver}\r\n",
                exe_mark(exe)
            )
        };
        let there = |p: &str| p == exe.to_lowercase();
        // 더 새 판이 걸었고 그 exe 가 있으면 덮지 않는다
        assert!(newer_owner(&out("9.0.0"), "2.3.2", there));
        // 같은 판·옛 판이 건 것, 표지가 없는 것(이 판 전에 건 것), 지운 새 판이 남긴 것(exe 없음)은 덮는다
        assert!(!newer_owner(&out("2.3.2"), "2.3.2", there) && !newer_owner(&out("2.3.1"), "2.3.2", there));
        assert!(!newer_owner("    KorDocMenu    REG_SZ    11\r\n", "2.3.2", there));
        assert!(!newer_owner(&out("9.0.0"), "2.3.2", |_| false));
        // 메뉴에도 판을 적는다
        assert!(reg_script(exe).contains(&format!("\"KorDocApp\"=\"{APP_VERSION}\"")));
        // 적는 판은 앱 판(tauri.conf.json)과 같다
        let conf: serde_json::Value = serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        assert_eq!(conf["version"].as_str(), Some(APP_VERSION));
    }
}
