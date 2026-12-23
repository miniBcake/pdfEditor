mod assemble;
mod defaults;
mod edit;
mod engine;
mod font;
mod link;
mod marks;
mod office;
mod shrink;
mod sysfont;

use std::path::{Path, PathBuf};

use assemble::{PageSpec, SaveOptions};
use edit::Edit;
use engine::{Bookmark, Engine, Error, Hit, ImageInfo, ImageOptions, Opened, PageInfo, PageKey, TextRun};
use serde::Serialize;
use tauri::http::{Response, StatusCode, header};
use tauri::{Emitter, Manager, State};

/// 오래 걸리는 일을 화면 · PDF 엔진과 따로 돌린다
async fn background<T: Send + 'static>(f: impl FnOnce() -> Result<T, Error> + Send + 'static) -> Result<T, Error> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| Error::Internal)?
}

#[tauri::command]
async fn open_file(engine: State<'_, Engine>, path: PathBuf, password: Option<String>) -> Result<Opened, Error> {
    if office::is_office(&path) {
        let pdf = background(move || office::to_pdf(&path)).await?;
        return engine.run(move |d| d.open_bytes(pdf, None)).await;
    }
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
async fn page_info(engine: State<'_, Engine>, page: PageKey) -> Result<PageInfo, Error> {
    engine.run(move |d| d.page_info(page)).await
}

#[tauri::command]
async fn page_images(engine: State<'_, Engine>, page: PageKey) -> Result<Vec<ImageInfo>, Error> {
    engine.run(move |d| d.page_images(page)).await
}

#[tauri::command]
async fn edit_page(engine: State<'_, Engine>, page: PageKey, edit: Edit) -> Result<Opened, Error> {
    engine.run(move |d| d.edit(page, &edit)).await
}

#[tauri::command]
async fn outline(engine: State<'_, Engine>, src: u64) -> Result<Vec<Bookmark>, Error> {
    engine.run(move |d| d.outline(src)).await
}

async fn build(engine: &Engine, pages: Vec<PageSpec>, options: SaveOptions) -> Result<Vec<u8>, Error> {
    let wanted = pages.clone();
    let sources = engine.run(move |d| d.gather(&wanted)).await?;
    background(move || assemble::assemble(sources, &pages, &options)).await
}

#[tauri::command]
async fn save_pdf(engine: State<'_, Engine>, pages: Vec<PageSpec>, options: SaveOptions, path: PathBuf) -> Result<usize, Error> {
    let bytes = build(&engine, pages, options).await?;
    background(move || engine::write_atomic(&path, &bytes).map(|()| bytes.len())).await
}

/// 주석 · 양식 값까지 그려 넣은 임시 문서. 인쇄 · 그림 내보내기가 화면과 같은 모습으로 나오게 한다.
#[tauri::command]
async fn compose(engine: State<'_, Engine>, pages: Vec<PageSpec>) -> Result<Opened, Error> {
    let bytes = build(&engine, pages, SaveOptions { lock: assemble::Lock::Plain, ..Default::default() }).await?;
    engine.run(move |d| d.open_bytes(bytes, None)).await
}

#[tauri::command]
async fn save_docx(engine: State<'_, Engine>, pages: Vec<PageSpec>, path: PathBuf) -> Result<(), Error> {
    let pdf = build(&engine, pages, SaveOptions { lock: assemble::Lock::None, ..Default::default() }).await?;
    background(move || engine::write_atomic(&path, &office::to_docx(&pdf)?)).await
}

/// 글상자 · 내용 고치기에서 고를 수 있는, 이 PC 에 깔린 글꼴 이름들
#[tauri::command]
async fn font_names() -> Result<Vec<&'static str>, Error> {
    background(|| Ok(sysfont::families().iter().map(|f| f.name.as_str()).collect())).await
}

#[tauri::command]
fn office_apps() -> office::Apps {
    office::apps()
}

#[tauri::command]
async fn export_image(engine: State<'_, Engine>, page: PageKey, options: ImageOptions, path: PathBuf) -> Result<(), Error> {
    engine.run(move |d| d.export_image(page, options, &path)).await
}

