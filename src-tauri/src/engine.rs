//! PDF 엔진. PDFium 은 스레드 안전하지 않으므로 전용 스레드 하나가 열린 문서를 모두 들고 있고,
//! 다른 곳에서는 [`Engine::run`] 으로 그 스레드에 작업을 보낸다.

use std::collections::HashMap;
use std::fs;
use std::io::BufWriter;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::mpsc;

use image::ImageFormat;
use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};

use crate::assemble::{PageSpec, Source};
use crate::edit::{self, Edit};

/// 화면 문구는 프런트엔드가 `kind` 로 골라 보여 준다. `detail` 은 원인 설명(로그·툴팁용).
#[derive(Debug, thiserror::Error, Serialize)]
#[serde(tag = "kind", content = "detail", rename_all = "camelCase")]
pub enum Error {
    #[error("password required")]
    NeedPassword,
    #[error("wrong password")]
    WrongPassword,
    #[error("not a readable PDF: {0}")]
    Invalid(String),
    #[error("document has no pages")]
    Empty,
    #[error("file error: {0}")]
    Io(String),
    #[error("pdf error: {0}")]
    Pdf(String),
    /// 이 글은 고칠 수 없다 (그림 속 글자이거나 다른 내용과 묶여 있음)
    #[error("this content cannot be edited")]
    NotEditable,
    /// 편집 · 인쇄 제한이 걸린 문서라 암호를 없앨 수 없다
    #[error("the document has usage restrictions")]
    Restricted,
    /// 열 수 없는 주소 (허용하지 않는 종류)
    #[error("blocked link")]
    Blocked,
    /// 변환할 Office 프로그램이 없거나 실패
    #[error("office: {0}")]
    Office(String),
    #[error("engine crashed")]
    Internal,
}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error::Io(e.to_string())
    }
}

impl From<PdfiumError> for Error {
    fn from(e: PdfiumError) -> Self {
        Error::Pdf(format!("{e:?}"))
    }
}

impl From<image::ImageError> for Error {
    fn from(e: image::ImageError) -> Self {
        Error::Invalid(e.to_string())
    }
}

impl From<lopdf::Error> for Error {
    fn from(e: lopdf::Error) -> Self {
        Error::Pdf(e.to_string())
    }
}

/// 편집 중인 문서의 한 쪽: 어느 원본의 몇 번째 쪽을 몇 도 더 돌려서 쓰는지.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct PageKey {
    pub src: u64,
    pub index: i32,
    /// 편집기에서 더한 회전 (0/90/180/270, 시계 방향)
    pub rot: u16,
}

#[derive(Debug, Serialize)]
pub struct Opened {
    pub src: u64,
    /// 쪽마다 [폭, 높이] pt. 원본에 적힌 회전(/Rotate)이 이미 반영된 크기.
    pub sizes: Vec<[f32; 2]>,
    /// 암호를 넣어 연 문서
    pub locked: bool,
    /// 전자서명이 있는 문서 (고쳐 저장하면 서명이 무효가 된다)
    pub signed: bool,
}

/// 쪽에 원래 있던 링크 · 주석 · 양식 칸. 자리는 모두 편집기 회전 전 쪽에 대한 비율, `annot` 은 /Annots 안 위치.
#[derive(Debug, Default, Serialize)]
pub struct PageInfo {
    pub links: Vec<LinkInfo>,
    pub notes: Vec<NoteInfo>,
    pub fields: Vec<FieldInfo>,
}

#[derive(Debug, Serialize)]
pub struct LinkInfo {
    pub annot: usize,
    pub rect: [f32; 4],
    /// 같은 문서 안의 쪽 번호
    pub page: Option<u32>,
    /// 열어도 되는 바깥 주소. 둘 다 없으면 막은 링크 (파일 실행 · 자바스크립트 등).
    pub url: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct NoteInfo {
    pub annot: usize,
    pub rect: [f32; 4],
    pub text: String,
}

#[derive(Debug, Serialize)]
pub struct FieldInfo {
    pub annot: usize,
    pub rect: [f32; 4],
    /// "text" | "multiline" | "check" | "radio" | "choice"
    pub kind: &'static str,
    pub name: String,
    pub value: String,
    pub options: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct ImageInfo {
    pub object: usize,
    pub rect: [f32; 4],
}

/// 쪽 그림 파일의 형식
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageOptions {
    pub dpi: f32,
    /// JPG 품질 (1~100). 없으면 PNG
    pub quality: Option<u8>,
}

#[derive(Debug, Serialize)]
pub struct Hit {
    /// `find` 에 넘긴 pages 안에서의 위치
    pub row: usize,
    /// 화면에 보이는(회전까지 반영한) 페이지 크기에 대한 비율 [x0, y0, x1, y1], 왼쪽 위가 0
    pub rect: [f32; 4],
}

/// 한 줄 안에 이어진 글자 조각. 화면의 투명 글자층이 이걸로 선택 · 복사를 받는다.
#[derive(Debug, Serialize)]
pub struct TextRun {
    pub text: String,
    /// 편집기 회전 전(원본 방향) 페이지에 대한 비율 [x0, y0, x1, y1]. 회전은 화면이 글자층째 돌린다.
    pub rect: [f32; 4],
    /// 위에서 아래로 쓴 줄 (바인더 책등 등)
    pub vertical: bool,
}

/// 목차 한 항목. 읽을 때 index 는 원본 쪽 번호, 저장할 때는 새 파일의 쪽 번호(0부터). 가리키는 쪽이 없으면 None.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Bookmark {
    pub title: String,
    pub index: Option<u32>,
    pub children: Vec<Bookmark>,
}

type Job = Box<dyn for<'a> FnOnce(&mut Docs<'a>) + Send>;

#[derive(Clone)]
pub struct Engine {
    tx: mpsc::Sender<Job>,
}

impl Engine {
    /// `dll` 의 PDFium 을 불러 전용 스레드를 띄운다.
    pub fn start(dll: PathBuf) -> Result<Self, String> {
        let (tx, rx) = mpsc::channel::<Job>();
        let (ready_tx, ready_rx) = mpsc::channel();
        std::thread::Builder::new()
            .name("pdfium".into())
            .spawn(move || {
                let pdfium = match Pdfium::bind_to_library(&dll) {
                    Ok(bindings) => Pdfium::new(bindings),
                    Err(e) => {
                        let _ = ready_tx.send(Err(format!("{}: {e:?}", dll.display())));
                        return;
                    }
                };
                let _ = ready_tx.send(Ok(()));
                // 세션마다 다른 번호에서 시작한다: 페이지 그림 주소에 들어가므로 지난 실행의 캐시와 섞이지 않게.
                let first = std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map_or(1, |d| d.as_millis() as u64 * 1000);
                let mut docs = Docs { pdfium: &pdfium, sources: HashMap::new(), next: first };
                for job in rx {
                    // 작업 하나가 패닉해도 스레드는 살아 있게. 그 작업의 응답 채널만 닫혀 Internal 오류가 된다.
                    let _ = catch_unwind(AssertUnwindSafe(|| job(&mut docs)));
                }
            })
            .map_err(|e| e.to_string())?;
        ready_rx.recv().map_err(|e| e.to_string())??;
        Ok(Engine { tx })
    }

    pub async fn run<T: Send + 'static>(
        &self,
        f: impl for<'a> FnOnce(&mut Docs<'a>) -> Result<T, Error> + Send + 'static,
    ) -> Result<T, Error> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.tx
            .send(Box::new(move |docs| {
                let _ = tx.send(f(docs));
            }))
            .map_err(|_| Error::Internal)?;
        rx.await.map_err(|_| Error::Internal)?
    }

    /// 비동기 런타임 밖에서 쓰는 동기 버전 (테스트용).
    #[cfg(test)]
    pub fn run_blocking<T: Send + 'static>(
        &self,
        f: impl for<'a> FnOnce(&mut Docs<'a>) -> Result<T, Error> + Send + 'static,
    ) -> Result<T, Error> {
        let (tx, rx) = mpsc::channel();
        self.tx
            .send(Box::new(move |docs| {
                let _ = tx.send(f(docs));
            }))
            .map_err(|_| Error::Internal)?;
        rx.recv().map_err(|_| Error::Internal)?
    }
}

pub struct Docs<'a> {
    pdfium: &'a Pdfium,
    sources: HashMap<u64, Opening<'a>>,
    next: u64,
}

struct Opening<'a> {
    doc: PdfDocument<'a>,
    /// 저장할 때 같은 암호를 다시 걸기 위해 들고 있는다 (파일이나 화면으로는 내보내지 않는다)
    password: Option<String>,
}

/// 화면용 그림 한 장의 최대 픽셀 수. 아주 큰 쪽이나 높은 배율에서 메모리를 다 쓰지 않게 해상도를 낮춘다.
const MAX_VIEW_PIXELS: f32 = 40_000_000.0;
const MAX_EXPORT_PIXELS: f32 = 160_000_000.0;

fn fit_scale(page: &PdfPage, scale: f32, max_pixels: f32) -> f32 {
    let area = page.width().value * page.height().value;
    scale.min((max_pixels / area.max(1.0)).sqrt())
}

