//! PDF 엔진. PDFium 은 스레드 안전하지 않으므로 전용 스레드 하나가 열린 문서를 모두 들고 있고,
//! 다른 곳에서는 [`Engine::run`] 으로 그 스레드에 작업을 보낸다.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::BufWriter;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::{Arc, mpsc};

use image::ImageFormat;
use lopdf::encryption::crypt_filters::{Aes256CryptFilter, CryptFilter};
use pdfium_render::prelude::*;
use serde::{Deserialize, Serialize};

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
    sources: HashMap<u64, PdfDocument<'a>>,
    next: u64,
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
    fn add(&mut self, doc: PdfDocument<'a>) -> Result<Opened, Error> {
        let sizes: Vec<[f32; 2]> = doc.pages().iter().map(|p| [p.width().value, p.height().value]).collect();
        if sizes.is_empty() {
            return Err(Error::Empty);
        }
        let src = self.next;
        self.next += 1;
        self.sources.insert(src, doc);
        Ok(Opened { src, sizes })
    }

    /// PDF 는 그대로, 이미지는 A4 한 쪽짜리 PDF 로 만들어 연다.
    pub fn open(&mut self, path: &Path, password: Option<&str>) -> Result<Opened, Error> {
        let is_pdf = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf"));
        let doc = if is_pdf {
            // 원본을 메모리에 들고 있으므로 같은 파일에 덮어써도 안전하다.
            let bytes = fs::read(path)?;
            self.pdfium.load_pdf_from_byte_vec(bytes, password).map_err(|e| match e {
                PdfiumError::PdfiumLibraryInternalError(PdfiumInternalError::PasswordError) => {
                    if password.is_some() { Error::WrongPassword } else { Error::NeedPassword }
                }
                other => Error::Invalid(format!("{other:?}")),
            })?
        } else {
            image_to_pdf(self.pdfium, path)?
        };
        self.add(doc)
    }

    pub fn close(&mut self, srcs: &[u64]) {
        for s in srcs {
            self.sources.remove(s);
        }
    }

    fn doc(&self, src: u64) -> Result<&PdfDocument<'a>, Error> {
        self.sources.get(&src).ok_or(Error::Internal)
    }

    fn page(&self, k: PageKey) -> Result<PdfPage<'a>, Error> {
        Ok(self.doc(k.src)?.pages().get(k.index)?)
    }

    /// `scale` = 1pt 당 픽셀. 결과는 위에서 아래로 쌓인 BGRA 픽셀.
    pub fn render(&self, k: PageKey, scale: f32) -> Result<(u32, u32, Vec<u8>), Error> {
        let page = self.page(k)?;
        let bmp = page.render_with_config(&render_config(scale, k.rot))?;
        Ok((bmp.width() as u32, bmp.height() as u32, bmp.as_raw_bytes()))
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

    /// pages 순서대로 새 PDF 를 만든다. 임시 파일에 다 쓴 뒤 바꿔치기하므로 실패해도 기존 파일은 그대로다.
    pub fn save(&self, pages: &[PageKey], outline: &[Bookmark], path: &Path, password: Option<&str>) -> Result<(), Error> {
        let mut out = self.pdfium.create_new_pdf()?;
        for (i, k) in pages.iter().enumerate() {
            let at = i as PdfPageIndex;
            out.pages_mut().copy_page_range_from_document(self.doc(k.src)?, k.index..=k.index, at)?;
            if k.rot % 360 != 0 {
                let mut page = out.pages().get(at)?;
                let now = page.rotation()?.as_degrees() as u16;
                page.set_rotation(rotation(now + k.rot));
            }
        }
        let mut bytes = out.save_to_bytes()?;
        if !outline.is_empty() {
            bytes = write_outline(&bytes, outline)?;
        }
        if let Some(pw) = password.filter(|p| !p.is_empty()) {
            bytes = encrypt(&bytes, pw)?;
        }
        write_atomic(path, &bytes)
    }

    pub fn export_png(&self, k: PageKey, dpi: f32, path: &Path) -> Result<(), Error> {
        let (w, h, bgra) = self.render(k, dpi / 72.0)?;
        let rgb: Vec<u8> = bgra.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0]]).collect();
        let tmp = tmp_path(path);
        let result = (|| -> Result<(), Error> {
            let mut enc = png::Encoder::new(BufWriter::new(fs::File::create(&tmp)?), w, h);
            enc.set_color(png::ColorType::Rgb);
            enc.set_depth(png::BitDepth::Eight);
            let ppm = (dpi / 0.0254).round() as u32;
            enc.set_pixel_dims(Some(png::PixelDimensions { xppu: ppm, yppu: ppm, unit: png::Unit::Meter }));
            let mut writer = enc.write_header().map_err(|e| Error::Io(e.to_string()))?;
            writer.write_image_data(&rgb).map_err(|e| Error::Io(e.to_string()))?;
            writer.finish().map_err(|e| Error::Io(e.to_string()))
        })();
        if result.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        result?;
        fs::rename(&tmp, path)?;
        Ok(())
    }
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

