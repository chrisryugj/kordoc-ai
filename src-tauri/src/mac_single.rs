//! macOS 한 번만 켜기: 실행 파일을 직접 두 번 띄워도(터미널·스크립트) 앱이 둘 뜨지 않게, 뒤 실행은 인자를 앞 실행에 넘기고 끝난다.
//!
//! single-instance 플러그인(2.5.5)의 macOS 판은 모든 사용자가 쓰는 `/tmp/<앱 id>_si.sock` 을 쓴다: 다른 사용자가 먼저 만든 소켓에
//! 이어지면 앱이 켜지자마자 꺼지고 실행 인자(문서 경로)가 그쪽으로 간다(2.4.3 에서 듣기가 작업 스레드를 막던 것은 고쳐졌다).
//! 그래서 macOS 는 플러그인을 걸지 않고, 이 사용자만 들어갈 수 있는 폴더(앱 데이터 폴더, 안 되면 사용자 임시 폴더)의 소켓으로 같은 일을 한다.
//! Finder·Dock·kordoc:// 로 여는 것은 운영체제가 켜진 앱에 넘겨서 이 길을 타지 않는다.

use std::fs::File;
use std::io::{ErrorKind, Read, Write};
use std::net::Shutdown;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 소켓 경로 한도 (sun_path 104바이트, 끝 NUL 몫을 둔다)
const MAX_PATH: usize = 100;

/// 뒤 실행이 앞 실행의 받았음(ack)을 기다리는 시간. 앞 실행은 창을 띄운 뒤에야 듣기 시작해(켜는 데 몇 초) 그사이 넘긴 글은
/// 커널 버퍼에서 기다린다. 버퍼(8KB)보다 긴 인자는 쓰기부터 기다린다: 예전 5초 상한이면 그 사이에 끊겨 반쪽 인자가 넘어가고
/// 뒤 실행은 다음 자리에서 처음 실행으로 켜졌다(앱 둘)
const FORWARD_WAIT: Duration = Duration::from_secs(30);
/// 앞 실행은 이보다 오래된 넘김은 버린다: 뒤 실행이 기다리다 포기하고 스스로 켠 뒤에 같은 인자를 또 열지 않게
const STALE_MS: u128 = (FORWARD_WAIT.as_millis()) - 2_000;
/// 넘기는 글 머리 (받았음을 돌려받는 꼴). 머리 없는 글은 옛 판 뒤 실행 것
const HEAD: &str = "KS1 ";

/// 먼저 켜진 실행이 쥔 소켓
pub struct Lock {
    listener: UnixListener,
    bound: Bound,
    /// 켜져 있는 동안 쥐는 주인 잠금 (own)
    owner: Option<File>,
}

impl Lock {
    #[cfg(test)]
    pub fn path(&self) -> &Path {
        &self.bound.path
    }
    /// 끌 때 지울 소켓 (이 실행이 만든 파일인지 알아볼 표지와 함께)
    pub fn bound(&self) -> Bound {
        self.bound.clone()
    }
}

/// 이 실행이 bind 한 소켓 파일: 경로와 장치·inode. 끌 때 그 자리 파일이 이것일 때만 지운다
#[derive(Clone, Debug)]
pub struct Bound {
    path: PathBuf,
    dev: u64,
    ino: u64,
}

/// 소켓 자리마다 잠금 파일(<소켓>.lock)을 flock 으로 쥔다: 지우기·bind 를 한 실행씩. 꺼진 뒤 두 실행이 동시에 켜지면
/// 둘 다 남은 소켓을 지우고 bind 해 앞 실행의 소켓이 뒤 실행 것에 덮였다. 못 만들면(쓸 수 없는 폴더) 잠금 없이 (bind 도 실패한다)
fn spot_lock(path: &Path) -> Option<File> {
    let f = open_rw(&beside(path, ".lock"))?;
    f.lock().ok()?;
    Some(f)
}

/// 소켓 곁 파일의 경로
fn beside(path: &Path, ext: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(ext);
    PathBuf::from(name)
}

fn open_rw(path: &Path) -> Option<File> {
    std::fs::OpenOptions::new().create(true).truncate(false).write(true).mode(0o600).open(path).ok()
}