fn rotation(deg: u16) -> PdfPageRenderRotation {
    match deg % 360 {
        90 => PdfPageRenderRotation::Degrees90,
        180 => PdfPageRenderRotation::Degrees180,
        270 => PdfPageRenderRotation::Degrees270,
        _ => PdfPageRenderRotation::None,
    }
}

fn render_config(scale: f32, rot: u16) -> PdfRenderConfig {
    PdfRenderConfig::new()
        .scale_page_by_factor(scale)
        .rotate(rotation(rot), true)
        .set_format(PdfBitmapFormat::BGRA)
        .set_reverse_byte_order(false) // 기본값은 RGBA 로 뒤집어 준다. BMP 가 바로 쓰는 BGRA 그대로 받는다.
        .set_clear_color(PdfColor::WHITE)
        .render_form_data(true)
        .render_annotations(true)
}

impl<'a> Docs<'a> {
    fn add(&mut self, doc: PdfDocument<'a>, password: Option<&str>) -> Result<Opened, Error> {
        let sizes: Vec<[f32; 2]> = doc.pages().iter().map(|p| [p.width().value, p.height().value]).collect();
        if sizes.is_empty() {
            return Err(Error::Empty);
        }
        let src = self.next;
        self.next += 1;
        let signed = !doc.signatures().is_empty();
        let password = password.map(str::to_string);
        let locked = password.is_some();
        self.sources.insert(src, Opening { doc, password });
        Ok(Opened { src, sizes, locked, signed })
    }

    /// PDF 는 그대로, 이미지는 A4 한 쪽짜리 PDF 로 만들어 연다.
    pub fn open(&mut self, path: &Path, password: Option<&str>) -> Result<Opened, Error> {
        let is_pdf = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
        if !is_pdf {
            let doc = image_to_pdf(self.pdfium, path)?;
            return self.add(doc, None);
        }
        // 원본을 메모리에 들고 있으므로 같은 파일에 덮어써도 안전하다.
        self.open_bytes(fs::read(path)?, password)
    }

    pub fn open_bytes(&mut self, bytes: Vec<u8>, password: Option<&str>) -> Result<Opened, Error> {
        let doc = self.pdfium.load_pdf_from_byte_vec(bytes, password).map_err(|e| match e {
            PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::PasswordError) => {
                if password.is_some() { Error::WrongPassword } else { Error::NeedPassword }
            }
            other => Error::Invalid(format!("{other:?}")),
        })?;
        self.add(doc, password)
    }

    pub fn close(&mut self, srcs: &[u64]) {
        for s in srcs {
            self.sources.remove(s);
        }
    }

    fn doc(&self, src: u64) -> Result<&PdfDocument<'a>, Error> {
        self.sources.get(&src).map(|s| &s.doc).ok_or(Error::Internal)
    }

    fn page(&self, k: PageKey) -> Result<PdfPage<'a>, Error> {
        Ok(self.doc(k.src)?.pages().get(k.index)?)
    }

    /// `scale` = 1pt 당 픽셀. 결과는 위에서 아래로 쌓인 BGRA 픽셀.
    pub fn render(&self, k: PageKey, scale: f32, lcd: bool) -> Result<(u32, u32, Vec<u8>), Error> {
        let page = self.page(k)?;
        let mut config = render_config(fit_scale(&page, scale, MAX_VIEW_PIXELS), k.rot);
        if lcd {
            // PDFium 은 투명도가 있는 그림에는 LCD 글자를 쓰지 않는다: 불투명(BGRx)으로 그리고 비는 칸을 채운다
            config = config.set_format(PdfBitmapFormat::BGRx).use_lcd_text_rendering(true);
        }
        let bmp = page.render_with_config(&config)?;
        let mut px = bmp.as_raw_bytes();
        if lcd {
            px.chunks_exact_mut(4).for_each(|p| p[3] = 255);
        }
        Ok((bmp.width() as u32, bmp.height() as u32, px))
    }

    /// 대소문자 구분 없이 찾는다.
    pub fn find(&self, pages: &[PageKey], query: &str) -> Result<Vec<Hit>, Error> {
        let mut hits = Vec::new();
        if query.trim().is_empty() {
            return Ok(hits);
        }
        // 화면 좌표 변환은 원래 방향(rot=0)에서 하고, 편집기 회전은 비율 위에서 돌린다.
        for (row, k) in pages.iter().enumerate() {
            let page = self.page(*k)?;
            let text = page.text()?;
            let search = text.search(query, &PdfSearchOptions::new())?;
            while let Some(found) = search.find_next() {
                for seg in found.iter() {
                    hits.push(Hit { row, rect: rotate_rect(ratio_rect(&page, seg.bounds())?, k.rot) });
                }
            }
        }
        Ok(hits)
    }

    /// 쪽의 글줄들 (편집기 회전과 무관하므로 rot 는 보지 않는다).
    /// 화면은 줄마다 상자 하나를 깔고, 복사하면 상자마다 줄이 바뀌므로 같은 줄 조각은 여기서 합친다.
    pub fn page_text(&self, k: PageKey) -> Result<Vec<TextRun>, Error> {
        let page = self.page(k)?;
        let text = page.text()?;
        let mut lines: Vec<(String, PdfRect, bool)> = Vec::new();
        for seg in text.segments().iter() {
            let t = seg.text();
            if t.trim().is_empty() {
                continue;
            }
            let joined = lines.last_mut().is_some_and(|last| join_same_line(last, &t, seg.bounds()));
            if !joined {
                lines.push((t, seg.bounds(), false));
            }
        }
        // 끌어 선택은 화면 순서가 아니라 이 순서를 따르므로 위→아래, 왼→오른으로 세운다 (파일에 적힌 순서는 뒤섞여 있기도 하다).
        // ponytail: 1pt 단위 줄 맞춤 정렬이라 2단 편집 문서는 두 단이 줄마다 섞인다. 그런 문서가 나오면 단 나누기를 넣는다.
        lines.sort_by(|(_, a, _), (_, b, _)| {
            let mid = |r: &PdfRect| ((r.top().value + r.bottom().value) / 2.0).round();
            mid(b).total_cmp(&mid(a)).then(a.left().value.total_cmp(&b.left().value))
        });
        lines.into_iter().map(|(t, b, vertical)| Ok(TextRun { text: t.trim().to_string(), rect: ratio_rect(&page, b)?, vertical })).collect()
    }

    /// 문서에 들어 있는 목차(책갈피)
    pub fn outline(&self, src: u64) -> Result<Vec<Bookmark>, Error> {
        let mut budget = 10_000;
        Ok(read_bookmarks(self.doc(src)?.bookmarks().root(), 0, &mut budget))
    }

    /// 저장에 쓸 원본들을 꺼낸다. 나머지 일(조립 · 쓰기)은 이 스레드 밖에서 한다.
    pub fn gather(&self, pages: &[PageSpec]) -> Result<Vec<Source>, Error> {
        let mut ids: Vec<u64> = pages.iter().flat_map(|p| [p.origin().0, p.key.src]).collect();
        ids.sort_unstable();
        ids.dedup();
        ids.into_iter()
            .map(|id| {
                let s = self.sources.get(&id).ok_or(Error::Internal)?;
                Ok(Source { id, bytes: s.doc.save_to_bytes()?, password: s.password.clone(), pages: s.doc.pages().len() as usize })
            })
            .collect()
    }

    /// 쪽에 원래 있던 링크 · 주석 · 양식 칸
    pub fn page_info(&self, k: PageKey) -> Result<PageInfo, Error> {
        let page = self.page(k)?;
        let mut info = PageInfo::default();
        for annot in 0..page.annotations().len() {
            let Ok(a) = page.annotations().get(annot) else { continue };
            let Ok(rect) = a.bounds().map_err(Error::from).and_then(|b| ratio_rect(&page, b)) else { continue };
            if a.is_hidden() {
                continue;
            }
            match a.annotation_type() {
                PdfPageAnnotationType::Link => {
                    let link = a.as_link_annotation().and_then(|l| l.link().ok());
                    let to = link.as_ref().and_then(|l| match l.destination() {
                        Some(d) => d.page_index().ok(),
                        None => l.action().and_then(|a| a.as_local_destination_action().and_then(|d| d.destination().ok()?.page_index().ok())),
                    });
                    let uri = link.as_ref().and_then(|l| l.action()).and_then(|a| a.as_uri_action().and_then(|u| u.uri().ok()));
                    info.links.push(LinkInfo {
                        annot,
                        rect,
                        page: to.and_then(|i| u32::try_from(i).ok()),
                        url: uri.and_then(|u| crate::link::safe(&u)).map(String::from),
                    });
                }
                PdfPageAnnotationType::Widget => {
                    if let Some(f) = a.as_form_field().and_then(|f| field_info(annot, rect, f)) {
                        info.fields.push(f);
                    }
                }
                PdfPageAnnotationType::Popup => {}
                _ => info.notes.push(NoteInfo { annot, rect, text: a.contents().unwrap_or_default() }),
            }
        }
        Ok(info)
    }

    /// 화면에 보여 준 주소를 믿지 않고, 열기 직전에 원본에서 다시 읽는다
    pub fn link_url(&self, k: PageKey, annot: usize) -> Result<String, Error> {
        self.page_info(k)?.links.into_iter().find(|l| l.annot == annot).and_then(|l| l.url).ok_or(Error::Blocked)
    }

    pub fn page_images(&self, k: PageKey) -> Result<Vec<ImageInfo>, Error> {
        let page = self.page(k)?;
        let mut out = Vec::new();
        for (object, o) in page.objects().iter().enumerate() {
            if o.as_image_object().is_some() {
                out.push(ImageInfo { object, rect: ratio_rect(&page, o.bounds()?.to_rect())? });
            }
        }
        Ok(out)
    }

    /// 쪽 하나를 고쳐 한 쪽짜리 새 원본으로 만든다
    pub fn edit(&mut self, k: PageKey, edit: &Edit) -> Result<Opened, Error> {
        let mut out = self.pdfium.create_new_pdf()?;
        out.pages_mut().copy_page_range_from_document(self.doc(k.src)?, k.index..=k.index, 0)?;
        let additions = {
            let mut page = out.pages().get(0)?;
            page.set_content_regeneration_strategy(PdfPageContentRegenerationStrategy::Manual);
            edit::apply(&mut page, edit)?
        };
        let drop = if let Edit::DropAnnot { annot } = edit { Some(*annot) } else { None };
        let bytes = edit::finish(out.save_to_bytes()?, drop, additions)?;
        self.open_bytes(bytes, None)
    }

    /// 쪽을 그림 파일로 (PNG 또는 JPG)
    pub fn export_image(&self, k: PageKey, opts: ImageOptions, path: &Path) -> Result<(), Error> {
        let page = self.page(k)?;
        let scale = fit_scale(&page, opts.dpi.clamp(10.0, 1200.0) / 72.0, MAX_EXPORT_PIXELS);
        let dpi = scale * 72.0;
        let bmp = page.render_with_config(&render_config(scale, k.rot))?;
        let (w, h) = (bmp.width() as u32, bmp.height() as u32);
        let rgb: Vec<u8> = bmp.as_raw_bytes().chunks_exact(4).flat_map(|p| [p[2], p[1], p[0]]).collect();
        let mut out = Vec::new();
        if let Some(quality) = opts.quality {
            let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, quality.clamp(1, 100));
            enc.set_pixel_density(image::codecs::jpeg::PixelDensity::dpi(dpi.round() as u16));
            enc.encode(&rgb, w, h, image::ExtendedColorType::Rgb8)?;
        } else {
            let mut enc = png::Encoder::new(BufWriter::new(&mut out), w, h);
            enc.set_color(png::ColorType::Rgb);
            enc.set_depth(png::BitDepth::Eight);
            let ppm = (dpi / 0.0254).round() as u32;
            enc.set_pixel_dims(Some(png::PixelDimensions { xppu: ppm, yppu: ppm, unit: png::Unit::Meter }));
            let mut writer = enc.write_header().map_err(|e| Error::Io(e.to_string()))?;
            writer.write_image_data(&rgb).map_err(|e| Error::Io(e.to_string()))?;
            writer.finish().map_err(|e| Error::Io(e.to_string()))?;
        }
        write_atomic(path, &out)
    }
}