/// PDF 좌표(pt, 왼쪽 아래가 0) 사각형 → 원본 방향 페이지에 대한 비율(왼쪽 위가 0)
fn ratio_rect(page: &PdfPage, b: PdfRect) -> Result<[f32; 4], Error> {
    let cfg = PdfRenderConfig::new().scale_page_by_factor(1.0);
    let (w, h) = (page.width().value, page.height().value);
    let (x0, y0) = page.points_to_pixels(b.left(), b.top(), &cfg)?;
    let (x1, y1) = page.points_to_pixels(b.right(), b.bottom(), &cfg)?;
    Ok(normalize([x0 as f32 / w, y0 as f32 / h, x1 as f32 / w, y1 as f32 / h]))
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

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), Error> {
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

/// PDFium 은 목차를 만들지 못하므로 저장한 바이트를 lopdf 로 다시 열어 /Outlines 를 붙인다.
fn write_outline(bytes: &[u8], outline: &[Bookmark]) -> Result<Vec<u8>, Error> {
    let mut doc = lopdf::Document::load_mem(bytes)?;
    let pages: Vec<lopdf::ObjectId> = doc.get_pages().into_values().collect();
    let root = doc.new_object_id();
    let (first, last) = write_bookmarks(&mut doc, outline, root, &pages).ok_or(Error::Internal)?;
    doc.objects.insert(
        root,
        lopdf::dictionary! { "Type" => "Outlines", "First" => first, "Last" => last, "Count" => outline.len() as i64 }.into(),
    );
    let catalog = doc.trailer.get(b"Root")?.as_reference()?;
    doc.get_object_mut(catalog)?.as_dict_mut()?.set("Outlines", root);
    let mut out = Vec::new();
    doc.save_to(&mut out)?;
    Ok(out)
}

/// 한 단계의 항목들을 쓰고 (첫째, 마지막) 번호를 돌려준다. 하위 항목은 접힌 채로 둔다 (Count 음수).
fn write_bookmarks(doc: &mut lopdf::Document, items: &[Bookmark], parent: lopdf::ObjectId, pages: &[lopdf::ObjectId]) -> Option<(lopdf::ObjectId, lopdf::ObjectId)> {
    let ids: Vec<lopdf::ObjectId> = items.iter().map(|_| doc.new_object_id()).collect();
    for (i, item) in items.iter().enumerate() {
        // 한글 제목: UTF-16BE + BOM
        let title = [0xFE, 0xFF].into_iter().chain(item.title.encode_utf16().flat_map(u16::to_be_bytes)).collect();
        let mut d = lopdf::dictionary! { "Title" => lopdf::Object::String(title, lopdf::StringFormat::Hexadecimal), "Parent" => parent };
        if i > 0 {
            d.set("Prev", ids[i - 1]);
        }
        if let Some(next) = ids.get(i + 1) {
            d.set("Next", *next);
        }
        if let Some(page) = item.index.and_then(|x| pages.get(x as usize)) {
            d.set("Dest", vec![lopdf::Object::Reference(*page), "Fit".into()]);
        }
        if let Some((first, last)) = write_bookmarks(doc, &item.children, ids[i], pages) {
            d.set("First", first);
            d.set("Last", last);
            d.set("Count", -(item.children.len() as i64));
        }
        doc.objects.insert(ids[i], d.into());
    }
    Some((*ids.first()?, *ids.last()?))
}

/// 열기 암호 = 소유자 암호, AES-256 (PDF 2.0 방식).
fn encrypt(bytes: &[u8], password: &str) -> Result<Vec<u8>, Error> {
    let mut doc = lopdf::Document::load_mem(bytes)?;
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| Error::Pdf(e.to_string()))?;
    let filter: Arc<dyn CryptFilter> = Arc::new(Aes256CryptFilter);
    let state = lopdf::EncryptionState::try_from(lopdf::EncryptionVersion::V5 {
        encrypt_metadata: true,
        crypt_filters: BTreeMap::from([(b"StdCF".to_vec(), filter)]),
        file_encryption_key: &key,
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        owner_password: password,
        user_password: password,
        permissions: lopdf::Permissions::all(),
    })?;
    doc.encrypt(&state)?;
    let mut out = Vec::new();
    doc.save_to(&mut out)?;
    Ok(out)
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

    fn engine() -> Engine {
        let dll = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources").join("pdfium.dll");
        Engine::start(dll).expect("pdfium.dll")
    }

    /// 600×800pt 쪽마다 왼쪽 위 근처에 글자를 쓴 PDF. lopdf 로 만든다.
    fn text_pdf(dir: &Path, name: &str, words: &[&str], rotate: i64) -> PathBuf {
        use lopdf::{Object, Stream, dictionary};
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
        let (w, h, px) = e.run_blocking(move |d| d.render(k, 0.5)).unwrap();
        assert_eq!((w, h), (300, 400));
        assert_eq!(px.len(), (w * h * 4) as usize);
        let (w, h, _) = e.run_blocking(move |d| d.render(PageKey { rot: 90, ..k }, 0.5)).unwrap();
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
        e.run_blocking({ let (o, p) = (order.clone(), out.clone()); move |d| d.save(&o, &[], &p, None) }).unwrap();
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
        e.run_blocking({ let p = a.clone(); move |d| d.save(&[PageKey { src: oa.src, index: 1, rot: 0 }], &[], &p, None) }).unwrap();
        assert_eq!(lopdf::Document::load(&a).unwrap().get_pages().len(), 1);

        // 실패하면 기존 파일이 그대로: 없는 폴더에 저장
        let bad = dir.join("no-such-dir").join("x.pdf");
        assert!(e.run_blocking(move |d| d.save(&order, &[], &bad, None)).is_err());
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
        e.run_blocking({ let (p, m, out) = (pages.clone(), outline.clone(), out.clone()); move |d| d.save(&p, &m, &out, None) }).unwrap();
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
        e.run_blocking({ let (l, m) = (locked.clone(), mark.clone()); move |d| d.save(&[k], &m, &l, Some("1234")) }).unwrap();

        let l = locked.clone();
        assert!(matches!(e.run_blocking(move |d| d.open(&l, None)), Err(Error::NeedPassword)));
        let l = locked.clone();
        assert!(matches!(e.run_blocking(move |d| d.open(&l, Some("nope"))), Err(Error::WrongPassword)));
        let l = locked.clone();
        let o = e.run_blocking(move |d| d.open(&l, Some("1234"))).unwrap();
        let k = PageKey { src: o.src, index: 0, rot: 0 };
        assert_eq!(e.run_blocking(move |d| d.find(&[k], "secret")).unwrap().len(), 1);
        assert_eq!(e.run_blocking(move |d| d.outline(o.src)).unwrap(), mark);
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
        let (w, h, px) = e.run_blocking(move |d| d.render(k, 0.2)).unwrap();
        let mid = ((h / 2 * w + w / 2) * 4) as usize;
        assert!(px[mid + 2] > 200 && px[mid + 1] < 60, "가운데는 빨강 (BGRA): {:?}", &px[mid..mid + 4]);

        let png_path = dir.join("p.png");
        e.run_blocking({ let p = png_path.clone(); move |d| d.export_png(k, 72.0, &p) }).unwrap();
        let img = image::open(&png_path).unwrap();
        assert_eq!((img.width(), img.height()), (842, 595));
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn render_is_bgra() {
        use lopdf::{Object, Stream, dictionary};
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
        let (_, _, px) = e.run_blocking(move |d| d.render(PageKey { src: o.src, index: 0, rot: 0 }, 1.0)).unwrap();
        assert_eq!(&px[..4], &[0, 0, 255, 255], "빨강은 BGRA 로 0,0,255");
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
