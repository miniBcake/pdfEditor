//! 화면에서 덧붙인 것(형광펜 · 메모 · 글상자 · 서명 그림 · 양식 칸)과 채운 양식 값을 PDF 표준 주석으로 쓴다.
//! 어느 뷰어에서나 같게 보이도록 모양(/AP)까지 직접 그려 넣는다.

use std::io::Cursor;

use image::{ImageFormat, ImageReader};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream, dictionary};
use serde::Deserialize;

use crate::assemble::{array, dict, inherited, int};
use crate::engine::Error;
use crate::font::{self, FontBook, Style};

/// 자리는 모두 편집기에서 돌리기 전 화면에 대한 비율 [x0, y0, x1, y1], 왼쪽 위가 0.
/// `turn` 은 놓을 때 보던 편집기 회전: 그 방향에서 글이 바로 서 보인다.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Item {
    Highlight { rects: Vec<[f32; 4]>, color: [f32; 3] },
    Note { rect: [f32; 4], text: String },
    Text {
        rect: [f32; 4],
        text: String,
        size: f32,
        color: [f32; 3],
        turn: i64,
        /// 깔린 글꼴 이름. 없으면 기본 글꼴
        #[serde(default)]
        font: Option<String>,
    },
    Image { rect: [f32; 4], png: String, turn: i64 },
    Field { rect: [f32; 4], name: String, kind: NewField, value: String, options: Vec<String>, turn: i64 },
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NewField {
    Text,
    Multiline,
    Check,
    Choice,
}

/// 원래 있던 양식 칸에 넣을 값
#[derive(Debug, Clone, Deserialize)]
pub struct FieldValue {
    /// 원래 쪽의 /Annots 안 위치
    pub annot: usize,
    /// 글자 칸 · 목록은 그대로, 체크 상자 · 단추는 "on" / ""
    pub value: String,
}

/// 한 줄 높이 (글자 크기의 배수). 화면의 .item-text 줄 높이와 같아야 자리가 맞는다.
const LINE: f32 = 1.4;

/// 보이는 쪽(원본 /Rotate 반영) 비율 → PDF 좌표
struct Space {
    /// 왼쪽, 아래, 오른쪽, 위
    b: [f32; 4],
    rotate: i64,
}

impl Space {
    fn of(doc: &Document, page: ObjectId) -> Option<Self> {
        let rect = |key: &[u8]| -> Option<[f32; 4]> {
            let v: Vec<f32> = array(doc, inherited(doc, page, key).as_ref()).iter().filter_map(|o| doc.dereference(o).ok()?.1.as_float().ok()).collect();
            (v.len() == 4).then(|| [v[0].min(v[2]), v[1].min(v[3]), v[0].max(v[2]), v[1].max(v[3])])
        };
        let m = rect(b"MediaBox").unwrap_or([0.0, 0.0, 612.0, 792.0]);
        let b = match rect(b"CropBox") {
            Some(c) => {
                let i = [m[0].max(c[0]), m[1].max(c[1]), m[2].min(c[2]), m[3].min(c[3])];
                if i[0] < i[2] && i[1] < i[3] { i } else { m }
            }
            None => m,
        };
        let rotate = int(doc, inherited(doc, page, b"Rotate").as_ref()).unwrap_or(0).rem_euclid(360);
        Some(Space { b, rotate })
    }

    fn point(&self, x: f32, y: f32) -> (f32, f32) {
        let [l, b, r, t] = self.b;
        let (w, h) = (r - l, t - b);
        match self.rotate {
            90 => (l + y * w, b + x * h),
            180 => (r - x * w, b + y * h),
            270 => (r - y * w, t - x * h),
            _ => (l + x * w, t - y * h),
        }
    }

    fn rect(&self, r: [f32; 4]) -> [f32; 4] {
        let r = r.map(|v| if v.is_finite() { v.clamp(-1.0, 2.0) } else { 0.0 });
        let ((x0, y0), (x1, y1)) = (self.point(r[0], r[1]), self.point(r[2], r[3]));
        [x0.min(x1), y0.min(y1), x0.max(x1), y0.max(y1)]
    }
}