/// 채울 수 있는 칸만. 읽기 전용 · 암호 칸 · 누름 단추 · 전자서명 칸은 건드리지 않는다.
fn field_info(annot: usize, rect: [f32; 4], f: &PdfFormField) -> Option<FieldInfo> {
    let on = |checked: Result<bool, PdfiumError>| if checked.unwrap_or(false) { "on".to_string() } else { String::new() };
    let mut options = Vec::new();
    let (read_only, kind, value) = match f {
        PdfFormField::Text(t) if t.is_password() => return None,
        PdfFormField::Text(t) => (t.is_read_only(), if t.is_multiline() { "multiline" } else { "text" }, t.value().unwrap_or_default()),
        PdfFormField::Checkbox(c) => (c.is_read_only(), "check", on(c.is_checked())),
        PdfFormField::RadioButton(r) => (r.is_read_only(), "radio", on(r.is_checked())),
        PdfFormField::ComboBox(c) => {
            options = c.options().iter().filter_map(|o| o.label().cloned()).collect();
            (c.is_read_only(), "choice", c.value().unwrap_or_default())
        }
        PdfFormField::ListBox(l) => {
            options = l.options().iter().filter_map(|o| o.label().cloned()).collect();
            (l.is_read_only(), "choice", l.value().unwrap_or_default())
        }
        _ => return None,
    };
    (!read_only).then(|| FieldInfo { annot, rect, kind, name: f.name().unwrap_or_default(), value, options })
}

/// 조각 b 가 last 와 같은 줄에서 바로 이어지면 last 에 붙이고 true.
/// 한글(HWP) 등에서 내보낸 PDF 는 글자마다 조각이 따로 오므로 이걸 안 하면 한 글자씩 줄이 바뀐다.
/// 가로줄은 오른쪽으로, 세로쓰기(바인더 책등 등)는 아래로 이어진다.
/// 글자 크기보다 한참 떨어지면 (표의 다른 칸 · 다른 단 · 다음 줄) 따로 둔다.
fn join_same_line(last: &mut (String, PdfRect, bool), t: &str, b: PdfRect) -> bool {
    let a = last.1;
    let (aw, bw) = (a.right().value - a.left().value, b.right().value - b.left().value);
    let bh = b.top().value - b.bottom().value;
    let em = bw.max(bh); // 세로쓰기 글자 한 칸
    let h = (a.top().value - a.bottom().value).max(bh);
    let mid_y = (b.top().value + b.bottom().value) / 2.0;
    let mid_x = (b.left().value + b.right().value) / 2.0;
    let across = b.left().value - a.right().value;
    let down = a.bottom().value - b.top().value;
    // 띄어쓰기 글자 없이 간격으로만 띄운 PDF 도 있다. 세로 줄에 가로 글자가 붙거나 그 반대가 되지 않게 방향을 지킨다.
    let space = if !last.2 && (a.bottom().value..=a.top().value).contains(&mid_y) && (-0.5 * h..=1.5 * h).contains(&across) {
        across > 0.25 * h
    } else if (a.left().value..=a.right().value).contains(&mid_x) && aw <= 1.5 * em && (-0.3 * em..=1.5 * em).contains(&down) {
        // ponytail: 한 글자뿐인 줄 바로 아래 한 글자뿐인 줄도 세로로 붙는다. 드물어서 둔다.
        last.2 = true;
        down > 0.6 * em
    } else {
        return false;
    };
    if space && !last.0.ends_with(char::is_whitespace) && !t.starts_with(char::is_whitespace) {
        last.0.push(' ');
    }
    last.0.push_str(t);
    last.1 = PdfRect::new_from_values(
        a.bottom().value.min(b.bottom().value),
        a.left().value.min(b.left().value),
        a.top().value.max(b.top().value),
        a.right().value.max(b.right().value),
    );
    true
}

/// 좌표 변환이 정수 픽셀로 나오므로 잘게 나눠 잰다
const FINE: f32 = 8.0;

/// PDF 좌표(pt, 왼쪽 아래가 0) 사각형 → 원본 방향 페이지에 대한 비율(왼쪽 위가 0)
pub fn ratio_rect(page: &PdfPage, b: PdfRect) -> Result<[f32; 4], Error> {
    let cfg = PdfRenderConfig::new().scale_page_by_factor(FINE);
    let (w, h) = (page.width().value * FINE, page.height().value * FINE);
    let (x0, y0) = page.points_to_pixels(b.left(), b.top(), &cfg)?;
    let (x1, y1) = page.points_to_pixels(b.right(), b.bottom(), &cfg)?;
    Ok(normalize([x0 as f32 / w, y0 as f32 / h, x1 as f32 / w, y1 as f32 / h]))
}

/// 비율 → PDF 좌표
pub fn ratio_point(page: &PdfPage, x: f32, y: f32) -> Result<(f32, f32), Error> {
    let cfg = PdfRenderConfig::new().scale_page_by_factor(FINE);
    let (w, h) = (page.width().value * FINE, page.height().value * FINE);
    let (px, py) = page.pixels_to_points((x * w).round() as i32, (y * h).round() as i32, &cfg)?;
    Ok((px.value, py.value))
}

fn normalize([x0, y0, x1, y1]: [f32; 4]) -> [f32; 4] {
    [x0.min(x1), y0.min(y1), x0.max(x1), y0.max(y1)]
}

/// 페이지 비율 좌표의 사각형을 페이지와 함께 시계 방향으로 돌린다.
fn rotate_rect(r: [f32; 4], rot: u16) -> [f32; 4] {
    let [x0, y0, x1, y1] = r;
    normalize(match rot % 360 {
        90 => [1.0 - y0, x0, 1.0 - y1, x1],
        180 => [1.0 - x0, 1.0 - y0, 1.0 - x1, 1.0 - y1],
        270 => [y0, 1.0 - x0, y1, 1.0 - x1],
        _ => r,
    })
}

fn tmp_path(path: &Path) -> PathBuf {
    let mut s = path.as_os_str().to_owned();
    s.push(".tmp");
    PathBuf::from(s)
}