/// 주인 잠금(<소켓>.owner): 처음 실행이 끝날 때까지 쥔다(죽으면 운영체제가 놓는다). 맥은 듣는 쪽이 없을 때뿐 아니라 대기 줄(128개)이
/// 찼을 때도 연결을 거절해서, 거절만 보고 소켓을 지우면 산 앱 옆에 앱이 하나 더 켜졌다. Err: 주인이 살아 있다, Ok(None): 잠금을 쓸 수 없다
fn own(path: &Path) -> Result<Option<File>, ()> {
    let Some(f) = open_rw(&beside(path, ".owner")) else { return Ok(None) };
    match f.try_lock() {
        Ok(()) => Ok(Some(f)),
        Err(std::fs::TryLockError::WouldBlock) => Err(()),
        Err(std::fs::TryLockError::Error(_)) => Ok(None),
    }
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// 앞 실행에 넘기고 받았음을 기다린다. 받았다는 답이 와야 넘긴 것으로 본다
fn forward(mut s: UnixStream, cwd: &str, args: &[String]) -> std::io::Result<()> {
    let body = encode(cwd, args);
    s.set_write_timeout(Some(FORWARD_WAIT))?;
    s.set_read_timeout(Some(FORWARD_WAIT))?;
    s.write_all(format!("{HEAD}{} {}\n{body}", now_ms(), body.len()).as_bytes())?;
    // 앞 실행은 길이만큼 받으면 바로 답하고 닫는다: 그 뒤라 못 닫아도 받았음은 와 있다
    let _ = s.shutdown(Shutdown::Write);
    let mut ack = [0u8; 1];
    s.read_exact(&mut ack)?;
    if ack[0] == b'k' { Ok(()) } else { Err(ErrorKind::InvalidData.into()) }
}

/// 머리에 적힌 길이만큼 다 왔는가
fn is_whole(buf: &[u8]) -> bool {
    let Some(at) = buf.iter().position(|&b| b == b'\n') else { return false };
    let len = std::str::from_utf8(&buf[..at]).ok().and_then(|h| h.strip_prefix(HEAD)?.split_once(' ')?.1.parse::<usize>().ok());
    len.is_some_and(|len| buf.len() - at - 1 >= len)
}

/// 뒤 실행이 넘긴 글을 받는다. 길이만큼 오면 끝 신호를 기다리지 않는다: 맥은 글이 다 온 뒤의 끝 신호로 받는 쪽을 깨우지 않을 때가 있어
/// (4,000번에 2~4번) 5초 상한에 걸려 버렸고, 뒤 실행은 다음 자리에서 처음 실행으로 켜졌다(앱 둘). 머리 없는 옛 글은 끝까지 읽는다
fn read_payload(s: &mut UnixStream) -> Option<String> {
    let (mut buf, mut chunk) = (Vec::new(), [0u8; 8192]);
    while !is_whole(&buf) {
        match s.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
    }
    String::from_utf8(buf).ok()
}

/// 받은 글 → (작업 폴더, 인자). 머리가 있으면 길이가 맞고 오래되지 않은 것만(반쪽·포기한 넘김은 버린다), 받았으면 ack 를 돌려준다
fn accept_payload(buf: &str, now: u128) -> Option<(bool, (String, Vec<String>))> {
    let Some(rest) = buf.strip_prefix(HEAD) else { return Some((false, decode(buf))) };
    let (head, body) = rest.split_once('\n')?;
    let (sent, len) = head.split_once(' ')?;
    let (sent, len) = (sent.parse::<u128>().ok()?, len.parse::<usize>().ok()?);
    (body.len() == len && now.saturating_sub(sent) < STALE_MS).then(|| (true, decode(body)))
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
        UnixListener::bind(path).and_then(|listener| {
            let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
            let m = std::fs::metadata(path)?;
            Ok(Lock { listener, bound: Bound { path: path.to_path_buf(), dev: m.dev(), ino: m.ino() }, owner: None })
        })
    };
    let began = Instant::now();
    loop {
        // 지우기·bind 는 잠금 안에서 (넘기기와 기다리기는 잠금 밖에서: 앞 실행이 듣기 시작할 때까지 걸릴 수 있다)
        let guard = spot_lock(path);
        match bind() {
            Ok(lock) => return Some(Start::First(Lock { owner: own(path).unwrap_or(None), ..lock })),
            Err(e) if e.kind() == ErrorKind::AddrInUse => match UnixStream::connect(path) {
                Ok(s) => {
                    drop(guard);
                    return match forward(s, cwd, args) {
                        Ok(()) => Some(Start::Forwarded),
                        Err(e) => {
                            // 앞 실행이 받지 못했다(멈춤): 반쪽 글은 앞 실행이 버리니 다음 자리에서 켠다
                            tracing::warn!("한 번만 켜기: 앞 실행이 {}초 안에 받지 않아 다음 자리로 켭니다: {e}", FORWARD_WAIT.as_secs());
                            None
                        }
                    };
                }
                Err(e) if matches!(e.kind(), ErrorKind::ConnectionRefused | ErrorKind::NotFound) => match own(path) {
                    // 꺼진 실행이 남긴 소켓 파일: 지우고 다시 쥔다 (잠금 안이라 다른 실행이 막 만든 소켓을 지우지 않는다)
                    Ok(owner) => {
                        let _ = std::fs::remove_file(path);
                        return bind().ok().map(|lock| Start::First(Lock { owner, ..lock }));
                    }
                    // 산 앱의 대기 줄이 찼다(켜는 사이 한꺼번에 많이 띄움): 줄이 빠질 때까지 다시 잇는다
                    Err(()) if began.elapsed() < FORWARD_WAIT => {}
                    Err(()) => {
                        tracing::warn!("한 번만 켜기: 앞 실행의 대기 줄이 {}초 동안 차 있어 다음 자리로 켭니다", FORWARD_WAIT.as_secs());
                        return None;
                    }
                },
                Err(e) => {
                    tracing::warn!("한 번만 켜기 소켓에 잇지 못해 그냥 켭니다: {e}");
                    return None;
                }
            },
            Err(e) => {
                tracing::warn!("한 번만 켜기 소켓을 만들지 못해 그냥 켭니다: {e}");
                return None;
            }
        }
        drop(guard);
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// 앞 후보부터 쥐어 본다
pub fn claim_first(paths: &[PathBuf], cwd: &str, args: &[String]) -> Option<Start> {
    paths.iter().find_map(|p| claim(p, cwd, args))
}

/// 뒤 실행이 넘긴 인자를 받는다. 따로 도는 스레드 하나가 기다린다(비동기 작업 스레드를 막지 않는다)
pub fn listen(lock: Lock, on_args: impl Fn(Vec<String>, String) + Send + 'static) {
    let spawned = std::thread::Builder::new().name("single-instance".into()).spawn(move || {
        // 잠금을 통째로 쥔다 (listener 만 옮기면 주인 잠금이 여기서 놓인다)
        let Lock { listener, owner: _owner, .. } = lock;
        for stream in listener.incoming() {
            let Ok(mut s) = stream else { continue };
            let _ = s.set_read_timeout(Some(Duration::from_secs(5)));
            if let Some(buf) = read_payload(&mut s) {
                // 반쪽(뒤 실행이 쓰다 끊김)·뒤 실행이 포기한 오래된 넘김은 버린다. 받았음은 인자를 돌리기 전에 알린다
                let Some((ack, (cwd, args))) = accept_payload(&buf, now_ms()) else {
                    tracing::warn!("한 번만 켜기: 덜 오거나 오래된 넘김을 버립니다 ({}바이트)", buf.len());
                    continue;
                };
                if ack && s.write_all(b"k").is_err() {
                    continue;
                }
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

/// 앱을 끌 때 쥔 소켓 파일을 지운다. 그 자리 파일이 이 실행이 bind 한 것(장치·inode)일 때만: 이 실행의 듣기가 먼저 닫혀
/// 뒤 실행이 남은 소켓으로 보고 새로 만들었으면 그 소켓을 지워 다음 실행이 앱을 또 켰다
pub fn release(b: &Bound) {
    let _guard = spot_lock(&b.path);
    if std::fs::metadata(&b.path).is_ok_and(|m| m.dev() == b.dev && m.ino() == b.ino) {
        let _ = std::fs::remove_file(&b.path);
        // 주인 잠금 파일도: 이 실행이 마저 끝나는 사이 켜진 다음 실행이 새 파일로 제 잠금을 쥐게
        let _ = std::fs::remove_file(beside(&b.path, ".owner"));
    }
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

    /// 닫은 소켓이 정말 죽을 때까지: 다른 시험이 바로 그때 자식 프로세스를 띄우면 열린 파일이 자식에 잠깐 옮겨져 10ms 쯤 더 산다
    /// (산 소켓으로 보고 넘기다 끊겨 시험이 열 번에 한두 번 실패했다)
    fn wait_dead(path: &Path) {
        while UnixStream::connect(path).is_ok() {
            std::thread::sleep(Duration::from_millis(10));
        }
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
        let bound = lock.bound();
        let (tx, rx) = mpsc::channel();
        listen(lock, move |args, cwd| tx.send((args, cwd)).unwrap());
        let args = vec!["kordoc-ai".to_string(), "/문서/보고.hwpx".into()];
        assert!(matches!(claim(&path, "/작업", &args), Some(Start::Forwarded)));
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), (args, "/작업".to_string()));
        release(&bound);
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
        // 그 뒤 실행은 같은 길로 다음 자리의 앞 실행에 넘긴다 (앞 실행이 받았다고 답해야 넘긴 것)
        listen(lock, |_, _| {});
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
        wait_dead(&path);
        assert!(path.exists());
        assert!(matches!(claim(&path, "/a", &[]), Some(Start::First(_))));
    }

    #[test]
    fn release_keeps_a_socket_a_later_launch_made() {
        // 64차: 앞 실행의 듣기가 먼저 닫혀 뒤 실행이 남은 소켓으로 보고 새로 만들었는데, 앞 실행이 끝나며 그 소켓을 지웠다
        let path = tmp_dir("release").join("s.sock");
        let Some(Start::First(old)) = claim(&path, "/a", &[]) else { panic!() };
        let old_bound = old.bound();
        drop(old);
        wait_dead(&path);
        let Some(Start::First(later)) = claim(&path, "/b", &[]) else { panic!("뒤 실행이 남은 소켓을 쥐지 못했다") };
        release(&old_bound);
        assert!(path.exists(), "앞 실행이 뒤 실행의 소켓을 지웠다");
        release(&later.bound());
        assert!(!path.exists());
        // 끄는 실행이 아직 끝나지 않았어도(later 가 잠금을 쥔 채) 새로 켜진 실행은 제 주인 잠금을 쥔다
        let Some(Start::First(_next)) = claim(&path, "/c", &[]) else { panic!() };
        drop(later);
        assert!(own(&path).is_err(), "새 실행이 주인 잠금을 쥐지 못했다");
    }

    #[test]
    fn simultaneous_launches_after_a_crash_start_one_app() {
        // 64차: 꺼진 뒤 남은 소켓을 두 실행이 동시에 지우고 bind 해 앱이 둘 켜졌다 (앞 실행의 소켓 파일이 뒤 실행 것에 덮임)
        for round in 0..5 {
            let path = tmp_dir(&format!("race{round}")).join("s.sock");
            drop(UnixListener::bind(&path).unwrap());
            wait_dead(&path);
            let n = 12;
            let gate = std::sync::Arc::new(std::sync::Barrier::new(n));
            let (tx, rx) = mpsc::channel();
            let firsts: Vec<_> = (0..n)
                .map(|i| {
                    let (gate, path, tx) = (gate.clone(), path.clone(), tx.clone());
                    std::thread::spawn(move || {
                        gate.wait();
                        match claim(&path, "/", &[format!("{i}")]) {
                            Some(Start::First(lock)) => {
                                let bound = lock.bound();
                                listen(lock, move |args, _| { let _ = tx.send(args); });
                                Some(bound)
                            }
                            Some(Start::Forwarded) => None,
                            None => panic!("넘기지도 켜지도 못했다"),
                        }
                    })
                })
                .collect::<Vec<_>>()
                .into_iter()
                .filter_map(|t| t.join().unwrap())
                .collect();
            assert_eq!(firsts.len(), 1, "{round}번째: 처음 실행이 {}개", firsts.len());
            let got: Vec<_> = (0..n - 1).map(|_| rx.recv_timeout(Duration::from_secs(5)).expect("넘긴 인자가 오지 않았다")).collect();
            assert_eq!(got.len(), n - 1);
            // 남은 소켓은 처음 실행 것
            let m = std::fs::metadata(&path).unwrap();
            assert_eq!((m.dev(), m.ino()), (firsts[0].dev, firsts[0].ino));
            // 남은 소켓을 지우고 켜진 실행도, 듣기 시작한 뒤에도 주인 잠금을 쥐고 있다 (놓으면 대기 줄이 찰 때 앱이 또 켜진다)
            assert!(own(&path).is_err(), "처음 실행이 주인 잠금을 쥐고 있지 않다");
        }
    }

    #[test]
    fn a_full_queue_is_not_taken_for_a_dead_app() {
        // 65차 rust-shell-5: 앞 실행이 켜지는 동안 대기 줄(128개)이 차면 맥은 연결을 거절한다. 꺼진 실행이 남긴 소켓으로 보고 지워 앱이 둘 켜졌다
        let path = tmp_dir("full").join("s.sock");
        let Some(Start::First(lock)) = claim(&path, "/", &[]) else { panic!() };
        let ino = lock.bound().ino;
        let mut queue = Vec::new();
        let refused = loop {
            match UnixStream::connect(&path) {
                Ok(s) => queue.push(s),
                Err(e) => break e.kind(),
            }
        };
        assert_eq!((refused, queue.len() >= 100), (ErrorKind::ConnectionRefused, true), "{}개", queue.len());
        let later: Vec<_> = (0..3)
            .map(|i| {
                let path = path.clone();
                std::thread::spawn(move || matches!(claim(&path, "/", &["kordoc-ai".into(), format!("/문서/{i}.hwpx")]), Some(Start::Forwarded)))
            })
            .collect();
        std::thread::sleep(Duration::from_millis(400));
        assert!(later.iter().all(|t| !t.is_finished()), "산 앱의 소켓을 지우고 처음 실행으로 켜졌다");
        assert_eq!(std::fs::metadata(&path).unwrap().ino(), ino);
        // 앞 실행이 다 켜져 줄이 빠지면 기다리던 실행도 넘긴다
        drop(queue);
        let (tx, rx) = mpsc::channel();
        listen(lock, move |args, _| if args.len() > 1 { let _ = tx.send(args[1].clone()); });
        assert!(later.into_iter().all(|t| t.join().unwrap()), "앞 실행에 넘기지 못했다");
        let mut got: Vec<_> = (0..3).map(|_| rx.recv_timeout(Duration::from_secs(5)).expect("넘긴 인자가 오지 않았다")).collect();
        got.sort();
        assert_eq!(got, ["/문서/0.hwpx", "/문서/1.hwpx", "/문서/2.hwpx"]);
    }

    #[test]
    fn long_args_wait_for_a_first_launch_that_is_still_starting() {
        // 64차: 앞 실행은 창을 띄운 뒤에야 듣는다. 8KB 버퍼보다 긴 인자는 쓰기가 기다리는데 쓰기마다 5초 상한이라 켜는 데 10초 넘게
        // 걸리면 끊겨 반쪽 인자가 넘어가고, 뒤 실행은 다음 자리에서 처음 실행으로 켜졌다(앱 둘)
        let dir = tmp_dir("slow");
        let a = dir.join("a.sock");
        let b = dir.join("b.sock");
        let Some(Start::First(lock)) = claim(&a, "/", &[]) else { panic!() };
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(11_000));
            listen(lock, move |args, cwd| { let _ = tx.send((args, cwd)); });
        });
        let args: Vec<String> = std::iter::once("kordoc-ai".to_string()).chain((0..400).map(|i| format!("/문서/긴 폴더 이름/보고서_{i:04}_가온시 행정 개선 과제.hwpx"))).collect();
        assert!(args.join("\0").len() > 16_000);
        assert!(matches!(claim_first(&[a, b.clone()], "/작업", &args), Some(Start::Forwarded)), "앞 실행에 넘기지 못했다");
        assert!(!b.exists(), "다음 자리에서 처음 실행으로 켜졌다");
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), (args, "/작업".to_string()));
    }

    #[test]
    fn a_whole_forward_is_answered_without_waiting_for_its_end() {
        let path = tmp_dir("whole").join("s.sock");
        let Some(Start::First(lock)) = claim(&path, "/", &[]) else { panic!() };
        let (tx, rx) = mpsc::channel();
        listen(lock, move |args, _| { let _ = tx.send(args); });
        let args = vec!["kordoc-ai".to_string(), "/문서/보고.hwpx".to_string()];
        let body = encode("/", &args);
        let mut s = UnixStream::connect(&path).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
        // 끝 신호(shutdown) 없이 글만 보낸다
        s.write_all(format!("{HEAD}{} {}\n{body}", now_ms(), body.len()).as_bytes()).unwrap();
        let mut ack = [0u8; 1];
        s.read_exact(&mut ack).expect("다 받고도 끝 신호를 기다렸다");
        assert_eq!((ack[0], rx.recv_timeout(Duration::from_secs(5)).unwrap()), (b'k', args));
    }

    #[test]
    fn half_or_given_up_forwards_are_dropped() {
        let body = encode("/작업", &["kordoc-ai".to_string(), "/a.hwpx".into()]);
        let now = 1_000_000u128;
        let ok = format!("{HEAD}{now} {}\n{body}", body.len());
        assert_eq!(accept_payload(&ok, now + 10).map(|(ack, (cwd, _))| (ack, cwd)), Some((true, "/작업".to_string())));
        // 반쪽 (쓰다 끊김)
        assert!(accept_payload(&ok[..ok.len() - 3], now).is_none());
        // 뒤 실행이 기다리다 포기한 뒤 (그 실행이 스스로 켜 같은 인자를 연다)
        assert!(accept_payload(&ok, now + FORWARD_WAIT.as_millis()).is_none());
        // 옛 판 뒤 실행(머리 없음)은 그대로 받고 답하지 않는다
        assert_eq!(accept_payload(&body, now).map(|(ack, _)| ack), Some(false));
    }
}