fn nums(v: &[f32]) -> Vec<Object> {
    v.iter().map(|x| font::real(*x)).collect()
}

/// 시계 방향으로 `turn` 도 돌려 보는 화면에서 바로 서 보이는 모양(Form XObject). 안쪽 좌표는 (0,0)~(w,h), 왼쪽 아래가 0.
fn upright(rect: [f32; 4], turn: i64) -> (f32, f32, [f32; 6]) {
    let (w, h) = (rect[2] - rect[0], rect[3] - rect[1]);
    match turn.rem_euclid(360) {
        90 => (h, w, [0.0, 1.0, -1.0, 0.0, 0.0, 0.0]),
        180 => (w, h, [-1.0, 0.0, 0.0, -1.0, 0.0, 0.0]),
        270 => (h, w, [0.0, -1.0, 1.0, 0.0, 0.0, 0.0]),
        _ => (w, h, [1.0, 0.0, 0.0, 1.0, 0.0, 0.0]),
    }
}

fn form_xobject(doc: &mut Document, w: f32, h: f32, matrix: [f32; 6], resources: Dictionary, content: String) -> ObjectId {
    doc.add_object(Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Form", "BBox" => nums(&[0.0, 0.0, w, h]), "Matrix" => nums(&matrix), "Resources" => resources,
        },
        content.into_bytes(),
    ))
}

fn push_annot(doc: &mut Document, page: ObjectId, mut annot: Dictionary) -> Result<ObjectId, Error> {
    annot.set("Type", "Annot");
    annot.set("P", page);
    let id = doc.add_object(annot);
    let mut annots = array(doc, doc.get_dictionary(page)?.get(b"Annots").ok());
    annots.push(id.into());
    doc.get_dictionary_mut(page)?.set("Annots", annots);
    Ok(id)
}

pub fn add_items(
    doc: &mut Document,
    fonts: &mut FontBook,
    page: ObjectId,
    rot: u16,
    items: &[Item],
    form: &mut Option<Dictionary>,
) -> Result<(), Error> {
    if items.is_empty() {
        return Ok(());
    }
    // 쪽에는 편집기 회전이 이미 더해져 있다. 자리는 더하기 전 방향 기준이므로 되돌려 계산한다.
    let mut space = Space::of(doc, page).ok_or(Error::Internal)?;
    space.rotate = (space.rotate - i64::from(rot)).rem_euclid(360);
    for item in items {
        match item {
            Item::Highlight { rects, color } => highlight(doc, page, &rects.iter().map(|r| space.rect(*r)).collect::<Vec<_>>(), *color)?,
            Item::Note { rect, text } => note(doc, page, space.rect(*rect), space.rotate, text)?,
            Item::Text { rect, text, size, color, turn, font } => {
                let rect = space.rect(*rect);
                let (w, h, m) = upright(rect, space.rotate + turn);
                let size = size.clamp(1.0, 500.0);
                let mut r = dictionary! {};
                let content = lines(doc, fonts, &mut r, text, &Style::family(font.as_deref()), size, &rgb(*color), 0.0, h)?;
                let ap = form_xobject(doc, w, h, m, r, content);
                push_annot(doc, page, dictionary! {
                    "Subtype" => "FreeText", "Rect" => nums(&rect), "Contents" => font::text(text), "F" => 4,
                    "DA" => Object::string_literal(format!("{} /Helv {size} Tf", rgb(*color))), "Rotate" => space.rotate + turn,
                    "BS" => dictionary! { "W" => 0 }, "AP" => dictionary! { "N" => ap },
                })?;
            }
            Item::Image { rect, png, turn } => {
                let rect = space.rect(*rect);
                let (w, h, m) = upright(rect, space.rotate + turn);
                let image = png_xobject(doc, png)?;
                let r = dictionary! { "XObject" => dictionary! { "I" => image } };
                let ap = form_xobject(doc, w, h, m, r, format!("q {w} 0 0 {h} 0 0 cm /I Do Q"));
                push_annot(doc, page, dictionary! {
                    "Subtype" => "Stamp", "Rect" => nums(&rect), "F" => 4, "AP" => dictionary! { "N" => ap },
                })?;
            }
            Item::Field { rect, name, kind, value, options, turn } => {
                let turn = (space.rotate + turn).rem_euclid(360);
                new_field(doc, fonts, page, space.rect(*rect), turn, name, *kind, value, options, form)?;
            }
        }
    }
    Ok(())
}