/// 임시 파일에 다 쓴 뒤 바꿔치기하므로 실패해도 기존 파일은 그대로다.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), Error> {
    let tmp = tmp_path(path);
    if let Err(e) = fs::write(&tmp, bytes) {
        let _ = fs::remove_file(&tmp);
        return Err(e.into());
    }
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })?;
    Ok(())
}

/// 형제들을 차례로 읽는다. 고리처럼 망가진 목차에 갇히지 않게 깊이와 전체 개수를 막는다.
fn read_bookmarks(first: Option<PdfBookmark>, depth: usize, budget: &mut usize) -> Vec<Bookmark> {
    let mut out = Vec::new();
    let mut cur = first;
    while let Some(b) = cur {
        if depth > 32 || *budget == 0 {
            break;
        }
        *budget -= 1;
        // 대상은 책갈피에 바로 있거나, '이 문서 안으로 이동' 동작에 들어 있다
        let index = match b.destination() {
            Some(d) => d.page_index().ok(),
            None => b.action().and_then(|a| a.as_local_destination_action().and_then(|l| l.destination().ok()?.page_index().ok())),
        };
        out.push(Bookmark {
            title: b.title().unwrap_or_default(),
            index: index.and_then(|i| u32::try_from(i).ok()),
            children: read_bookmarks(b.first_child(), depth + 1, budget),
        });
        cur = b.next_sibling();
    }
    out
}

/// A4 (그림이 가로로 길면 가로 A4) 한가운데에 비율을 지켜 꽉 차게 넣는다.
// ponytail: 휴대폰 사진의 EXIF 회전 정보는 보지 않는다. 옆으로 누운 사진이 많으면 EXIF 방향을 읽어 돌릴 것.
fn image_to_pdf<'a>(pdfium: &'a Pdfium, path: &Path) -> Result<PdfDocument<'a>, Error> {
    let reader = image::ImageReader::open(path)?.with_guessed_format()?;
    let is_jpeg = reader.format() == Some(ImageFormat::Jpeg);
    let (iw, ih) = reader.into_dimensions()?;
    let (pw, ph) = if iw > ih { (842.0, 595.0) } else { (595.0, 842.0) };
    let s = (pw / iw as f32).min(ph / ih as f32);
    let (w, h) = (iw as f32 * s, ih as f32 * s);

    let mut doc = pdfium.create_new_pdf()?;
    // JPEG 는 다시 압축하지 않고 그대로 넣는다. 나머지는 픽셀로 풀어서 넣는다.
    let mut object = if is_jpeg {
        PdfPageImageObject::new_from_jpeg_file(&doc, path)?
    } else {
        PdfPageImageObject::new(&doc, &image::open(path)?)?
    };
    object.scale(w, h)?;
    object.translate(PdfPoints::new((pw - w) / 2.0), PdfPoints::new((ph - h) / 2.0))?;
    let mut page = doc
        .pages_mut()
        .create_page_at_end(PdfPagePaperSize::Custom(PdfPoints::new(pw), PdfPoints::new(ph)))?;
    page.objects_mut().add_image_object(object)?;
    drop(page);
    Ok(doc)
}