/// 문서 속 링크 열기. 화면이 주소를 넘기는 게 아니라 '몇 번째 링크' 만 넘기고, 주소는 원본에서 다시 읽어 검사한다.
#[tauri::command]
async fn open_url(engine: State<'_, Engine>, page: PageKey, annot: usize) -> Result<(), Error> {
    let url = engine.run(move |d| d.link_url(page, annot)).await?;
    link::open(&url)
}

#[derive(Serialize)]
struct Picture {
    /// PNG (base64)
    png: String,
    w: u32,
    h: u32,
}

/// 서명 · 도장 그림 파일 읽기. 넉넉한 크기로만 줄여 문서가 커지지 않게 한다.
#[tauri::command]
async fn read_picture(path: PathBuf) -> Result<Picture, Error> {
    background(move || picture(&path)).await
}

fn picture(path: &Path) -> Result<Picture, Error> {
    const MAX: u32 = 1200;
    let mut img = image::ImageReader::open(path)?.with_guessed_format()?.decode()?;
    if img.width().max(img.height()) > MAX {
        img = img.resize(MAX, MAX, image::imageops::FilterType::Triangle);
    }
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::from(img.to_rgba8()).write_to(&mut out, image::ImageFormat::Png)?;
    Ok(Picture { png: marks::base64(out.get_ref()), w: img.width(), h: img.height() })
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

/// PDF 기본 앱이 이 앱인지. 설치된 앱이 아니면 null.
#[tauri::command]
async fn default_app() -> Result<Option<bool>, Error> {
    background(|| Ok(defaults::is_default())).await
}

/// 윈도우의 기본 앱 설정에서 이 앱 화면을 연다.
#[tauri::command]
fn open_default_apps() -> Result<(), Error> {
    defaults::open_settings()
}

/// 연결 프로그램으로 열었을 때 넘어온 파일들.
#[tauri::command]
fn launch_files() -> Vec<String> {
    files_in(std::env::args())
}

fn files_in(args: impl Iterator<Item = String>) -> Vec<String> {
    args.skip(1).filter(|a| Path::new(a).is_file()).collect()
}

/// `page://localhost/{src}/{index}/{rot}/{scale}[/lcd]` → BMP. 주소가 내용을 다 정하므로 웹뷰가 마음껏 캐시해도 된다.
/// lcd: 화면에 1:1 로 보일 그림이라 글자를 ClearType 처럼 그린다 (인쇄 · 미리보기 그림에는 붙이지 않는다)
fn parse_page_url(path: &str) -> Option<(PageKey, f32, bool)> {
    let mut it = path.trim_matches('/').split('/');
    let key = PageKey { src: it.next()?.parse().ok()?, index: it.next()?.parse().ok()?, rot: it.next()?.parse().ok()? };
    let scale: f32 = it.next()?.parse().ok()?;
    let lcd = match it.next() {
        None => false,
        Some("lcd") => true,
        Some(_) => return None,
    };
    (scale > 0.0 && scale <= 16.0).then_some((key, scale, lcd))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 이미 떠 있으면 새 창 대신 그 창의 탭으로 연다 (가장 먼저 등록해야 한다)
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            let files: Vec<String> = args.into_iter().skip(1).map(|a| Path::new(&cwd).join(a)).filter(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned()).collect();
            if !files.is_empty() {
                let _ = app.emit("open-files", files);
            }
        }))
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
                    Some((key, scale, lcd)) => engine.run(move |d| d.render(key, scale, lcd)).await.ok(),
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
            page_info,
            page_images,
            edit_page,
            save_pdf,
            compose,
            save_docx,
            font_names,
            office_apps,
            export_image,
            open_url,
            read_picture,
            paths_exist,
            launch_files,
            open_link,
            default_app,
            open_default_apps
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    #[test]
    fn page_url() {
        let (k, s, lcd) = super::parse_page_url("/17/3/90/1.5").unwrap();
        assert_eq!((k.src, k.index, k.rot, s, lcd), (17, 3, 90, 1.5, false));
        assert!(super::parse_page_url("/17/3/90/1.5/lcd").unwrap().2);
        assert!(super::parse_page_url("/17/3/90/1.5/x").is_none());
        assert!(super::parse_page_url("/17/3/90").is_none());
        assert!(super::parse_page_url("/17/x/90/1").is_none());
        assert!(super::parse_page_url("/17/3/90/100").is_none());
    }
}