fn rgb(c: [f32; 3]) -> String {
    let c = c.map(|v| if v.is_finite() { v.clamp(0.0, 1.0) } else { 0.0 });
    format!("{:.3} {:.3} {:.3} rg", c[0], c[1], c[2])
}

fn highlight(doc: &mut Document, page: ObjectId, rects: &[[f32; 4]], color: [f32; 3]) -> Result<(), Error> {
    if rects.is_empty() {
        return Ok(());
    }
    let all = rects.iter().fold([f32::MAX, f32::MAX, f32::MIN, f32::MIN], |a, r| [a[0].min(r[0]), a[1].min(r[1]), a[2].max(r[2]), a[3].max(r[3])]);
    let quads: Vec<f32> = rects.iter().flat_map(|[l, b, r, t]| [*l, *t, *r, *t, *l, *b, *r, *b]).collect();
    let boxes: String = rects.iter().map(|[l, b, r, t]| format!("{} {} {} {} re ", l - all[0], b - all[1], r - l, t - b)).collect();
    // 곱하기로 칠해야 글자가 가려지지 않는다
    let resources = dictionary! { "ExtGState" => dictionary! { "M" => dictionary! { "BM" => "Multiply" } } };
    let ap = form_xobject(doc, all[2] - all[0], all[3] - all[1], [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], resources, format!("/M gs {} {boxes}f", rgb(color)));
    doc.get_object_mut(ap)?.as_stream_mut()?.dict.set("Group", dictionary! { "S" => "Transparency" });
    push_annot(doc, page, dictionary! {
        "Subtype" => "Highlight", "Rect" => nums(&all), "QuadPoints" => nums(&quads), "C" => nums(&color), "F" => 4, "AP" => dictionary! { "N" => ap },
    })?;
    Ok(())
}

fn note(doc: &mut Document, page: ObjectId, rect: [f32; 4], turn: i64, text: &str) -> Result<(), Error> {
    let (w, h, m) = upright(rect, turn);
    let content = format!(
        "{w} 0 0 {h} 0 0 cm 1 0.82 0.29 rg 0.45 0.34 0.02 RG 0.05 w 0.05 0.05 0.9 0.9 re B 0.07 w 0.22 0.7 m 0.78 0.7 l 0.22 0.5 m 0.78 0.5 l 0.22 0.3 m 0.55 0.3 l S"
    );
    let ap = form_xobject(doc, w, h, m, dictionary! {}, content);
    push_annot(doc, page, dictionary! {
        "Subtype" => "Text", "Rect" => nums(&rect), "Contents" => font::text(text), "Name" => "Note", "F" => 4,
        "C" => nums(&[1.0, 0.82, 0.29]), "AP" => dictionary! { "N" => ap },
    })?;
    Ok(())
}

/// 줄바꿈 문자대로 여러 줄을 위에서부터 쓴다 (자동 줄바꿈 없음)
#[allow(clippy::too_many_arguments)]
fn lines(doc: &mut Document, fonts: &mut FontBook, resources: &mut Dictionary, text: &str, style: &Style, size: f32, color: &str, x: f32, top: f32) -> Result<String, Error> {
    let mut s = format!("BT {color} ");
    let mut used = dictionary! {};
    for (i, line) in text.split('\n').enumerate() {
        let run = fonts.encode(doc, style, line)?;
        let y = top - (i as f32 * LINE + (LINE - run.ascent - run.descent) / 2.0 + run.ascent) * size;
        s.push_str(&format!("1 0 0 1 {x} {y} Tm {}", run.show(&mut used, size)));
    }
    resources.set("Font", used);
    s.push_str("ET");
    Ok(s)
}

