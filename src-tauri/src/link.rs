//! 문서 속 링크 열기. PDF 는 믿을 수 없는 입력이므로 웹 · 메일 주소만, 정리된 모양으로만 연다.

use tauri::Url;

use crate::engine::Error;

/// 열어도 되는 주소면 정리한 주소, 아니면 None.
/// 파일 · 프로그램 실행 · 자바스크립트 주소는 막고, 비슷하게 생긴 글자로 속이는 도메인은 xn-- 로 바꿔 드러낸다.
pub fn safe(raw: &str) -> Option<Url> {
    let raw = raw.trim();
    if raw.len() > 2048 || raw.chars().any(char::is_control) {
        return None;
    }
    // 'www.example.com' 처럼 앞을 빼고 적은 문서가 많다
    let url = if raw.to_ascii_lowercase().starts_with("www.") { Url::parse(&format!("http://{raw}")) } else { Url::parse(raw) }.ok()?;
    let ok = match url.scheme() {
        // 주소 안의 아이디 · 암호는 'https://은행@가짜.com' 처럼 속이는 데 쓰인다
        "http" | "https" => url.host_str().is_some_and(|h| !h.is_empty()) && url.username().is_empty() && url.password().is_none(),
        "mailto" => !url.path().is_empty(),
        _ => false,
    };
    (ok && url.as_str().is_ascii() && !url.as_str().contains(['"', '\\', ' ', '<', '>', '^', '|', '`'])).then_some(url)
}

/// 기본 브라우저 · 메일 프로그램으로 연다. 명령줄을 거치지 않으므로 주소가 명령으로 읽힐 일이 없다.
pub fn open(url: &str) -> Result<(), Error> {
    let url = safe(url).ok_or(Error::Blocked)?;
    shell_open(url.as_str())
}

#[cfg(windows)]
pub(crate) fn shell_open(target: &str) -> Result<(), Error> {
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(hwnd: isize, verb: *const u16, file: *const u16, args: *const u16, dir: *const u16, show: i32) -> isize;
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (verb, file) = (wide("open"), wide(target));
    // SAFETY: 두 글자열은 0 으로 끝나고 호출이 끝날 때까지 살아 있다.
    let r = unsafe { ShellExecuteW(0, verb.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), 1) };
    if r > 32 { Ok(()) } else { Err(Error::Io(format!("ShellExecute {r}"))) }
}

#[cfg(not(windows))]
pub(crate) fn shell_open(_: &str) -> Result<(), Error> {
    Err(Error::Blocked)
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_web_and_mail() {
        let ok = |s: &str| super::safe(s).map(String::from);
        assert_eq!(ok("https://example.com/a?b=1,2").as_deref(), Some("https://example.com/a?b=1,2"));
        assert_eq!(ok("www.example.com").as_deref(), Some("http://www.example.com/"));
        assert_eq!(ok("mailto:a@b.com").as_deref(), Some("mailto:a@b.com"));
        assert!(ok("https://\u{430}pple.com").unwrap().contains("xn--"), "키릴 문자로 흉내 낸 주소가 드러난다");
        for bad in [
            "javascript:alert(1)",
            "file:///C:/Windows/System32/calc.exe",
            "C:\\Windows\\System32\\calc.exe",
            "\\\\server\\share\\a.exe",
            "ms-msdt:/id",
            "search-ms:query=x",
            "https://bank.com@evil.com/",
            "data:text/html,x",
            "http://",
            "https://a.com/\u{0}x",
            "calc.exe",
            "",
        ] {
            assert_eq!(ok(bad), None, "{bad}");
        }
    }
}
