mod engine;

use std::path::PathBuf;

use engine::{Bookmark, Engine, Error, Hit, Opened, PageKey, TextRun};
use tauri::http::{Response, StatusCode, header};
use tauri::{Manager, State};

#[tauri::command]
async fn open_file(engine: State<'_, Engine>, path: PathBuf, password: Option<String>) -> Result<Opened, Error> {
    engine.run(move |d| d.open(&path, password.as_deref())).await
}

#[tauri::command]
async fn close_sources(engine: State<'_, Engine>, srcs: Vec<u64>) -> Result<(), Error> {
    engine.run(move |d| Ok(d.close(&srcs))).await
}

#[tauri::command]
async fn find_text(engine: State<'_, Engine>, pages: Vec<PageKey>, query: String) -> Result<Vec<Hit>, Error> {
    engine.run(move |d| d.find(&pages, &query)).await
}

#[tauri::command]
async fn page_text(engine: State<'_, Engine>, page: PageKey) -> Result<Vec<TextRun>, Error> {
    engine.run(move |d| d.page_text(page)).await
}

#[tauri::command]
async fn save_pdf(
    engine: State<'_, Engine>,
    pages: Vec<PageKey>,
    outline: Vec<Bookmark>,
    path: PathBuf,
    password: Option<String>,
) -> Result<(), Error> {
    engine.run(move |d| d.save(&pages, &outline, &path, password.as_deref())).await
}

#[tauri::command]
async fn outline(engine: State<'_, Engine>, src: u64) -> Result<Vec<Bookmark>, Error> {
    engine.run(move |d| d.outline(src)).await
}

#[tauri::command]
async fn export_png(engine: State<'_, Engine>, page: PageKey, dpi: f32, path: PathBuf) -> Result<(), Error> {
    engine.run(move |d| d.export_png(page, dpi, &path)).await
}

/// 덮어쓰기 확인 · 최근 파일 정리용.
#[tauri::command]
fn paths_exist(paths: Vec<PathBuf>) -> Vec<bool> {
    paths.iter().map(|p| p.exists()).collect()
}

/// 정보 창의 버튼: 설치 폴더의 licenses 폴더나 GitHub 저장소를 연다. 웹뷰가 아무 경로나 열지 못하게 두 곳만 받는다.
#[tauri::command]
fn open_link(app: tauri::AppHandle, kind: String) -> Result<(), Error> {
    let target: std::ffi::OsString = match kind.as_str() {
        "licenses" => app.path().resource_dir().map_err(|e| Error::Io(e.to_string()))?.join("licenses").into(),
        "github" => "https://github.com/miniBcake/pdfEditor".into(),
        _ => return Err(Error::Io(format!("unknown link: {kind}"))),
    };
    // 탐색기는 폴더는 탐색기로, 주소는 기본 브라우저로 연다
    std::process::Command::new("explorer").arg(target).spawn()?;
    Ok(())
}

/// 연결 프로그램으로 열었을 때 넘어온 파일들.
#[tauri::command]
fn launch_files() -> Vec<String> {
    std::env::args().skip(1).filter(|a| std::path::Path::new(a).is_file()).collect()
}

/// `page://localhost/{src}/{index}/{rot}/{scale}` → BMP. 주소가 내용을 다 정하므로 웹뷰가 마음껏 캐시해도 된다.
fn parse_page_url(path: &str) -> Option<(PageKey, f32)> {
    let mut it = path.trim_matches('/').split('/');
    let key = PageKey { src: it.next()?.parse().ok()?, index: it.next()?.parse().ok()?, rot: it.next()?.parse().ok()? };
    let scale: f32 = it.next()?.parse().ok()?;
    (scale > 0.0 && scale <= 16.0).then_some((key, scale))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .setup(|app| {
            let dll = app.path().resource_dir()?.join("pdfium.dll");
            app.manage(Engine::start(dll)?);
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("page", |ctx, request, responder| {
            let engine = ctx.app_handle().state::<Engine>().inner().clone();
            let parsed = parse_page_url(request.uri().path());
            tauri::async_runtime::spawn(async move {
                // ponytail: 요청이 온 순서대로 그린다. 빠르게 스크롤하면 지나간 페이지도 그리는데, 느리다 싶으면 취소 큐로.
                let result = match parsed {
                    Some((key, scale)) => engine.run(move |d| d.render(key, scale)).await.ok(),
                    None => None,
                };
                let response = match result {
                    Some((w, h, px)) => Response::builder()
                        .header(header::CONTENT_TYPE, "image/bmp")
                        .header(header::CACHE_CONTROL, "max-age=31536000, immutable")
                        .body(engine::bmp(w, h, &px)),
                    None => Response::builder().status(StatusCode::NOT_FOUND).body(Vec::new()),
                };
                responder.respond(response.expect("valid response"));
            });
        })
        .invoke_handler(tauri::generate_handler![
            open_file,
            close_sources,
            find_text,
            page_text,
            outline,
            save_pdf,
            export_png,
            paths_exist,
            launch_files,
            open_link
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn page_url() {
        let (k, s) = super::parse_page_url("/17/3/90/1.5").unwrap();
        assert_eq!((k.src, k.index, k.rot, s), (17, 3, 90, 1.5));
        assert!(super::parse_page_url("/17/3/90").is_none());
        assert!(super::parse_page_url("/17/x/90/1").is_none());
        assert!(super::parse_page_url("/17/3/90/100").is_none());
    }
}