/// 서명 · 도장 그림. 투명한 곳은 그대로 투명하게 (/SMask)
fn png_xobject(doc: &mut Document, base64: &str) -> Result<ObjectId, Error> {
    let bytes = unbase64(base64).ok_or_else(|| Error::Invalid("base64".into()))?;
    let mut reader = ImageReader::with_format(Cursor::new(bytes), ImageFormat::Png);
    reader.limits(image::Limits::default());
    let img = reader.decode()?.to_rgba8();
    let (w, h) = (i64::from(img.width()), i64::from(img.height()));
    let alpha: Vec<u8> = img.pixels().map(|p| p[3]).collect();
    let color: Vec<u8> = img.pixels().flat_map(|p| [p[0], p[1], p[2]]).collect();
    let dict = |cs: &'static str| dictionary! {
        "Type" => "XObject", "Subtype" => "Image", "Width" => w, "Height" => h, "BitsPerComponent" => 8, "ColorSpace" => cs,
    };
    let mask = doc.add_object(Stream::new(dict("DeviceGray"), alpha));
    let mut d = dict("DeviceRGB");
    d.set("SMask", mask);
    Ok(doc.add_object(Stream::new(d, color)))
}

pub fn unbase64(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let (mut acc, mut bits) = (0u32, 0);
    for c in s.trim_end_matches('=').bytes() {
        let v = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".iter().position(|x| *x == c)? as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

pub fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut s = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = u32::from(c[0]) << 16 | u32::from(*c.get(1).unwrap_or(&0)) << 8 | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..4 {
            s.push(if i <= c.len() { T[(n >> (18 - 6 * i)) as usize & 63] as char } else { '=' });
        }
    }
    s
}

// ── 양식 ──

const READ_ONLY: i64 = 1;
const MULTILINE: i64 = 1 << 12;
const COMB: i64 = 1 << 24;
const COMBO: i64 = 1 << 17;

