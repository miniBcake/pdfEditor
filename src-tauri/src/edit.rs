//! 쪽 내용(글자 · 그림) 고치기. 원본은 그대로 두고 고친 쪽만 담은 한 쪽짜리 문서를 새로 만든다.
//! 화면은 그 쪽으로 바꿔 끼우기만 하므로 되돌리기가 저절로 된다.
//! 지우기 · 옮기기는 PDFium 이, 새 글자 · 그림 얹기는 lopdf 가 한다 (PDFium 은 글꼴을 통째로 넣어 파일이 커진다).

use std::path::{Path, PathBuf};

use lopdf::{Document, Object, ObjectId, Stream, dictionary};
use pdfium_render::prelude::*;
use serde::Deserialize;

use crate::assemble::{array, dict, inherited, int};
use crate::engine::{Error, ratio_point, ratio_rect};
use crate::font::{FontBook, Style};

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Edit {
    /// 한 줄을 새 글로 (빈 글이면 지우기). `old` 는 화면이 보여 준 그 줄의 글, `font` · `color` 는 새로 고른 글꼴과 색(없으면 원래대로).
    Text {
        rect: [f32; 4],
        old: String,
        new: String,
        #[serde(default)]
        font: Option<String>,
        #[serde(default)]
        color: Option<[f32; 3]>,
    },
    MoveImage { object: usize, rect: [f32; 4] },
    ReplaceImage { object: usize, path: PathBuf },
    RemoveImage { object: usize },
    /// 원래 있던 주석 지우기
    DropAnnot { annot: usize },
}

/// 새로 얹을 것
pub enum Addition {
    Text { matrix: [f32; 6], size: f32, color: [f32; 3], style: Style, text: String },
    Image { path: PathBuf, rect: [f32; 4] },
}

pub fn apply(page: &mut PdfPage, edit: &Edit) -> Result<Vec<Addition>, Error> {
    match edit {
        Edit::Text { rect, old, new, font, color } => replace_line(page, *rect, old, new, font.as_deref(), *color),
        Edit::MoveImage { object, rect } => {
            let (l, t) = ratio_point(page, rect[0], rect[1])?;
            let (r, b) = ratio_point(page, rect[2], rect[3])?;
            let (nl, nr, nb, nt) = (l.min(r), l.max(r), b.min(t), b.max(t));
            let mut o = image_object(page, *object)?;
            let q = o.bounds()?.to_rect();
            let (ol, ob) = (q.left().value, q.bottom().value);
            let (ow, oh) = ((q.right().value - ol).max(0.01), (q.top().value - ob).max(0.01));
            let (sx, sy) = ((nr - nl).max(1.0) / ow, (nt - nb).max(1.0) / oh);
            o.transform(sx, 0.0, 0.0, sy, nl - ol * sx, nb - ob * sy)?;
            drop(o);
            page.regenerate_content()?;
            Ok(vec![])
        }
        Edit::RemoveImage { object } => {
            image_object(page, *object)?;
            remove(page, &[*object])?;
            Ok(vec![])
        }
        Edit::ReplaceImage { object, path } => {
            let q = image_object(page, *object)?.bounds()?.to_rect();
            remove(page, &[*object])?;
            Ok(vec![Addition::Image { path: path.clone(), rect: [q.left().value, q.bottom().value, q.right().value, q.top().value] }])
        }
        Edit::DropAnnot { .. } => Ok(vec![]),
    }
}

fn image_object<'a>(page: &'a PdfPage<'a>, index: usize) -> Result<PdfPageObject<'a>, Error> {
    let o = page.objects().get(index).map_err(|_| Error::NotEditable)?;
    if o.as_image_object().is_none() { Err(Error::NotEditable) } else { Ok(o) }
}

fn remove(page: &mut PdfPage, indexes: &[usize]) -> Result<(), Error> {
    let mut sorted = indexes.to_vec();
    sorted.sort_unstable();
    for i in sorted.into_iter().rev() {
        page.objects_mut().remove_object_at_index(i)?;
    }
    page.regenerate_content()?;
    Ok(())
}

