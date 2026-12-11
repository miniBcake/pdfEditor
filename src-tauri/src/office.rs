//! Word · Excel · PowerPoint 변환. 이 PC 에 깔린 Office 를 창 없이 불러 맡긴다 (변환기를 따로 담지 않아 프로그램이 커지지 않는다).

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::engine::Error;

const TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Debug, Serialize)]
pub struct Apps {
    word: bool,
    excel: bool,
    powerpoint: bool,
}

pub fn apps() -> Apps {
    Apps { word: installed("Word.Application"), excel: installed("Excel.Application"), powerpoint: installed("PowerPoint.Application") }
}

#[cfg(windows)]
fn installed(prog_id: &str) -> bool {
    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CLSIDFromProgID(prog_id: *const u16, clsid: *mut [u8; 16]) -> i32;
    }
    let wide: Vec<u16> = prog_id.encode_utf16().chain([0]).collect();
    let mut clsid = [0u8; 16];
    // SAFETY: 글자열은 0 으로 끝나고, clsid 는 GUID 크기(16바이트)의 쓸 수 있는 자리다.
    unsafe { CLSIDFromProgID(wide.as_ptr(), &mut clsid) == 0 }
}

#[cfg(not(windows))]
fn installed(_: &str) -> bool {
    false
}

#[derive(Clone, Copy)]
enum Job {
    WordToPdf,
    ExcelToPdf,
    PowerPointToPdf,
    PdfToWord,
}

/// 경로는 스크립트에 끼워 넣지 않고 환경 변수로만 넘긴다: 파일 이름이 명령으로 읽힐 일이 없다.
/// 매크로는 끄고(AutomationSecurity 3), 원본은 읽기 전용으로 열고, 바깥 연결은 새로 고치지 않는다.
/// 암호가 걸린 파일은 보이지 않는 창이 암호를 기다리며 멈추지 않게 아무 암호나 넣어 바로 실패시킨다.
impl Job {
    fn script(self) -> &'static str {
        match self {
            Job::WordToPdf => {
                "$a = New-Object -ComObject Word.Application
try { $a.Visible = $false; $a.DisplayAlerts = 0; $a.AutomationSecurity = 3
  $d = $a.Documents.Open($env:KIVE_FROM, $false, $true, $false, '-'); $d.ExportAsFixedFormat($env:KIVE_TO, 17); $d.Saved = $true; $d.Close() }
finally { $a.Quit() }"
            }
            Job::PdfToWord => {
                "$a = New-Object -ComObject Word.Application
try { $a.Visible = $false; $a.DisplayAlerts = 0; $a.AutomationSecurity = 3
  $d = $a.Documents.Open($env:KIVE_FROM, $false, $true, $false); $to = [ref]$env:KIVE_TO; $kind = [ref]16; $d.SaveAs2($to, $kind); $d.Saved = $true; $d.Close() }
finally { $a.Quit() }"
            }
            Job::ExcelToPdf => {
                "$a = New-Object -ComObject Excel.Application
try { $a.Visible = $false; $a.DisplayAlerts = $false; $a.AutomationSecurity = 3; $a.EnableEvents = $false
  $d = $a.Workbooks.Open($env:KIVE_FROM, 0, $true, 5, '-'); $d.ExportAsFixedFormat(0, $env:KIVE_TO); $d.Close($false) }
finally { $a.Quit() }"
            }
            // PowerPoint 는 창 하나를 나눠 쓰므로, 사용자가 따로 열어 둔 것이 있으면 끝내지 않는다
            Job::PowerPointToPdf => {
                "$a = New-Object -ComObject PowerPoint.Application
try { $a.DisplayAlerts = 1; $a.AutomationSecurity = 3
  $d = $a.Presentations.Open($env:KIVE_FROM + '::-', -1, 0, 0); $d.SaveAs($env:KIVE_TO, 32); $d.Close() }
finally { if ($a.Presentations.Count -eq 0) { $a.Quit() } }"
            }
        }
    }
}

fn job_for(path: &Path) -> Option<Job> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "doc" | "docx" | "rtf" => Some(Job::WordToPdf),
        "xls" | "xlsx" => Some(Job::ExcelToPdf),
        "ppt" | "pptx" => Some(Job::PowerPointToPdf),
        _ => None,
    }
}

pub fn is_office(path: &Path) -> bool {
    job_for(path).is_some()
}

/// Office 문서 → PDF 바이트
pub fn to_pdf(path: &Path) -> Result<Vec<u8>, Error> {
    let job = job_for(path).ok_or_else(|| Error::Invalid("not an office file".into()))?;
    let out = Temp::new("pdf")?;
    run(job, path, &out.0)?;
    Ok(std::fs::read(&out.0)?)
}

/// PDF 바이트 → Word 문서 바이트
pub fn to_docx(pdf: &[u8]) -> Result<Vec<u8>, Error> {
    let (from, to) = (Temp::new("pdf")?, Temp::new("docx")?);
    std::fs::write(&from.0, pdf)?;
    run(Job::PdfToWord, &from.0, &to.0)?;
    Ok(std::fs::read(&to.0)?)
}

/// 다 쓰면 지워지는 임시 파일 이름. 남이 미리 만들어 둘 수 없게 알아맞힐 수 없는 이름을 쓴다.
struct Temp(PathBuf);

impl Temp {
    fn new(ext: &str) -> Result<Self, Error> {
        let mut r = [0u8; 16];
        getrandom::fill(&mut r).map_err(|e| Error::Io(e.to_string()))?;
        let name: String = r.iter().map(|b| format!("{b:02x}")).collect();
        Ok(Temp(std::env::temp_dir().join(format!("kive-{name}.{ext}"))))
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn run(job: Job, from: &Path, to: &Path) -> Result<(), Error> {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let exe = PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let mut cmd = Command::new(exe);
    cmd.args(["-NoProfile", "-NonInteractive", "-Command"])
        .arg(format!("$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8\n{}", job.script()))
        .env("KIVE_FROM", from)
        .env("KIVE_TO", to)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn()?;
    let start = Instant::now();
    loop {
        if child.try_wait()?.is_some() {
            break;
        }
        if start.elapsed() > TIMEOUT {
            let _ = child.kill();
            return Err(Error::Office("timeout".into()));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let out = child.wait_with_output()?;
    if out.status.success() && to.exists() {
        return Ok(());
    }
    // 오류 글에는 파일 경로가 들어 있을 수 있어 첫 줄만 넘긴다
    let err = String::from_utf8_lossy(&out.stderr);
    Err(Error::Office(err.lines().next().unwrap_or("failed").chars().take(200).collect()))
}