#[allow(clippy::too_many_arguments)]
fn new_field(
    doc: &mut Document,
    fonts: &mut FontBook,
    page: ObjectId,
    rect: [f32; 4],
    turn: i64,
    name: &str,
    kind: NewField,
    value: &str,
    options: &[String],
    form: &mut Option<Dictionary>,
) -> Result<(), Error> {
    let form = form.get_or_insert_with(Dictionary::new);
    let mut fields = array(doc, form.get(b"Fields").ok());
    let taken: Vec<String> = fields
        .iter()
        .filter_map(|o| lopdf::decode_text_string(doc.get_dictionary(o.as_reference().ok()?).ok()?.get(b"T").ok()?).ok())
        .collect();
    // '.' 은 이름의 윗단계를 나누는 기호라 이름에 쓸 수 없다
    let name = name.trim().replace('.', "_");
    let name = if name.is_empty() { "field".to_string() } else { name };
    let unique = std::iter::once(name.clone()).chain((2..).map(|n| format!("{name}_{n}"))).find(|n| !taken.contains(n)).unwrap_or(name);

    let mut d = dictionary! {
        "Subtype" => "Widget", "Rect" => nums(&rect), "F" => 4, "T" => font::text(&unique), "DA" => Object::string_literal("/Helv 0 Tf 0 g"),
        "MK" => dictionary! { "BC" => nums(&[0.45, 0.48, 0.55]), "R" => turn }, "BS" => dictionary! { "W" => 1, "S" => "S" },
    };
    match kind {
        NewField::Text | NewField::Multiline => {
            d.set("FT", "Tx");
            d.set("Ff", if kind == NewField::Multiline { MULTILINE } else { 0 });
        }
        NewField::Choice => {
            d.set("FT", "Ch");
            d.set("Ff", COMBO);
            d.set("Opt", options.iter().map(|o| font::text(o)).collect::<Vec<_>>());
        }
        NewField::Check => {
            d.set("FT", "Btn");
            d.set("V", "Off");
            d.set("AS", "Off");
        }
    }
    let id = push_annot(doc, page, d)?;
    set_value(doc, fonts, id, value)?;

    fields.push(id.into());
    form.set("Fields", fields);
    let mut dr = dict(doc, form.get(b"DR").ok()).unwrap_or_default();
    let mut fonts = dict(doc, dr.get(b"Font").ok()).unwrap_or_default();
    if !fonts.has(b"Helv") {
        fonts.set("Helv", dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" });
        dr.set("Font", fonts);
        form.set("DR", dr);
    }
    Ok(())
}

pub fn fill_fields(doc: &mut Document, fonts: &mut FontBook, page: ObjectId, values: &[FieldValue]) -> Result<(), Error> {
    if values.is_empty() {
        return Ok(());
    }
    let annots = array(doc, doc.get_dictionary(page)?.get(b"Annots").ok());
    for v in values {
        let Some(id) = annots.get(v.annot).and_then(|o| o.as_reference().ok()) else { continue };
        set_value(doc, fonts, id, &v.value)?;
    }
    Ok(())
}

/// 칸에 적는 값은 위젯이나 그 윗단계 중 이름(/T)이 있는 곳에 있다
fn field_of(doc: &Document, widget: ObjectId) -> ObjectId {
    let mut id = widget;
    for _ in 0..32 {
        let Ok(d) = doc.get_dictionary(id) else { break };
        if d.has(b"T") {
            return id;
        }
        match d.get(b"Parent").and_then(Object::as_reference) {
            Ok(p) => id = p,
            Err(_) => break,
        }
    }
    widget
}

fn set_value(doc: &mut Document, fonts: &mut FontBook, widget: ObjectId, value: &str) -> Result<(), Error> {
    let field = field_of(doc, widget);
    let flags = int(doc, inherited(doc, widget, b"Ff").as_ref()).unwrap_or(0);
    if flags & READ_ONLY != 0 {
        return Ok(());
    }
    let kind = inherited(doc, widget, b"FT").and_then(|o| o.as_name().ok().map(<[u8]>::to_vec)).unwrap_or_default();
    let kids: Vec<ObjectId> = array(doc, doc.get_dictionary(field)?.get(b"Kids").ok()).iter().filter_map(|o| o.as_reference().ok()).collect();
    let widgets = if kids.is_empty() { vec![field] } else { kids };
    match kind.as_slice() {
        b"Btn" => {
            let state = if value.is_empty() { None } else { Some(on_state(doc, widget).unwrap_or_else(|| b"Yes".to_vec())) };
            let off = || Object::Name(b"Off".to_vec());
            for w in widgets {
                if on_state(doc, w).is_none() {
                    check_look(doc, w)?;
                }
                // 라디오 단추는 같은 무리에서 고른 하나만 켠다
                let on = state.clone().filter(|s| w == widget || on_state(doc, w).as_ref() == Some(s));
                doc.get_dictionary_mut(w)?.set("AS", on.map_or_else(off, Object::Name));
            }
            doc.get_dictionary_mut(field)?.set("V", state.map_or_else(off, Object::Name));
        }
        b"Tx" | b"Ch" => {
            let options = array(doc, inherited(doc, widget, b"Opt").as_ref());
            // 목록은 [저장 값, 보이는 글] 짝일 수 있다. 화면은 보이는 글로 고르므로 저장 값으로 바꿔 적는다.
            let export = options.iter().find_map(|o| {
                let pair = doc.dereference(o).ok()?.1.as_array().ok()?;
                (lopdf::decode_text_string(pair.get(1)?).ok()? == value).then(|| pair[0].clone())
            });
            let d = doc.get_dictionary_mut(field)?;
            d.set("V", export.unwrap_or_else(|| font::text(value)));
            d.remove(b"RV");
            d.remove(b"I");
            for w in widgets {
                text_look(doc, fonts, w, value, flags)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn on_state(doc: &Document, widget: ObjectId) -> Option<Vec<u8>> {
    let normal = dict(doc, dict(doc, doc.get_dictionary(widget).ok()?.get(b"AP").ok())?.get(b"N").ok())?;
    normal.iter().map(|(k, _)| k).find(|k| k.as_slice() != b"Off").cloned()
}

/// 위젯의 크기와 방향, 바탕 · 테두리를 그리는 명령
fn frame(doc: &Document, w: ObjectId) -> Result<(f32, f32, [f32; 6], String), Error> {
    let d = doc.get_dictionary(w)?;
    let r: Vec<f32> = array(doc, d.get(b"Rect").ok()).iter().filter_map(|o| doc.dereference(o).ok()?.1.as_float().ok()).collect();
    let [a, b, c, e] = r[..] else { return Err(Error::Pdf("widget rect".into())) };
    let mk = dict(doc, d.get(b"MK").ok()).unwrap_or_default();
    let (w, h, m) = upright([a.min(c), b.min(e), a.max(c), b.max(e)], int(doc, mk.get(b"R").ok()).unwrap_or(0));
    let color = |key: &[u8], ops: [&str; 3]| -> Option<String> {
        let v: Vec<f32> = array(doc, mk.get(key).ok()).iter().filter_map(|o| o.as_float().ok()).collect();
        let op = match v.len() {
            1 => ops[0],
            3 => ops[1],
            4 => ops[2],
            _ => return None,
        };
        Some(format!("{} {op}", v.iter().map(ToString::to_string).collect::<Vec<_>>().join(" ")))
    };
    let mut s = String::new();
    if let Some(c) = color(b"BG", ["g", "rg", "k"]) {
        s.push_str(&format!("q {c} 0 0 {w} {h} re f Q "));
    }
    if let Some(c) = color(b"BC", ["G", "RG", "K"]) {
        s.push_str(&format!("q {c} 1 w 0.5 0.5 {} {} re S Q ", w - 1.0, h - 1.0));
    }
    Ok((w, h, m, s))
}

fn check_look(doc: &mut Document, w: ObjectId) -> Result<(), Error> {
    let (bw, bh, m, back) = frame(doc, w)?;
    let s = bw.min(bh);
    let (x, y) = ((bw - s) / 2.0, (bh - s) / 2.0);
    let at = |px: f32, py: f32| format!("{} {}", x + s * px, y + s * py);
    let mark = format!("{back}q 0 G {} w 1 J 1 j {} m {} l {} l S Q", s * 0.11, at(0.22, 0.52), at(0.42, 0.28), at(0.8, 0.74));
    let yes = form_xobject(doc, bw, bh, m, dictionary! {}, mark);
    let off = form_xobject(doc, bw, bh, m, dictionary! {}, back);
    doc.get_dictionary_mut(w)?.set("AP", dictionary! { "N" => dictionary! { "Yes" => yes, "Off" => off } });
    Ok(())
}

/// DA 의 글자 크기와 색 명령. 크기 0 은 '칸에 맞게'.
fn default_look(da: &str) -> (f32, String) {
    let t: Vec<&str> = da.split_whitespace().collect();
    let num = |i: usize| t.get(i).and_then(|s| s.parse::<f32>().ok()).filter(|v| v.is_finite());
    let size = t.iter().position(|s| *s == "Tf").and_then(|i| num(i.checked_sub(1)?)).unwrap_or(0.0).abs();
    let color = [("g", 1), ("rg", 3), ("k", 4)].into_iter().find_map(|(op, n)| {
        let i = t.iter().rposition(|s| *s == op)?;
        let v: Vec<String> = (i.checked_sub(n)?..i).map(|i| num(i).map(|v| v.to_string())).collect::<Option<_>>()?;
        Some(format!("{} {op}", v.join(" ")))
    });
    (size, color.unwrap_or_else(|| "0 g".into()))
}

fn text_look(doc: &mut Document, fonts: &mut FontBook, w: ObjectId, value: &str, flags: i64) -> Result<(), Error> {
    let (bw, bh, m, back) = frame(doc, w)?;
    let da = inherited(doc, w, b"DA")
        .or_else(|| dict(doc, doc.catalog().ok()?.get(b"AcroForm").ok())?.get(b"DA").ok().cloned())
        .and_then(|o| o.as_str().ok().map(|s| String::from_utf8_lossy(s).into_owned()))
        .unwrap_or_default();
    let (size, color) = default_look(&da);
    let multi = flags & MULTILINE != 0;
    let pad = 2.0;
    let mut size = if size > 0.0 { size } else if multi { 12.0f32.min(bh * 0.7) } else { 12.0f32.min(bh / LINE) }.max(1.0);
    let mut used = dictionary! {};
    let mut body = format!("BT {color} ");
    let comb = int(doc, inherited(doc, w, b"MaxLen").as_ref()).filter(|n| flags & COMB != 0 && *n > 0);

    if let Some(n) = comb {
        let cell = bw / n as f32;
        for (i, c) in value.chars().take(n as usize).enumerate() {
            let run = fonts.encode(doc, &Style::default(), c.encode_utf8(&mut [0; 4]))?;
            let x = cell * (i as f32 + 0.5) - run.width * size / 2.0;
            let y = (bh - (run.ascent + run.descent) * size) / 2.0 + run.descent * size;
            body.push_str(&format!("1 0 0 1 {x} {y} Tm {}", run.show(&mut used, size)));
        }
    } else {
        let width = (bw - 2.0 * pad).max(1.0);
        let rows = if multi { wrap(doc, fonts, value, width / size)? } else { vec![value.replace(['\r', '\n'], " ")] };
        if !multi {
            // 한 줄 칸은 넘치지 않게 글자를 줄인다
            let natural = fonts.encode(doc, &Style::default(), &rows[0])?.width * size;
            size *= (width / natural.max(width)).max(0.4);
        }
        let align = int(doc, inherited(doc, w, b"Q").as_ref()).unwrap_or(0);
        for (i, row) in rows.iter().enumerate() {
            let run = fonts.encode(doc, &Style::default(), row)?;
            let x = match align {
                1 => (bw - run.width * size) / 2.0,
                2 => bw - pad - run.width * size,
                _ => pad,
            };
            let y = if multi {
                bh - pad - (i as f32 * LINE + run.ascent) * size
            } else {
                (bh - (run.ascent + run.descent) * size) / 2.0 + run.descent * size
            };
            body.push_str(&format!("1 0 0 1 {x} {y} Tm {}", run.show(&mut used, size)));
        }
    }
    let content = format!("{back}/Tx BMC q 1 1 {} {} re W n {body}ET Q EMC", bw - 2.0, bh - 2.0);
    let ap = form_xobject(doc, bw, bh, m, dictionary! { "Font" => used }, content);
    doc.get_dictionary_mut(w)?.set("AP", dictionary! { "N" => ap });
    Ok(())
}

/// 칸 너비(글자 크기의 배수)에 맞춰 줄을 나눈다. 낱말 사이에서 나누고, 낱말이 칸보다 길면 글자에서 나눈다.
fn wrap(doc: &mut Document, fonts: &mut FontBook, text: &str, width: f32) -> Result<Vec<String>, Error> {
    let mut out = Vec::new();
    for para in text.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        let mut row = String::new();
        for word in para.split_inclusive(' ') {
            let longer = format!("{row}{word}");
            if fonts.encode(doc, &Style::default(), longer.trim_end())?.width <= width {
                row = longer;
                continue;
            }
            if !row.is_empty() {
                out.push(std::mem::take(&mut row));
            }
            for c in word.chars() {
                row.push(c);
                if row.chars().count() > 1 && fonts.encode(doc, &Style::default(), row.trim_end())?.width > width {
                    row.pop();
                    out.push(std::mem::take(&mut row));
                    row.push(c);
                }
            }
        }
        out.push(row);
    }
    Ok(out)
}