/// 위에서 아래로 쌓인 BGRA 픽셀을 BMP 파일 바이트로. 웹뷰가 바로 그릴 수 있고 압축하지 않아 가장 빠르다.
pub fn bmp(w: u32, h: u32, bgra: &[u8]) -> Vec<u8> {
    let size = 54 + bgra.len() as u32;
    let mut v = Vec::with_capacity(size as usize);
    v.extend_from_slice(b"BM");
    v.extend_from_slice(&size.to_le_bytes());
    v.extend_from_slice(&[0; 4]);
    v.extend_from_slice(&54u32.to_le_bytes());
    v.extend_from_slice(&40u32.to_le_bytes());
    v.extend_from_slice(&(w as i32).to_le_bytes());
    v.extend_from_slice(&(-(h as i32)).to_le_bytes()); // 음수 = 위에서 아래로
    v.extend_from_slice(&1u16.to_le_bytes());
    v.extend_from_slice(&32u16.to_le_bytes());
    v.extend_from_slice(&0u32.to_le_bytes());
    v.extend_from_slice(&(bgra.len() as u32).to_le_bytes());
    v.extend_from_slice(&[0; 16]);
    v.extend_from_slice(bgra);
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::assemble::{Lock, SaveOptions, Shrink, assemble};
    use crate::marks::{FieldValue, Item, NewField};
    use lopdf::{Document, Object, ObjectId, Stream, dictionary};

    /// PDFium 은 프로세스에 한 번만 켤 수 있으므로 (앱도 그렇다) 테스트끼리 나눠 쓴다
    fn engine() -> Engine {
        static ONE: std::sync::OnceLock<Engine> = std::sync::OnceLock::new();
        let dll = || Path::new(env!("CARGO_MANIFEST_DIR")).join("resources").join("pdfium.dll");
        ONE.get_or_init(|| Engine::start(dll()).expect("pdfium.dll")).clone()
    }

    /// 600×800pt 쪽마다 왼쪽 위 근처에 글자를 쓴 PDF. lopdf 로 만든다.
    fn text_pdf(dir: &Path, name: &str, words: &[&str], rotate: i64) -> PathBuf {
        let mut doc = lopdf::Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let font = doc.add_object(dictionary! {"Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica"});
        let kids: Vec<Object> = words
            .iter()
            .map(|w| {
                let content = doc.add_object(Stream::new(
                    dictionary! {},
                    format!("BT /F1 40 Tf 100 700 Td ({w}) Tj ET").into_bytes(),
                ));
                doc.add_object(dictionary! {
                    "Type" => "Page", "Parent" => pages_id, "Contents" => content, "Rotate" => rotate,
                    "MediaBox" => vec![0.into(), 0.into(), 600.into(), 800.into()],
                    "Resources" => dictionary! {"Font" => dictionary! {"F1" => font}},
                })
                .into()
            })
            .collect();
        let count = kids.len() as i64;
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! {"Type" => "Pages", "Kids" => kids, "Count" => count}));
        let catalog = doc.add_object(dictionary! {"Type" => "Catalog", "Pages" => pages_id});
        doc.trailer.set("Root", catalog);
        let path = dir.join(name);
        doc.save(&path).unwrap();
        path
    }

    /// 저장 명령과 같은 순서: 원본 꺼내기 → 조립 → 쓰기
    fn save(e: &Engine, pages: &[PageSpec], opts: SaveOptions, path: &Path) -> Result<(), Error> {
        let wanted = pages.to_vec();
        let sources = e.run_blocking(move |d| d.gather(&wanted))?;
        write_atomic(path, &assemble(sources, pages, &opts)?)
    }

    fn specs(keys: &[PageKey]) -> Vec<PageSpec> {
        keys.iter().map(|k| (*k).into()).collect()
    }

    fn open(e: &Engine, path: &Path) -> Opened {
        let p = path.to_path_buf();
        e.run_blocking(move |d| d.open(&p, None)).unwrap()
    }

    fn key(src: u64, index: i32) -> PageKey {
        PageKey { src, index, rot: 0 }
    }

    fn tmpdir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("pdf-editor-test-{name}-{}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn open_render_find_save() {
        let e = engine();
        let dir = tmpdir("core");
        let a = text_pdf(&dir, "a.pdf", &["Hello World", "nothing", "three"], 0);
        let b = text_pdf(&dir, "b.pdf", &["landscape"], 90);

        let (oa, ob) = e
            .run_blocking({
                let (a, b) = (a.clone(), b.clone());
                move |d| Ok((d.open(&a, None)?, d.open(&b, None)?))
            })
            .unwrap();
        assert_eq!(oa.sizes.len(), 3);
        assert_eq!(ob.sizes[0], [800.0, 600.0], "원본 /Rotate 가 크기에 반영된다");

        // 렌더: 90도 돌리면 가로세로가 바뀐다
        let k = PageKey { src: oa.src, index: 0, rot: 0 };
        let (w, h, px) = e.run_blocking(move |d| d.render(k, 0.5, false)).unwrap();
        assert_eq!((w, h), (300, 400));
        assert_eq!(px.len(), (w * h * 4) as usize);
        let (w, h, _) = e.run_blocking(move |d| d.render(PageKey { rot: 90, ..k }, 0.5, false)).unwrap();
        assert_eq!((w, h), (400, 300));

        // 찾기: 대소문자 무시, 위치는 화면 기준 왼쪽 위. 오른쪽으로 돌리면 오른쪽 위.
        let pages = vec![k, PageKey { index: 1, ..k }];
        let hits = e.run_blocking({ let p = pages.clone(); move |d| d.find(&p, "world") }).unwrap();
        assert_eq!(hits.len(), 1);
        let [x0, y0, x1, y1] = hits[0].rect;
        assert!(hits[0].row == 0 && 0.1 < x0 && x0 < x1 && x1 < 0.7 && 0.05 < y0 && y0 < y1 && y1 < 0.2, "{:?}", hits[0].rect);
        let hits = e.run_blocking(move |d| d.find(&[PageKey { rot: 90, ..k }], "world")).unwrap();
        let [x0, _, _, y1] = hits[0].rect;
        assert!(x0 > 0.8 && y1 < 0.7, "{:?}", hits[0].rect);

        // 글자 조각: 찾기와 같은 자리, 편집기 회전과 무관
        let runs = e.run_blocking(move |d| d.page_text(PageKey { rot: 90, ..k })).unwrap();
        let hello = runs.iter().find(|r| r.text.contains("Hello")).expect("Hello 조각");
        let [x0, y0, x1, y1] = hello.rect;
        assert!(0.05 < x0 && x0 < x1 && x1 < 0.8 && 0.05 < y0 && y0 < y1 && y1 < 0.2, "{hello:?}");
        let runs = e.run_blocking(move |d| d.page_text(PageKey { src: ob.src, index: 0, rot: 0 })).unwrap();
        assert!(runs.iter().any(|r| r.text.contains("landscape")), "원본에 /Rotate 가 있어도 읽힌다");

        // 글자마다 따로 찍힌 PDF (한글에서 내보낸 PDF 처럼): 같은 줄은 한 줄로, 간격은 띄어쓰기로, 다음 줄은 따로.
        // Helvetica 40pt 'A' 폭 ≈ 27pt. B 는 바로 붙이고, C 는 크게 띄우고, D 는 아랫줄, E 는 멀리 떨어진 칸, Z 는 마지막에 찍었지만 맨 위 (위→아래로 세워야 한다).
        let c = text_pdf(&dir, "chars.pdf", &["A) Tj 27 0 Td (B) Tj 60 0 Td (C) Tj -87 -60 Td (D) Tj 300 0 Td (E) Tj -300 120 Td (Z"], 0);
        let oc = e.run_blocking({ let c = c.clone(); move |d| d.open(&c, None) }).unwrap();
        let runs = e.run_blocking(move |d| d.page_text(PageKey { src: oc.src, index: 0, rot: 0 })).unwrap();
        let texts: Vec<&str> = runs.iter().map(|r| r.text.as_str()).collect();
        assert_eq!(texts, ["Z", "AB C", "D", "E"], "{runs:?}");
        // 세로쓰기: V W 는 붙여서, X 는 조금 띄워서 아래로 → 세로 줄 "VW X". 오른쪽 옆 Q 는 세로 줄에 붙지 않는다.
        let v = text_pdf(&dir, "vertical.pdf", &["V) Tj 0 -36 Td (W) Tj 0 -50 Td (X) Tj 40 50 Td (Q"], 0);
        let ov = e.run_blocking({ let v = v.clone(); move |d| d.open(&v, None) }).unwrap();
        let runs = e.run_blocking(move |d| d.page_text(PageKey { src: ov.src, index: 0, rot: 0 })).unwrap();
        assert!(runs.len() == 2 && runs.iter().any(|r| r.text == "VW X" && r.vertical) && runs.iter().any(|r| r.text == "Q" && !r.vertical), "{runs:?}");
        let runs = e.run_blocking(move |d| d.page_text(PageKey { src: oc.src, index: 0, rot: 0 })).unwrap();
        assert!(runs.iter().all(|r| !r.vertical), "가로 글자는 가로 줄 {runs:?}");

        // 저장: 순서 바꾸고, 하나 빼고, 다른 파일 끼우고, 회전
        let out = dir.join("out.pdf");
        let order = vec![
            PageKey { src: oa.src, index: 2, rot: 0 },
            PageKey { src: ob.src, index: 0, rot: 90 },
            PageKey { src: oa.src, index: 0, rot: 270 },
        ];
        save(&e, &specs(&order), SaveOptions::default(), &out).unwrap();
        let saved = lopdf::Document::load(&out).unwrap();
        let rotates: Vec<i64> = saved
            .get_pages()
            .values()
            .map(|id| saved.get_dictionary(*id).unwrap().get(b"Rotate").and_then(|r| r.as_i64()).unwrap_or(0))
            .collect();
        assert_eq!(rotates, vec![0, 180, 270]);
        let so = e.run_blocking({ let p = out.clone(); move |d| d.open(&p, None) }).unwrap();
        let first = PageKey { src: so.src, index: 0, rot: 0 };
        assert_eq!(e.run_blocking(move |d| d.find(&[first], "three")).unwrap().len(), 1);

        // 자기 자신에 덮어쓰기 (원본은 메모리에 있으므로 안전)
        save(&e, &specs(&[key(oa.src, 1)]), SaveOptions::default(), &a).unwrap();
        assert_eq!(lopdf::Document::load(&a).unwrap().get_pages().len(), 1);

        // 실패하면 기존 파일이 그대로: 없는 폴더에 저장
        let bad = dir.join("no-such-dir").join("x.pdf");
        assert!(save(&e, &specs(&order), SaveOptions::default(), &bad).is_err());
        assert!(!dir.join("out.pdf.tmp").exists());
        fs::remove_dir_all(dir).ok();
    }


    #[test]
    fn outline_read_and_save() {
        let e = engine();
        let dir = tmpdir("outline");
        let a = text_pdf(&dir, "a.pdf", &["one", "two", "three"], 0);
        let o = e.run_blocking({ let a = a.clone(); move |d| d.open(&a, None) }).unwrap();
        assert!(e.run_blocking(move |d| d.outline(o.src)).unwrap().is_empty(), "목차 없는 파일");

        // 한글 제목, 하위 항목, 대상 없는 묶음 항목
        let mark = |title: &str, index: Option<u32>, children: Vec<Bookmark>| Bookmark { title: title.into(), index, children };
        let outline = vec![
            mark("1장 시작", Some(2), vec![mark("1.1 하위", Some(0), vec![]), mark("1.2 둘째", Some(1), vec![])]),
            mark("부록 묶음", None, vec![mark("부록 A", Some(1), vec![])]),
        ];
        let out = dir.join("out.pdf");
        let pages: Vec<PageKey> = (0..3).map(|index| PageKey { src: o.src, index, rot: 0 }).collect();
        save(&e, &specs(&pages), SaveOptions { outline: outline.clone(), ..Default::default() }, &out).unwrap();
        let so = e.run_blocking({ let out = out.clone(); move |d| d.open(&out, None) }).unwrap();
        assert_eq!(e.run_blocking(move |d| d.outline(so.src)).unwrap(), outline);

        // 한글 등에서 내보낸 PDF 처럼 대상이 /Dest 가 아니라 '이동' 동작(/A GoTo)에 들어 있어도 읽힌다
        let mut doc = lopdf::Document::load(&out).unwrap();
        for obj in doc.objects.values_mut() {
            if let Ok(d) = obj.as_dict_mut() {
                if let Some(dest) = d.remove(b"Dest") {
                    d.set("A", lopdf::dictionary! { "S" => "GoTo", "D" => dest });
                }
            }
        }
        let action = dir.join("action.pdf");
        doc.save(&action).unwrap();
        let ao = e.run_blocking({ let p = action.clone(); move |d| d.open(&p, None) }).unwrap();
        assert_eq!(e.run_blocking(move |d| d.outline(ao.src)).unwrap(), outline);
        fs::remove_dir_all(dir).ok();
    }
    #[test]
    fn password_save_and_open() {
        let e = engine();
        let dir = tmpdir("pw");
        let a = text_pdf(&dir, "a.pdf", &["secret"], 0);
        let locked = dir.join("locked.pdf");
        let o = e.run_blocking({ let a = a.clone(); move |d| d.open(&a, None) }).unwrap();
        let k = PageKey { src: o.src, index: 0, rot: 0 };
        // 암호를 걸어도 목차 글자가 함께 암호화돼 제대로 읽힌다
        let mark = vec![Bookmark { title: "비밀 목차".into(), index: Some(0), children: vec![] }];
        save(&e, &specs(&[k]), SaveOptions { outline: mark.clone(), lock: Lock::Set("1234".into()), ..Default::default() }, &locked).unwrap();

        let l = locked.clone();
        assert!(matches!(e.run_blocking(move |d| d.open(&l, None)), Err(Error::NeedPassword)));
        let l = locked.clone();
        assert!(matches!(e.run_blocking(move |d| d.open(&l, Some("nope"))), Err(Error::WrongPassword)));
        let l = locked.clone();
        let o = e.run_blocking(move |d| d.open(&l, Some("1234"))).unwrap();
        let k = PageKey { src: o.src, index: 0, rot: 0 };
        assert_eq!(e.run_blocking(move |d| d.find(&[k], "secret")).unwrap().len(), 1);
        assert_eq!(e.run_blocking(move |d| d.outline(o.src)).unwrap(), mark);
        assert!(o.locked);

        // 암호 걸린 문서를 그냥 저장하면 같은 암호가 그대로 걸린다
        let again = dir.join("again.pdf");
        save(&e, &specs(&[k]), SaveOptions::default(), &again).unwrap();
        let g = again.clone();
        assert!(matches!(e.run_blocking(move |d| d.open(&g, None)), Err(Error::NeedPassword)));
        let g = again.clone();
        e.run_blocking(move |d| d.open(&g, Some("1234"))).unwrap();
        // 암호 없애기는 따로 골랐을 때만
        save(&e, &specs(&[k]), SaveOptions { lock: Lock::None, ..Default::default() }, &again).unwrap();
        open(&e, &again);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn restrictions_survive() {
        let e = engine();
        let dir = tmpdir("perm");
        // 여는 암호는 없고 인쇄만 허용한 문서
        let mut doc = Document::load(text_pdf(&dir, "a.pdf", &["x"], 0)).unwrap();
        let filter: std::sync::Arc<dyn lopdf::encryption::crypt_filters::CryptFilter> = std::sync::Arc::new(lopdf::encryption::crypt_filters::Aes256CryptFilter);
        let state = lopdf::EncryptionState::try_from(lopdf::EncryptionVersion::V5 {
            encrypt_metadata: true,
            crypt_filters: std::collections::BTreeMap::from([(b"StdCF".to_vec(), filter)]),
            file_encryption_key: &[7; 32],
            stream_filter: b"StdCF".to_vec(),
            string_filter: b"StdCF".to_vec(),
            owner_password: "owner",
            user_password: "",
            permissions: lopdf::Permissions::PRINTABLE,
        })
        .unwrap();
        doc.encrypt(&state).unwrap();
        let a = dir.join("limited.pdf");
        doc.save(&a).unwrap();

        let o = open(&e, &a);
        let out = dir.join("out.pdf");
        for lock in [Lock::Keep, Lock::Set("pw".into())] {
            let pw = if matches!(lock, Lock::Keep) { "" } else { "pw" };
            save(&e, &specs(&[key(o.src, 0)]), SaveOptions { lock, ..Default::default() }, &out).unwrap();
            let d = Document::load_mem_with_options(&fs::read(&out).unwrap(), lopdf::LoadOptions::with_password(pw)).unwrap();
            let p = d.encryption_state.unwrap().permissions();
            assert!(p.contains(lopdf::Permissions::PRINTABLE) && !p.contains(lopdf::Permissions::MODIFIABLE), "{p:?}");
        }
        assert!(matches!(save(&e, &specs(&[key(o.src, 0)]), SaveOptions { lock: Lock::None, ..Default::default() }, &out), Err(Error::Restricted)));
        fs::remove_dir_all(dir).ok();
    }

    /// 두 쪽: 1쪽에 글자 칸 · 체크 상자 · 링크 넷(웹, 2쪽으로, 자바스크립트, 프로그램 실행), 2쪽에 칸 하나. 제목과 첨부도 있다.
    fn rich_pdf(dir: &Path, name: &str, rotate: i64) -> PathBuf {
        let lit = |t: &str| Object::string_literal(t);
        let mut d = Document::with_version("1.7");
        let (pages, p1, p2) = (d.new_object_id(), d.new_object_id(), d.new_object_id());
        let font = d.add_object(dictionary! {"Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica"});
        let page = |d: &mut Document, id: ObjectId, text: &str, annots: Vec<Object>| {
            let c = d.add_object(Stream::new(dictionary! {}, format!("BT /F1 24 Tf 50 700 Td ({text}) Tj ET").into_bytes()));
            d.objects.insert(id, dictionary! {"Type" => "Page", "Parent" => pages, "Contents" => c, "Annots" => annots}.into());
        };
        let rect = |y: i64| -> Vec<Object> { vec![50.into(), y.into(), 250.into(), (y + 20).into()] };
        let text = d.add_object(dictionary! {"Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "T" => lit("name"), "V" => lit("kim"), "DA" => lit("/F1 12 Tf 0 g"), "F" => 4, "Rect" => rect(600)});
        let check = d.add_object(dictionary! {"Type" => "Annot", "Subtype" => "Widget", "FT" => "Btn", "T" => lit("agree"), "V" => "Off", "AS" => "Off", "F" => 4, "Rect" => rect(560)});
        let secret = d.add_object(dictionary! {"Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "T" => lit("page2"), "V" => lit("SECRETVALUE"), "DA" => lit("/F1 12 Tf 0 g"), "F" => 4, "Rect" => rect(600)});
        let link = |d: &mut Document, y: i64, k: &str, v: Object| d.add_object(dictionary! {"Type" => "Annot", "Subtype" => "Link", "Rect" => rect(y), k => v});
        let web = link(&mut d, 500, "A", dictionary! {"S" => "URI", "URI" => lit("https://example.com/")}.into());
        let goto = link(&mut d, 460, "Dest", vec![p2.into(), "Fit".into()].into());
        let js = link(&mut d, 420, "A", dictionary! {"S" => "JavaScript", "JS" => lit("app.alert(1)")}.into());
        let run = link(&mut d, 380, "A", dictionary! {"S" => "Launch", "F" => lit("calc.exe")}.into());
        page(&mut d, p1, "First", vec![text.into(), check.into(), web.into(), goto.into(), js.into(), run.into()]);
        page(&mut d, p2, "SECRETPAGE", vec![secret.into()]);
        // 크기 · 글꼴 · 회전은 상위에서 물려받는 문서로
        d.objects.insert(pages, dictionary! {
            "Type" => "Pages", "Kids" => vec![p1.into(), p2.into()], "Count" => 2, "Rotate" => rotate,
            "MediaBox" => vec![0.into(), 0.into(), 600.into(), 800.into()], "Resources" => dictionary! {"Font" => dictionary! {"F1" => font}},
        }.into());
        let attached = d.add_object(Stream::new(dictionary! {"Type" => "EmbeddedFile"}, b"ATTACHED".to_vec()));
        let spec = d.add_object(dictionary! {"Type" => "Filespec", "F" => lit("a.txt"), "EF" => dictionary! {"F" => attached}});
        let cat = d.add_object(dictionary! {
            "Type" => "Catalog", "Pages" => pages,
            "AcroForm" => dictionary! {"Fields" => vec![text.into(), check.into(), secret.into()], "DR" => dictionary! {"Font" => dictionary! {"F1" => font}}},
            "Names" => dictionary! {"EmbeddedFiles" => dictionary! {"Names" => vec![lit("a.txt"), spec.into()]}},
        });
        let info = d.add_object(dictionary! {"Title" => lit("Doc title")});
        d.trailer.set("Root", cat);
        d.trailer.set("Info", info);
        let path = dir.join(name);
        d.save(&path).unwrap();
        path
    }

    /// 파일 안의 모든 글자열과 (압축을 푼) 스트림에서 찾는다
    fn contains(path: &Path, needle: &str) -> bool {
        fn walk(o: &Object, n: &[u8]) -> bool {
            let has = |b: &[u8]| b.windows(n.len()).any(|w| w == n);
            match o {
                Object::String(b, _) => has(b),
                Object::Array(a) => a.iter().any(|o| walk(o, n)),
                Object::Dictionary(d) => d.iter().any(|(_, o)| walk(o, n)),
                Object::Stream(s) => s.dict.iter().any(|(_, o)| walk(o, n)) || has(&s.decompressed_content().unwrap_or_default()),
                _ => false,
            }
        }
        Document::load(path).unwrap().objects.values().any(|o| walk(o, needle.as_bytes()))
    }

    fn field_values(e: &Engine, src: u64, index: i32) -> Vec<(String, String)> {
        e.run_blocking(move |d| d.page_info(key(src, index))).unwrap().fields.into_iter().map(|f| (f.name, f.value)).collect()
    }

    #[test]
    fn structure_survives_and_deleted_pages_leave_nothing() {
        let e = engine();
        let dir = tmpdir("rich");
        let o = open(&e, &rich_pdf(&dir, "a.pdf", 0));
        let out = dir.join("out.pdf");

        let info = e.run_blocking(move |d| d.page_info(key(o.src, 0))).unwrap();
        let links: Vec<(Option<u32>, Option<&str>)> = info.links.iter().map(|l| (l.page, l.url.as_deref())).collect();
        assert_eq!(links, [(None, Some("https://example.com/")), (Some(1), None), (None, None), (None, None)], "스크립트 · 실행 링크는 막는다");
        let (web, js) = (info.links[0].annot, info.links[2].annot);
        assert_eq!(e.run_blocking(move |d| d.link_url(key(o.src, 0), web)).unwrap(), "https://example.com/");
        assert!(matches!(e.run_blocking(move |d| d.link_url(key(o.src, 0), js)), Err(Error::Blocked)));

        // 그대로 저장: 제목 · 양식 · 첨부 · 쪽 이동 링크가 남는다
        save(&e, &specs(&[key(o.src, 0), key(o.src, 1)]), SaveOptions::default(), &out).unwrap();
        for s in ["Doc title", "ATTACHED", "SECRETVALUE"] {
            assert!(contains(&out, s), "{s}");
        }
        let r = open(&e, &out);
        assert_eq!(field_values(&e, r.src, 0), [("name".into(), "kim".into()), ("agree".into(), String::new())]);
        assert_eq!(e.run_blocking(move |d| d.page_info(key(r.src, 0))).unwrap().links[1].page, Some(1));

        // 순서를 바꾸면 링크도 따라간다
        save(&e, &specs(&[key(o.src, 1), key(o.src, 0)]), SaveOptions::default(), &out).unwrap();
        let r = open(&e, &out);
        assert_eq!(e.run_blocking(move |d| d.page_info(key(r.src, 1))).unwrap().links[1].page, Some(0));

        // 2쪽을 빼고 추출: 2쪽의 글 · 칸에 적힌 값 · 첨부가 파일 어디에도 남지 않는다
        save(&e, &specs(&[key(o.src, 0)]), SaveOptions { part: true, ..Default::default() }, &out).unwrap();
        for s in ["SECRETPAGE", "SECRETVALUE", "ATTACHED"] {
            assert!(!contains(&out, s), "{s} 가 남아 있다");
        }

        // 합치기: 칸 이름이 겹치면 나눠서 서로 값이 따라 바뀌지 않게
        let o2 = open(&e, &rich_pdf(&dir, "b.pdf", 0));
        save(&e, &specs(&[key(o.src, 0), key(o2.src, 0)]), SaveOptions::default(), &out).unwrap();
        let r = open(&e, &out);
        assert_eq!(field_values(&e, r.src, 1)[0], ("name_2".into(), "kim".into()));
        fs::remove_dir_all(dir).ok();
    }

    fn pixel(e: &Engine, k: PageKey, x: f32, y: f32) -> [u8; 3] {
        let (w, h, px) = e.run_blocking(move |d| d.render(k, 1.0, false)).unwrap();
        let i = ((y * h as f32) as usize * w as usize + (x * w as f32) as usize) * 4;
        [px[i + 2], px[i + 1], px[i]]
    }

    fn dark(e: &Engine, k: PageKey, [x0, y0, x1, y1]: [f32; 4]) -> usize {
        let (w, h, px) = e.run_blocking(move |d| d.render(k, 1.0, false)).unwrap();
        let (w, h) = (w as f32, h as f32);
        let mut n = 0;
        for y in (y0 * h) as usize..(y1 * h) as usize {
            for x in (x0 * w) as usize..(x1 * w) as usize {
                n += usize::from(px[(y * w as usize + x) * 4] < 120);
            }
        }
        n
    }

    #[test]
    fn marks_land_where_they_were_put() {
        let e = engine();
        let dir = tmpdir("marks");
        // 2×1 픽셀: 왼쪽 빨강, 오른쪽 투명
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_fn(2, 1, |x, _| image::Rgba([255, 0, 0, if x == 0 { 255 } else { 0 }])).write_to(&mut png, ImageFormat::Png).unwrap();
        let png = crate::marks::base64(png.get_ref());
        for (rotate, rot) in [(0, 0u16), (90, 0), (180, 0), (270, 0), (0, 90), (90, 180)] {
            let o = open(&e, &rich_pdf(&dir, &format!("r{rotate}-{rot}.pdf"), rotate));
            let at = [0.55, 0.6, 0.75, 0.66];
            let mut spec: PageSpec = PageKey { src: o.src, index: 0, rot }.into();
            spec.items = vec![
                Item::Highlight { rects: vec![[0.1, 0.8, 0.3, 0.85]], color: [1.0, 1.0, 0.0] },
                Item::Image { rect: at, png: png.clone(), turn: i64::from(rot) },
                Item::Text { rect: [0.5, 0.85, 0.9, 0.95], text: "가나다\n둘째 줄".into(), size: 14.0, color: [0.0, 0.0, 0.0], turn: i64::from(rot), font: None },
                Item::Note { rect: [0.9, 0.1, 0.93, 0.13], text: "메모 내용".into() },
            ];
            let out = dir.join("out.pdf");
            save(&e, &[spec], SaveOptions::default(), &out).unwrap();
            let r = open(&e, &out);
            let k = key(r.src, 0);
            let see = |x: f32, y: f32| {
                let [x, y, ..] = rotate_rect([x, y, x, y], rot);
                pixel(&e, k, x, y)
            };
            let what = format!("/Rotate {rotate}, 편집기 {rot}");
            assert_eq!(see(0.2, 0.82), [255, 255, 0], "형광펜 {what}");
            // 그림은 놓을 때 보던 방향에서 바로 서므로, 화면에서 본 왼쪽 절반이 빨강
            let seen = rotate_rect(at, rot);
            let mid = (seen[1] + seen[3]) / 2.0;
            assert_eq!(pixel(&e, k, seen[0] + (seen[2] - seen[0]) * 0.2, mid), [255, 0, 0], "그림 왼쪽 {what}");
            assert_eq!(pixel(&e, k, seen[0] + (seen[2] - seen[0]) * 0.8, mid), [255, 255, 255], "그림 오른쪽 {what}");
            assert!(dark(&e, k, rotate_rect([0.5, 0.85, 0.9, 0.95], rot)) > 40, "글상자 {what}");
            let notes = e.run_blocking(move |d| d.page_info(k)).unwrap().notes;
            assert!(notes.iter().any(|n| n.text == "메모 내용"), "{notes:?}");
        }
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn fields_fill_and_create() {
        let e = engine();
        let dir = tmpdir("fields");
        let o = open(&e, &rich_pdf(&dir, "a.pdf", 0));
        let mut spec: PageSpec = key(o.src, 0).into();
        spec.fields = vec![FieldValue { annot: 0, value: "홍길동 Hong".into() }, FieldValue { annot: 1, value: "on".into() }];
        let field = |y: f32, name: &str, kind, value: &str, options: &[&str]| Item::Field {
            rect: [0.5, y, 0.9, y + 0.04], name: name.into(), kind, value: value.into(), options: options.iter().map(|s| s.to_string()).collect(), turn: 0,
        };
        spec.items = vec![
            field(0.5, "name", NewField::Text, "새 칸", &[]),
            field(0.6, "동의", NewField::Check, "on", &[]),
            field(0.7, "부서", NewField::Choice, "개발", &["개발", "영업"]),
        ];
        let out = dir.join("out.pdf");
        save(&e, &[spec], SaveOptions::default(), &out).unwrap();
        // 글꼴은 쓴 글자만 들어가므로 파일이 작다
        assert!(fs::metadata(&out).unwrap().len() < 60_000, "{}", fs::metadata(&out).unwrap().len());
        let r = open(&e, &out);
        let pair = |a: &str, b: &str| (a.to_string(), b.to_string());
        assert_eq!(
            field_values(&e, r.src, 0),
            [pair("name", "홍길동 Hong"), pair("agree", "on"), pair("name_2", "새 칸"), pair("동의", "on"), pair("부서", "개발")]
        );
        assert!(dark(&e, key(r.src, 0), [50.0 / 600.0, 1.0 - 620.0 / 800.0, 250.0 / 600.0, 1.0 - 600.0 / 800.0]) > 40, "채운 글이 보인다");
        let info = e.run_blocking(move |d| d.page_info(key(r.src, 0))).unwrap();
        assert_eq!(info.fields[4].options, ["개발", "영업"]);

        // 다시 열어 고치고 끄기
        let mut spec: PageSpec = key(r.src, 0).into();
        spec.fields = vec![FieldValue { annot: info.fields[3].annot, value: String::new() }, FieldValue { annot: info.fields[4].annot, value: "영업".into() }];
        save(&e, &[spec], SaveOptions::default(), &out).unwrap();
        let r = open(&e, &out);
        assert_eq!(field_values(&e, r.src, 0)[3..], [pair("동의", ""), pair("부서", "영업")]);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn edit_text_image_and_annots() {
        let e = engine();
        let dir = tmpdir("edit");
        let o = open(&e, &rich_pdf(&dir, "a.pdf", 0));
        let k = key(o.src, 0);
        let line = e.run_blocking(move |d| d.page_text(k)).unwrap().into_iter().find(|r| r.text == "First").unwrap();

        // 화면이 보여 준 글과 다르면 고치지 않는다
        let wrong = Edit::Text { rect: line.rect, old: "Firs".into(), new: "x".into(), font: None, color: None };
        assert!(matches!(e.run_blocking(move |d| d.edit(k, &wrong)), Err(Error::NotEditable)));

        let edit = Edit::Text { rect: line.rect, old: "First".into(), new: "첫째 줄".into(), font: None, color: None };
        let n = e.run_blocking(move |d| d.edit(k, &edit)).unwrap();
        let nk = key(n.src, 0);
        let texts: Vec<String> = e.run_blocking(move |d| d.page_text(nk)).unwrap().into_iter().map(|r| r.text).collect();
        assert!(texts.contains(&"첫째 줄".to_string()) && !texts.iter().any(|t| t.contains("First")), "{texts:?}");

        // 글꼴 고르기: 고른 글꼴로 쓰고, 그 글꼴에 없는 한글만 기본 글꼴로. 다시 고칠 때는 그 글꼴을 이어 쓴다.
        let edit = Edit::Text { rect: line.rect, old: "First".into(), new: "Hi 한글".into(), font: Some("Arial".into()), color: Some([1.0, 0.0, 0.0]) };
        let f = e.run_blocking(move |d| d.edit(k, &edit)).unwrap().src;
        let used = |src: u64| -> Vec<String> {
            let bytes = e.run_blocking(move |d| d.gather(&[key(src, 0).into()])).unwrap().remove(0).bytes;
            let doc = Document::load_mem(&bytes).unwrap();
            let mut v: Vec<String> = doc.objects.values().filter_map(|o| Some(String::from_utf8_lossy(o.as_dict().ok()?.get(b"BaseFont").ok()?.as_name().ok()?).into_owned())).filter(|n| n.starts_with("KIVEAA")).collect();
            v.sort();
            v.dedup();
            v
        };
        assert_eq!(used(f), ["KIVEAA+Arial", "KIVEAA+Sans"]);
        let run = e.run_blocking(move |d| d.page_text(key(f, 0))).unwrap().into_iter().find(|r| r.text.contains("Hi")).unwrap();
        assert_eq!(run.text, "Hi 한글");
        let again = Edit::Text { rect: run.rect, old: run.text, new: "Bye".into(), font: None, color: None };
        let f = e.run_blocking(move |d| d.edit(key(f, 0), &again)).unwrap().src;
        assert!(used(f).contains(&"KIVEAA+Arial".to_string()), "{:?}", used(f));
        // 고른 색(빨강)으로 쓰였고, 색을 고르지 않고 다시 고쳐도 그 색이 이어진다
        let (_, _, px) = e.run_blocking(move |d| d.render(key(f, 0), 1.0, false)).unwrap();
        assert!(px.chunks_exact(4).any(|p| p[2] > 200 && p[1] < 40 && p[0] < 40), "빨간 글자");

        // 고친 쪽을 저장: 새 글은 있고 옛 글은 파일에 남지 않으며, 양식 · 링크는 원래 쪽의 것이 산다. 웹 링크(2번) 하나는 지운다.
        let drop = Edit::DropAnnot { annot: 2 };
        let n2 = e.run_blocking(move |d| d.edit(nk, &drop)).unwrap();
        let mut spec: PageSpec = key(n2.src, 0).into();
        spec.from = Some((o.src, 0));
        spec.drop = vec![2];
        spec.fields = vec![FieldValue { annot: 0, value: "lee".into() }];
        let out = dir.join("out.pdf");
        save(&e, &[spec, key(o.src, 1).into()], SaveOptions::default(), &out).unwrap();
        assert!(!contains(&out, "First") && !contains(&out, "https://example.com/"));
        let r = open(&e, &out);
        let rk = key(r.src, 0);
        assert_eq!(e.run_blocking(move |d| d.find(&[rk], "첫째")).unwrap().len(), 1);
        assert_eq!(field_values(&e, r.src, 0)[0].1, "lee");
        assert_eq!(e.run_blocking(move |d| d.page_info(rk)).unwrap().links[0].page, Some(1));

        // 그림: 옮기기 · 바꾸기 · 지우기
        let (red, blue) = (dir.join("red.png"), dir.join("blue.jpg"));
        image::RgbImage::from_pixel(100, 100, image::Rgb([255, 0, 0])).save(&red).unwrap();
        image::RgbImage::from_pixel(100, 100, image::Rgb([0, 0, 255])).save(&blue).unwrap();
        let i = key(open(&e, &red).src, 0);
        let object = e.run_blocking(move |d| d.page_images(i)).unwrap()[0].object;
        let to = [0.1, 0.1, 0.3, 0.2];
        let m = key(e.run_blocking(move |d| d.edit(i, &Edit::MoveImage { object, rect: to })).unwrap().src, 0);
        assert!(pixel(&e, m, 0.2, 0.15)[0] > 200 && pixel(&e, m, 0.2, 0.15)[2] < 50);
        assert_eq!(pixel(&e, m, 0.5, 0.5), [255, 255, 255]);
        let object = e.run_blocking(move |d| d.page_images(m)).unwrap()[0].object;
        let b = key(e.run_blocking(move |d| d.edit(m, &Edit::ReplaceImage { object, path: blue })).unwrap().src, 0);
        assert!(pixel(&e, b, 0.2, 0.15)[2] > 200, "{:?}", pixel(&e, b, 0.2, 0.15));
        let object = e.run_blocking(move |d| d.page_images(b)).unwrap()[0].object;
        let x = key(e.run_blocking(move |d| d.edit(b, &Edit::RemoveImage { object })).unwrap().src, 0);
        assert!(e.run_blocking(move |d| d.page_images(x)).unwrap().is_empty());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn shrink_makes_photos_smaller() {
        let e = engine();
        let dir = tmpdir("shrink");
        let photo = dir.join("photo.jpg");
        let img = image::RgbImage::from_fn(3000, 2000, |x, y| image::Rgb([(x / 12) as u8, (y / 8) as u8, ((x * y) % 97) as u8]));
        img.save_with_format(&photo, ImageFormat::Jpeg).unwrap();
        let o = open(&e, &photo);
        let size = |shrink| {
            let out = dir.join("out.pdf");
            save(&e, &specs(&[key(o.src, 0)]), SaveOptions { shrink, ..Default::default() }, &out).unwrap();
            let r = open(&e, &out);
            assert_ne!(pixel(&e, key(r.src, 0), 0.5, 0.5), [255, 255, 255]);
            fs::metadata(&out).unwrap().len()
        };
        let (a, b, c) = (size(Shrink::Lossless), size(Shrink::Normal), size(Shrink::Small));
        assert!(a > b * 2 && b > c, "{a} {b} {c}");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn image_page_and_png() {
        let e = engine();
        let dir = tmpdir("img");
        let wide = dir.join("wide.png");
        image::RgbImage::from_pixel(400, 200, image::Rgb([220, 20, 20])).save(&wide).unwrap();
        let o = e.run_blocking({ let w = wide.clone(); move |d| d.open(&w, None) }).unwrap();
        assert_eq!(o.sizes, vec![[842.0, 595.0]], "가로 그림은 가로 A4");
        let k = PageKey { src: o.src, index: 0, rot: 0 };
        let (w, h, px) = e.run_blocking(move |d| d.render(k, 0.2, false)).unwrap();
        let mid = ((h / 2 * w + w / 2) * 4) as usize;
        assert!(px[mid + 2] > 200 && px[mid + 1] < 60, "가운데는 빨강 (BGRA): {:?}", &px[mid..mid + 4]);

        let png_path = dir.join("p.png");
        e.run_blocking({ let p = png_path.clone(); move |d| d.export_image(k, ImageOptions { dpi: 72.0, quality: None }, &p) }).unwrap();
        let img = image::open(&png_path).unwrap();
        assert_eq!((img.width(), img.height()), (842, 595));
        let jpg = dir.join("p.jpg");
        e.run_blocking({ let p = jpg.clone(); move |d| d.export_image(k, ImageOptions { dpi: 144.0, quality: Some(80) }, &p) }).unwrap();
        assert_eq!(image::image_dimensions(&jpg).unwrap(), (1684, 1190));
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn render_is_bgra() {
        let dir = tmpdir("bgra");
        let mut doc = lopdf::Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let content = doc.add_object(Stream::new(dictionary! {}, b"1 0 0 rg 0 0 100 100 re f".to_vec()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Contents" => content,
            "MediaBox" => vec![0.into(), 0.into(), 100.into(), 100.into()],
        });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! {"Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1}));
        let catalog = doc.add_object(dictionary! {"Type" => "Catalog", "Pages" => pages_id});
        doc.trailer.set("Root", catalog);
        let path = dir.join("red.pdf");
        doc.save(&path).unwrap();
        let e = engine();
        let o = e.run_blocking(move |d| d.open(&path, None)).unwrap();
        let (_, _, px) = e.run_blocking(move |d| d.render(PageKey { src: o.src, index: 0, rot: 0 }, 1.0, false)).unwrap();
        assert_eq!(&px[..4], &[0, 0, 255, 255], "빨강은 BGRA 로 0,0,255");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn lcd_text_only_when_asked() {
        let dir = tmpdir("lcd");
        let mut doc = lopdf::Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let font = doc.add_object(dictionary! {"Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica"});
        let content = doc.add_object(Stream::new(dictionary! {}, b"BT /F1 9 Tf 5 40 Td (Sharp text 0123) Tj ET".to_vec()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Contents" => content,
            "MediaBox" => vec![0.into(), 0.into(), 100.into(), 100.into()],
            "Resources" => dictionary! {"Font" => dictionary! {"F1" => font}},
        });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! {"Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1}));
        let catalog = doc.add_object(dictionary! {"Type" => "Catalog", "Pages" => pages_id});
        doc.trailer.set("Root", catalog);
        let path = dir.join("text.pdf");
        doc.save(&path).unwrap();
        let e = engine();
        let o = e.run_blocking(move |d| d.open(&path, None)).unwrap();
        let k = PageKey { src: o.src, index: 0, rot: 0 };
        // 글자 가장자리에 빨강 · 파랑이 갈라진 픽셀 = LCD 글자
        let colored = |px: &[u8]| px.chunks_exact(4).filter(|p| p[0].abs_diff(p[2]) > 40).count();
        let (_, _, plain) = e.run_blocking(move |d| d.render(k, 1.5, false)).unwrap();
        let (_, _, lcd) = e.run_blocking(move |d| d.render(k, 1.5, true)).unwrap();
        assert_eq!(colored(&plain), 0, "인쇄 · 미리보기 그림은 회색 글자");
        assert!(colored(&lcd) > 20, "화면 그림은 LCD 글자: {}", colored(&lcd));
        assert!(lcd.chunks_exact(4).all(|p| p[3] == 255), "불투명");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn bmp_header() {
        let b = bmp(2, 1, &[1, 2, 3, 255, 4, 5, 6, 255]);
        assert_eq!(&b[..2], b"BM");
        assert_eq!(b.len(), 62);
        assert_eq!(i32::from_le_bytes(b[22..26].try_into().unwrap()), -1);
    }
}
