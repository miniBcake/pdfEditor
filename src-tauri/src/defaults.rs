//! 이 앱이 PDF 기본 앱인지 보고, 바꾸는 윈도우 설정 화면을 연다.
//! 윈도우는 프로그램이 스스로 기본 앱이 되는 것을 막으므로 마지막 선택은 사용자가 한다.

use crate::engine::Error;

/// 설치할 때 nsis/hooks.nsh 가 등록하는 이름들. 두 곳이 같아야 한다.
const PROGID: &str = "kive.pdf-editor.pdf";
const SETTINGS: &str = "ms-settings:defaultapps?registeredAppMachine=kive.pdf-editor";

/// PDF 기본 앱이 이 실행 파일인지. 설치된 앱이 아니면(개발 중 등) None.
pub fn is_default() -> Option<bool> {
    let me = std::env::current_exe().ok()?.to_string_lossy().to_lowercase();
    let mine = |key: &str| exe_of(key).is_some_and(|exe| exe.to_lowercase() == me);
    mine(PROGID).then(|| mine(".pdf"))
}

pub fn open_settings() -> Result<(), Error> {
    crate::link::shell_open(SETTINGS)
}

/// 확장자나 ProgID 를 여는 실행 파일 (이 사용자가 고른 기본 앱까지 반영된 값)
#[cfg(windows)]
fn exe_of(key: &str) -> Option<String> {
    #[link(name = "shlwapi")]
    unsafe extern "system" {
        fn AssocQueryStringW(flags: u32, kind: i32, assoc: *const u16, extra: *const u16, out: *mut u16, len: *mut u32) -> i32;
    }
    const IGNORE_UNKNOWN: u32 = 0x400;
    const EXECUTABLE: i32 = 2;
    let key: Vec<u16> = key.encode_utf16().chain([0]).collect();
    let mut out = [0u16; 1024];
    let mut len = out.len() as u32;
    // SAFETY: key 는 0 으로 끝나고, len 은 out 의 실제 길이다.
    let r = unsafe { AssocQueryStringW(IGNORE_UNKNOWN, EXECUTABLE, key.as_ptr(), std::ptr::null(), out.as_mut_ptr(), &mut len) };
    // len 은 끝의 0 까지 센 길이
    (r == 0).then(|| String::from_utf16_lossy(&out[..(len as usize).saturating_sub(1).min(out.len())]))
}

#[cfg(not(windows))]
fn exe_of(_: &str) -> Option<String> {
    None
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn reads_association() {
        assert_eq!(super::exe_of("kive.no-such-type"), None);
        let exe = super::exe_of("Folder").expect("탐색기 연결은 늘 있다");
        assert!(exe.to_lowercase().ends_with("explorer.exe"), "{exe}");
        assert_eq!(super::is_default(), None, "테스트 실행 파일은 설치된 앱이 아니다");
    }
}