fn squeeze(s: &str) -> Vec<char> {
    let mut v: Vec<char> = s.chars().filter(|c| !c.is_whitespace() && !c.is_control()).collect();
    v.sort_unstable();
    v
}

fn replace_line(page: &mut PdfPage, line: [f32; 4], old: &str, new: &str, font: Option<&str>, picked: Option<[f32; 3]>) -> Result<Vec<Addition>, Error> {
    let mut found: Vec<usize> = Vec::new();
    let mut text = String::new();
    let mut first: Option<(f32, usize)> = None;
    for (i, o) in page.objects().iter().enumerate() {
        let Some(t) = o.as_text_object() else { continue };
        let r = ratio_rect(page, o.bounds()?.to_rect())?;
        let (cx, cy) = ((r[0] + r[2]) / 2.0, (r[1] + r[3]) / 2.0);
        if cx < line[0] || cx > line[2] || cy < line[1] || cy > line[3] {
            continue;
        }
        let s = t.text();
        if squeeze(&s).is_empty() {
            continue;
        }
        text.push_str(&s);
        found.push(i);
        if first.is_none_or(|(x, _)| r[0] < x) {
            first = Some((r[0], i));
        }
    }
    // 찾은 글자 묶음이 화면의 그 줄과 정확히 같을 때만 고친다.
    // 다른 칸의 글까지 한 덩어리로 묶인 PDF 에서 옆 글이 함께 지워지는 일을 막는다.
    let Some((_, lead)) = first.filter(|_| squeeze(&text) == squeeze(old)) else { return Err(Error::NotEditable) };
    let add = {
        let o = page.objects().get(lead)?;
        let t = o.as_text_object().ok_or(Error::Internal)?;
        let m = t.matrix()?;
        let color = o.fill_color()?;
        let mut style = Style::like(&t.font().name());
        if let Some(f) = font.filter(|f| !f.is_empty()) {
            style.family = Some(f.into());
        }
        Addition::Text {
            matrix: [m.a(), m.b(), m.c(), m.d(), m.e(), m.f()],
            size: t.unscaled_font_size().value,
            color: picked.map_or_else(
                || [color.red(), color.green(), color.blue()].map(|v| f32::from(v) / 255.0),
                |c| c.map(|v| if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 }),
            ),
            style,
            text: new.replace(['\r', '\n'], " ").trim().to_string(),
        }
    };
    remove(page, &found)?;
    Ok(if new.trim().is_empty() { vec![] } else { vec![add] })
}

/// 한 쪽짜리 문서에 새 글자 · 그림을 얹고, 지울 주석을 뺀다
pub fn finish(bytes: Vec<u8>, drop: Option<usize>, additions: Vec<Addition>) -> Result<Vec<u8>, Error> {
    if drop.is_none() && additions.is_empty() {
        return Ok(bytes);
    }
    let mut doc = Document::load_mem(&bytes)?;
    let page = doc.page_iter().next().ok_or(Error::Empty)?;
    if let Some(i) = drop {
        let mut annots = array(&doc, doc.get_dictionary(page)?.get(b"Annots").ok());
        if i >= annots.len() {
            return Err(Error::NotEditable);
        }
        annots.remove(i);
        doc.get_dictionary_mut(page)?.set("Annots", annots);
    }
    let mut fonts = FontBook::default();
    let mut content = String::new();
    let mut resources = dict(&doc, inherited(&doc, page, b"Resources").as_ref()).unwrap_or_default();
    let mut font_dict = dict(&doc, resources.get(b"Font").ok()).unwrap_or_default();
    let mut image_dict = dict(&doc, resources.get(b"XObject").ok()).unwrap_or_default();
    // 이미 쓰는 이름과 겹치지 않게 (거듭 고치면 앞서 넣은 이름도 남아 있다)
    let free = |d: &lopdf::Dictionary| (0..).map(|i| format!("Kive{i}")).find(|k| !d.has(k.as_bytes())).unwrap_or_default();
    for a in additions {
        match a {
            Addition::Text { matrix, size, color, style, text } => {
                let run = fonts.encode(&mut doc, &style, &text)?;
                let m: Vec<String> = matrix.iter().map(ToString::to_string).collect();
                content.push_str(&format!("q BT {} {} {} rg {} Tm {}ET Q ", color[0], color[1], color[2], m.join(" "), run.show(&mut font_dict, size)));
            }
            Addition::Image { path, rect } => {
                let (id, w, h) = image(&mut doc, &path)?;
                let name = free(&image_dict);
                let turn = int(&doc, inherited(&doc, page, b"Rotate").as_ref()).unwrap_or(0).rem_euclid(360);
                content.push_str(&place(rect, turn, w / h, &name));
                image_dict.set(name, id);
            }
        }
    }
    fonts.finish(&mut doc)?;
    if !content.is_empty() {
        resources.set("Font", font_dict);
        resources.set("XObject", image_dict);
        // 원래 내용이 좌표를 바꿔 놓고 끝나도 새 글은 제자리에 오게 q … Q 로 감싼다
        let open = doc.add_object(Stream::new(dictionary! {}, b"q\n".to_vec()));
        let close = doc.add_object(Stream::new(dictionary! {}, format!("\nQ\n{content}").into_bytes()));
        let mut contents: Vec<Object> = vec![open.into()];
        contents.extend(doc.get_page_contents(page).into_iter().map(Object::Reference));
        contents.push(close.into());
        let d = doc.get_dictionary_mut(page)?;
        d.set("Contents", contents);
        d.set("Resources", resources);
    }
    doc.prune_objects();
    doc.compress();
    let mut out = Vec::new();
    doc.save_to(&mut out)?;
    Ok(out)
}

