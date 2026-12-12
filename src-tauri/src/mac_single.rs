//! macOS 한 번만 켜기: 실행 파일을 직접 두 번 띄워도(터미널·스크립트) 앱이 둘 뜨지 않게, 뒤 실행은 인자를 앞 실행에 넘기고 끝난다.
//!
//! single-instance 플러그인(2.5.5)의 macOS 판은 모든 사용자가 쓰는 `/tmp/<앱 id>_si.sock` 을 쓴다: 다른 사용자가 먼저 만든 소켓에
//! 이어지면 앱이 켜지자마자 꺼지고 실행 인자(문서 경로)가 그쪽으로 간다(2.4.3 에서 듣기가 작업 스레드를 막던 것은 고쳐졌다).
//! 그래서 macOS 는 플러그인을 걸지 않고, 이 사용자만 들어갈 수 있는 폴더(앱 데이터 폴더, 안 되면 사용자 임시 폴더)의 소켓으로 같은 일을 한다.
//! Finder·Dock·kordoc:// 로 여는 것은 운영체제가 켜진 앱에 넘겨서 이 길을 타지 않는다.

use std::io::{ErrorKind, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// 소켓 경로 한도 (sun_path 104바이트, 끝 NUL 몫을 둔다)
const MAX_PATH: usize = 100;

/// 먼저 켜진 실행이 쥔 소켓
pub struct Lock {
    listener: UnixListener,
    path: PathBuf,
}

impl Lock {
    pub fn path(&self) -> &Path {
        &self.path
    }
}

pub enum Start {
    /// 이 실행이 처음: 소켓을 쥐고 뒤 실행을 기다린다
    First(Lock),
    /// 먼저 켜진 실행에 인자를 넘겼다: 이 실행은 끝낸다
    Forwarded,
}

/// 소켓 자리 후보: 앱 데이터 폴더(~/Library/Application Support/<id>), 사용자 임시 폴더($TMPDIR, 사용자마다 0700).
/// 모든 사용자가 쓰는 /tmp 는 쓰지 않고, 경로가 길면 다음 후보로
pub fn socket_paths(home: Option<&Path>, tmp: &Path, identifier: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(h) = home {
        out.push(h.join("Library/Application Support").join(identifier).join("single-instance.sock"));
    }
    out.push(tmp.join(format!("{identifier}.single-instance.sock")));
    out.into_iter()
        .filter(|p| p.as_os_str().len() <= MAX_PATH && !p.starts_with("/tmp") && !p.starts_with("/private/tmp"))
        .collect()
}

/// 넘기는 글: 작업 폴더 NUL NUL 인자들(NUL 로 잇기)
pub fn encode(cwd: &str, args: &[String]) -> String {
    format!("{cwd}\0\0{}", args.join("\0"))
}

pub fn decode(s: &str) -> (String, Vec<String>) {
    let (cwd, rest) = s.split_once("\0\0").unwrap_or((s, ""));
    (cwd.to_string(), if rest.is_empty() { Vec::new() } else { rest.split('\0').map(String::from).collect() })
}

/// 소켓을 쥐거나(처음) 먼저 켜진 실행에 넘긴다. 둘 다 못 하면 None (한 번만 켜기 없이 그냥 켠다)
pub fn claim(path: &Path, cwd: &str, args: &[String]) -> Option<Start> {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let bind = || {
        UnixListener::bind(path).map(|listener| {
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
            Start::First(Lock { listener, path: path.to_path_buf() })
        })
    };
    match bind() {
        Ok(first) => Some(first),
        Err(e) if e.kind() == ErrorKind::AddrInUse => match UnixStream::connect(path) {
            Ok(mut s) => {
                let _ = s.set_write_timeout(Some(Duration::from_secs(5)));
                s.write_all(encode(cwd, args).as_bytes()).ok().map(|_| Start::Forwarded)
            }
            // 꺼진 실행이 남긴 소켓 파일: 지우고 다시 쥔다
            Err(e) if matches!(e.kind(), ErrorKind::ConnectionRefused | ErrorKind::NotFound) => {
                let _ = std::fs::remove_file(path);
                bind().ok()
            }
            Err(e) => {
                tracing::warn!("한 번만 켜기 소켓에 잇지 못해 그냥 켭니다: {e}");
                None
            }
        },
        Err(e) => {
            tracing::warn!("한 번만 켜기 소켓을 만들지 못해 그냥 켭니다: {e}");
            None
        }
    }
}

/// 앞 후보부터 쥐어 본다
pub fn claim_first(paths: &[PathBuf], cwd: &str, args: &[String]) -> Option<Start> {
    paths.iter().find_map(|p| claim(p, cwd, args))
}

/// 뒤 실행이 넘긴 인자를 받는다. 따로 도는 스레드 하나가 기다린다(비동기 작업 스레드를 막지 않는다)
pub fn listen(lock: Lock, on_args: impl Fn(Vec<String>, String) + Send + 'static) {
    let spawned = std::thread::Builder::new().name("single-instance".into()).spawn(move || {
        for stream in lock.listener.incoming() {
            let Ok(mut s) = stream else { continue };
            let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
            let mut buf = String::new();
            if s.read_to_string(&mut buf).is_ok() {
                let (cwd, args) = decode(&buf);
                on_args(args, cwd);
            }
        }
    });
    if let Err(e) = spawned {
        tracing::warn!("한 번만 켜기 스레드를 띄우지 못했습니다: {e}");
    }
}

/// 실행 인자가 kordoc:// 주소 하나뿐이면 그 주소. 맥의 deep-link 플러그인은 실행 인자를 보지 않아(운영체제가 넘기는 주소만 받는다)
/// 실행 파일을 주소와 함께 직접 띄우면 그 주소가 버려졌다. Windows 플러그인과 같은 규칙: 실행 파일 뒤 인자가 꼭 하나이고 그것이 주소일 때만
pub fn cli_url(args: &[String]) -> Option<String> {
    match args {
        [_, one] => tauri::Url::parse(one).ok().filter(|u| u.scheme() == "kordoc").map(|_| one.clone()),
        _ => None,
    }
}

/// 앱을 끌 때 쥔 소켓 파일을 지운다
pub fn release(path: &Path) {
    let _ = std::fs::remove_file(path);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn tmp_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("ks-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn never_uses_the_shared_tmp_and_keeps_paths_short() {
        let home = Path::new("/Users/gaon");
        let paths = socket_paths(Some(home), Path::new("/var/folders/ab/xyz/T"), "com.kordoc-ai.app");
        assert_eq!(paths[0], PathBuf::from("/Users/gaon/Library/Application Support/com.kordoc-ai.app/single-instance.sock"));
        assert_eq!(paths[1], PathBuf::from("/var/folders/ab/xyz/T/com.kordoc-ai.app.single-instance.sock"));
        // 임시 폴더가 /tmp 면 쓰지 않는다 (다른 사용자도 쓰는 자리)
        assert_eq!(socket_paths(None, Path::new("/tmp"), "com.kordoc-ai.app"), Vec::<PathBuf>::new());
        assert_eq!(socket_paths(None, Path::new("/private/tmp"), "com.kordoc-ai.app"), Vec::<PathBuf>::new());
        // 소켓 경로 한도를 넘는 긴 홈은 건너뛴다
        let long = PathBuf::from(format!("/Users/{}", "a".repeat(80)));
        assert_eq!(socket_paths(Some(&long), Path::new("/var/folders/ab/xyz/T"), "id").len(), 1);
    }

    #[test]
    fn encodes_cwd_and_args() {
        let args = vec!["kordoc-ai".to_string(), "--shell".into(), "convert".into(), "/문서/가 나.hwp".into()];
        assert_eq!(decode(&encode("/작업", &args)), ("/작업".to_string(), args));
        assert_eq!(decode(&encode("/", &[])), ("/".to_string(), Vec::new()));
    }

    #[test]
    fn second_launch_hands_its_args_to_the_first() {
        let path = tmp_dir("second").join("s.sock");
        let Some(Start::First(lock)) = claim(&path, "/a", &[]) else { panic!("처음 실행이 소켓을 쥐지 못했다") };
        // 이 사용자만 읽고 쓰는 소켓
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        let (tx, rx) = mpsc::channel();
        listen(lock, move |args, cwd| tx.send((args, cwd)).unwrap());
        let args = vec!["kordoc-ai".to_string(), "/문서/보고.hwpx".into()];
        assert!(matches!(claim(&path, "/작업", &args), Some(Start::Forwarded)));
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), (args, "/작업".to_string()));
        release(&path);
        assert!(!path.exists());
    }

    #[test]
    fn only_a_lone_kordoc_address_is_taken_as_an_address() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(cli_url(&a(&["kordoc-ai", "kordoc://convert?path=/a.hwp"])), Some("kordoc://convert?path=/a.hwp".to_string()));
        // 스킴은 대소문자를 가리지 않는다
        assert_eq!(cli_url(&a(&["kordoc-ai", "KORDOC://open"])), Some("KORDOC://open".to_string()));
        assert_eq!(cli_url(&a(&["kordoc-ai", "/문서/보고.hwpx"])), None);
        assert_eq!(cli_url(&a(&["kordoc-ai", "https://example.com"])), None);
        // 주소 뒤에 다른 인자가 붙으면 주소로 보지 않는다 (Windows 플러그인과 같다)
        assert_eq!(cli_url(&a(&["kordoc-ai", "kordoc://open", "/a.hwp"])), None);
        assert_eq!(cli_url(&a(&["kordoc-ai"])), None);
    }

    #[test]
    fn a_socket_it_may_not_open_is_skipped_for_the_next_spot() {
        // 다른 사용자(sudo 로 띄운 앱 등)가 쥔 소켓처럼 이을 권한이 없으면 그쪽에 인자를 넘기지 않고 다음 자리에서 켠다
        let dir = tmp_dir("perm");
        let a = dir.join("a.sock");
        let b = dir.join("b.sock");
        let _other = UnixListener::bind(&a).unwrap();
        std::fs::set_permissions(&a, std::fs::Permissions::from_mode(0o000)).unwrap();
        let Some(Start::First(lock)) = claim_first(&[a.clone(), b.clone()], "/", &[]) else { panic!("다음 자리에서 켜지 못했다") };
        assert_eq!(lock.path(), b.as_path());
        // 그 뒤 실행은 같은 길로 다음 자리의 앞 실행에 넘긴다
        assert!(matches!(claim_first(&[a, b], "/", &[]), Some(Start::Forwarded)));
    }

    #[test]
    fn an_unwritable_folder_falls_back_to_the_next_spot() {
        let dir = tmp_dir("ro");
        let ro = dir.join("ro");
        std::fs::create_dir_all(&ro).unwrap();
        std::fs::set_permissions(&ro, std::fs::Permissions::from_mode(0o500)).unwrap();
        let b = dir.join("b.sock");
        let got = claim_first(&[ro.join("s.sock"), b.clone()], "/", &[]);
        std::fs::set_permissions(&ro, std::fs::Permissions::from_mode(0o700)).unwrap();
        let Some(Start::First(lock)) = got else { panic!("다음 자리에서 켜지 못했다") };
        assert_eq!(lock.path(), b.as_path());
    }

    #[test]
    fn a_stale_socket_left_by_a_crash_is_taken_over() {
        let path = tmp_dir("stale").join("s.sock");
        // 꺼진 실행이 남긴 소켓: 파일은 있는데 듣는 쪽이 없다
        drop(UnixListener::bind(&path).unwrap());
        assert!(path.exists());
        assert!(matches!(claim(&path, "/a", &[]), Some(Start::First(_))));
    }
}