/// 자리 안에 비율을 지켜 넣고, 쪽이 돌아가 있어도 바로 서게
fn place([l, b, r, t]: [f32; 4], turn: i64, aspect: f32, name: &str) -> String {
    let (w, h) = (r - l, t - b);
    let (bw, bh) = if turn % 180 == 90 { (h, w) } else { (w, h) };
    let (iw, ih) = if bw / bh > aspect { (bh * aspect, bh) } else { (bw, bw / aspect) };
    let (cx, cy) = ((l + r) / 2.0, (b + t) / 2.0);
    let (a, c, d, e) = match turn {
        90 => (0.0, iw, -ih, 0.0),
        180 => (-iw, 0.0, 0.0, -ih),
        270 => (0.0, -iw, ih, 0.0),
        _ => (iw, 0.0, 0.0, ih),
    };
    format!("q {a} {c} {d} {e} {} {} cm /{name} Do Q ", cx - (a + d) / 2.0, cy - (c + e) / 2.0)
}

/// 그림 파일 → (객체, 폭, 높이). JPEG 은 다시 굽지 않고 그대로, 나머지는 투명도를 살려 넣는다.
fn image(doc: &mut Document, path: &Path) -> Result<(ObjectId, f32, f32), Error> {
    let reader = image::ImageReader::open(path)?.with_guessed_format()?;
    let base = |w: u32, h: u32, cs: &'static str| {
        dictionary! {
            "Type" => "XObject", "Subtype" => "Image", "Width" => i64::from(w), "Height" => i64::from(h), "BitsPerComponent" => 8, "ColorSpace" => cs,
        }
    };
    let jpeg = reader.format() == Some(image::ImageFormat::Jpeg);
    let img = reader.decode()?;
    let (w, h) = (img.width(), img.height());
    let id = if jpeg && matches!(img.color(), image::ColorType::Rgb8 | image::ColorType::L8) {
        let mut d = base(w, h, if img.color() == image::ColorType::L8 { "DeviceGray" } else { "DeviceRGB" });
        d.set("Filter", "DCTDecode");
        doc.add_object(Stream::new(d, std::fs::read(path)?).with_compression(false))
    } else {
        let px = img.to_rgba8();
        let mut d = base(w, h, "DeviceRGB");
        if px.pixels().any(|p| p[3] != 255) {
            let mask = doc.add_object(Stream::new(base(w, h, "DeviceGray"), px.pixels().map(|p| p[3]).collect()));
            d.set("SMask", mask);
        }
        doc.add_object(Stream::new(d, px.pixels().flat_map(|p| [p[0], p[1], p[2]]).collect()))
    };
    Ok((id, w as f32, h as f32))
}
