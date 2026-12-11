//! 새로 쓴 글자(글상자 · 양식 · 글자 고치기)의 글꼴. 윈도우에 깔린 글꼴에서 쓴 글자만 골라 넣는다.
//! 글꼴을 통째로 넣으면 한 파일에 13MB 가 붙고, 설치 파일에 글꼴을 따로 담으면 프로그램이 그만큼 무거워진다.

use std::collections::BTreeMap;
use std::path::PathBuf;

use lopdf::{Dictionary, Document, Object, ObjectId, Stream, StringFormat, dictionary};
use subsetter::GlyphRemapper;

use crate::engine::Error;
use crate::sysfont;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Style {
    pub serif: bool,
    pub bold: bool,
    /// 고른 글꼴. 없거나 이 PC 에 없으면 기본 글꼴
    pub family: Option<String>,
}

impl Style {
    /// 원래 글꼴이 이 PC 에 있으면 그 글꼴, 없으면 이름에서 비슷한 모양을 고른다
    pub fn like(font_name: &str) -> Self {
        let n = font_name.to_lowercase();
        let has = |words: &[&str]| words.iter().any(|w| n.contains(w));
        Style {
            serif: has(&["batang", "바탕", "myungjo", "myeongjo", "명조", "times", "serif", "georgia", "cambria", "garamond", "궁서"])
                && !has(&["sans"]),
            bold: has(&["bold", "black", "heavy", "굵은"]),
            family: sysfont::same_as(font_name).map(|f| f.name.clone()),
        }
    }

    pub fn family(name: Option<&str>) -> Self {
        Style { family: name.filter(|n| !n.is_empty()).map(Into::into), ..Self::default() }
    }

    fn files(&self) -> &'static [&'static str] {
        match (self.serif, self.bold) {
            (true, _) => &["batang.ttc", "times.ttf", "malgun.ttf"],
            (false, true) => &["malgunbd.ttf", "arialbd.ttf"],
            (false, false) => &["malgun.ttf", "arial.ttf", "segoeui.ttf"],
        }
    }
}

struct Face {
    data: Vec<u8>,
    /// 글꼴 묶음(.ttc) 안의 순서
    index: u32,
    name: String,
    /// 곡선이 CFF 방식 (.otf)
    cff: bool,
    id: ObjectId,
    remap: GlyphRemapper,
    /// 새 글리프 번호 → (글자, 폭 1/1000em)
    used: BTreeMap<u16, (char, f32)>,
    ascent: f32,
    descent: f32,
}

/// 파일 하나를 저장하는 동안 쓴 글꼴들. 다 쓴 뒤 [`FontBook::finish`] 로 글꼴을 문서에 넣는다.
#[derive(Default)]
pub struct FontBook {
    faces: Vec<(Style, Face)>,
}

/// PDF 에 쓸 글자열 하나. 고른 글꼴에 없는 글자는 기본 글꼴로 쓰므로 여러 도막일 수 있다.
pub struct Run {
    /// (글꼴, `<...> Tj` 에 들어갈 16진수)
    parts: Vec<(ObjectId, String)>,
    /// 1em 을 1 로 본 폭
    pub width: f32,
    pub ascent: f32,
    /// 양수 (기준선 아래로 내려가는 길이)
    pub descent: f32,
}

impl Run {
    /// 글자를 그리는 명령. 쓰는 글꼴을 자원 사전 `fonts` 에 (이미 있는 이름과 겹치지 않게) 올린다.
    pub fn show(&self, fonts: &mut Dictionary, size: f32) -> String {
        let mut s = String::new();
        for (id, hex) in &self.parts {
            let had = fonts.iter().find(|(_, v)| v.as_reference().ok() == Some(*id)).map(|(k, _)| String::from_utf8_lossy(k).into_owned());
            let name = had.unwrap_or_else(|| {
                let free = (0..).map(|i| format!("Kive{i}")).find(|k| !fonts.has(k.as_bytes())).unwrap_or_default();
                fonts.set(free.clone(), *id);
                free
            });
            s.push_str(&format!("/{name} {size} Tf <{hex}> Tj "));
        }
        s
    }
}

impl FontBook {
    fn slot(&mut self, doc: &mut Document, style: &Style) -> Result<usize, Error> {
        if let Some(i) = self.faces.iter().position(|(s, _)| s == style) {
            return Ok(i);
        }
        let face = load(doc, style)?;
        self.faces.push((style.clone(), face));
        Ok(self.faces.len() - 1)
    }

    pub fn encode(&mut self, doc: &mut Document, style: &Style, text: &str) -> Result<Run, Error> {
        let text: Vec<char> = text.chars().filter(|c| !c.is_control()).collect();
        let main = self.slot(doc, style)?;
        let mut glyphs: Vec<(u16, f32, usize)> = self.faces[main].1.look_up(&text)?.into_iter().map(|(g, w)| (g, w, main)).collect();
        // Arial 에 한글을 쓴 것처럼 글꼴에 없는 글자만 기본 글꼴로 (화면과 같은 규칙)
        if style.family.is_some() && glyphs.iter().any(|g| g.0 == 0) {
            let spare = self.slot(doc, &Style { family: None, ..style.clone() })?;
            for (g, s) in glyphs.iter_mut().zip(self.faces[spare].1.look_up(&text)?) {
                if g.0 == 0 && s.0 != 0 {
                    *g = (s.0, s.1, spare);
                }
            }
        }
        let (mut parts, mut width) = (Vec::<(ObjectId, String)>::new(), 0.0);
        for (c, (gid, w, at)) in text.into_iter().zip(glyphs) {
            let f = &mut self.faces[at].1;
            let new = f.remap.remap(gid);
            f.used.entry(new).or_insert((c, w * 1000.0));
            if parts.last().is_none_or(|(id, _)| *id != f.id) {
                parts.push((f.id, String::new()));
            }
            if let Some((_, hex)) = parts.last_mut() {
                hex.push_str(&format!("{new:04X}"));
            }
            width += w;
        }
        let f = &self.faces[main].1;
        Ok(Run { parts, width, ascent: f.ascent, descent: f.descent })
    }

    pub fn finish(self, doc: &mut Document) -> Result<(), Error> {
        for (style, f) in self.faces {
            // 자리만 재고 쓰지 않은 글꼴은 넣지 않는다
            if f.used.is_empty() {
                continue;
            }
            let mut sub = subsetter::subset(&f.data, f.index, &f.remap).map_err(|e| Error::Pdf(format!("font subset: {e:?}")))?;
            let name = Object::Name(f.name.into_bytes());
            let file = if f.cff {
                // PDF 에는 글꼴 파일에서 곡선 표만 꺼내 넣는다
                let raw = ttf_parser::RawFace::parse(&sub, 0).map_err(|e| Error::Pdf(format!("font: {e}")))?;
                sub = raw.table(ttf_parser::Tag::from_bytes(b"CFF ")).ok_or(Error::Internal)?.to_vec();
                doc.add_object(Stream::new(dictionary! { "Subtype" => "CIDFontType0C" }, sub))
            } else {
                doc.add_object(Stream::new(dictionary! { "Length1" => sub.len() as i64 }, sub))
            };
            let descriptor = doc.add_object(dictionary! {
                "Type" => "FontDescriptor", "FontName" => name.clone(), "Flags" => 4,
                "FontBBox" => vec![0.into(), real(-f.descent * 1000.0), 1000.into(), real(f.ascent * 1000.0)],
                "ItalicAngle" => 0, "Ascent" => real(f.ascent * 1000.0), "Descent" => real(-f.descent * 1000.0),
                "CapHeight" => 700, "StemV" => if style.bold { 140 } else { 80 }, if f.cff { "FontFile3" } else { "FontFile2" } => file,
            });
            let widths: Vec<Object> = f
                .used
                .iter()
                .flat_map(|(cid, (_, w))| [Object::Integer(i64::from(*cid)), vec![real(*w)].into()])
                .collect();
            let mut cid_font = dictionary! {
                "Type" => "Font", "Subtype" => if f.cff { "CIDFontType0" } else { "CIDFontType2" }, "BaseFont" => name.clone(),
                "CIDSystemInfo" => dictionary! { "Registry" => Object::string_literal("Adobe"), "Ordering" => Object::string_literal("Identity"), "Supplement" => 0 },
                "FontDescriptor" => descriptor, "W" => widths,
            };
            if !f.cff {
                cid_font.set("CIDToGIDMap", "Identity");
            }
            let cid_font = doc.add_object(cid_font);
            let to_unicode = doc.add_object(Stream::new(dictionary! {}, cmap(&f.used)));
            doc.objects.insert(
                f.id,
                dictionary! {
                    "Type" => "Font", "Subtype" => "Type0", "BaseFont" => name, "Encoding" => "Identity-H",
                    "DescendantFonts" => vec![cid_font.into()], "ToUnicode" => to_unicode,
                }
                .into(),
            );
        }
        Ok(())
    }
}

fn load(doc: &mut Document, style: &Style) -> Result<Face, Error> {
    let dir = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into())).join("Fonts");
    let picked = style.family.as_deref().and_then(|n| sysfont::file(n, style.bold)).into_iter();
    let basic = style.files().iter().map(|n| (dir.join(n), 0));
    for ((path, index), chosen) in picked.map(|f| (f, true)).chain(basic.map(|f| (f, false))) {
        let Ok(data) = std::fs::read(path) else { continue };
        let Ok(face) = ttf_parser::Face::parse(&data, index) else { continue };
        let t = face.tables();
        // 문서에 넣는 것을 막아 둔 글꼴은 쓰지 않는다
        let Some(os2) = t.os2.filter(sysfont::embeddable) else { continue };
        let cff = t.cff.is_some();
        if t.glyf.is_none() && !cff {
            continue;
        }
        let upem = f32::from(face.units_per_em());
        // 화면(DirectWrite)이 줄 높이를 재는 값과 같은 것을 써야 저장한 글이 위아래로 밀리지 않는다
        let (up, down) = if os2.use_typographic_metrics() {
            (os2.typographic_ascender(), os2.typographic_descender())
        } else {
            (os2.windows_ascender(), os2.windows_descender())
        };
        let family = style.family.as_deref().filter(|_| chosen).and_then(|n| sysfont::families().iter().find(|f| f.name == n));
        let name = family.map_or(if style.serif { "Serif" } else { "Sans" }, |f| &f.latin);
        return Ok(Face {
            name: format!("KIVEAA+{name}{}", if style.bold { "Bold" } else { "" }),
            id: doc.new_object_id(),
            remap: GlyphRemapper::new(),
            used: BTreeMap::new(),
            ascent: f32::from(up) / upem,
            descent: -f32::from(down) / upem,
            index,
            cff,
            data,
        });
    }
    Err(Error::Io("no usable system font".into()))
}

impl Face {
    /// 글자마다 (글리프 번호, 폭). 글꼴에 없는 글자는 0번.
    fn look_up(&self, text: &[char]) -> Result<Vec<(u16, f32)>, Error> {
        let face = ttf_parser::Face::parse(&self.data, self.index).map_err(|e| Error::Pdf(format!("font: {e}")))?;
        let upem = f32::from(face.units_per_em());
        Ok(text
            .iter()
            .map(|c| {
                let g = face.glyph_index(*c).unwrap_or_default();
                (g.0, f32::from(face.glyph_hor_advance(g).unwrap_or(0)) / upem)
            })
            .collect())
    }
}

/// 글리프 번호 → 글자. 이게 있어야 저장한 파일에서 글자를 찾고 복사할 수 있다.
fn cmap(used: &BTreeMap<u16, (char, f32)>) -> Vec<u8> {
    let mut s = String::from(
        "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n\
         /CMapName /Adobe-Identity-UCS def /CMapType 2 def 1 begincodespacerange <0000> <FFFF> endcodespacerange\n",
    );
    let all: Vec<_> = used.iter().collect();
    for chunk in all.chunks(100) {
        s.push_str(&format!("{} beginbfchar\n", chunk.len()));
        for (cid, (c, _)) in chunk {
            let utf16: String = c.encode_utf16(&mut [0; 2]).iter().map(|u| format!("{u:04X}")).collect();
            s.push_str(&format!("<{cid:04X}> <{utf16}>\n"));
        }
        s.push_str("endbfchar\n");
    }
    s.push_str("endcmap CMapName currentdict /CMap defineresource pop end end");
    s.into_bytes()
}

/// 소수 셋째 자리까지만 적는다 (자릿수가 길면 파일만 커진다)
pub fn real(v: f32) -> Object {
    Object::Real((f64::from(v) * 1000.0).round() / 1000.0)
}

/// 화면에 보이는 글: 영문이면 그대로, 아니면 UTF-16
pub fn text(s: &str) -> Object {
    let bytes: Vec<u8> = if s.is_ascii() {
        return Object::String(s.into(), StringFormat::Literal);
    } else {
        [0xFE, 0xFF].into_iter().chain(s.encode_utf16().flat_map(u16::to_be_bytes)).collect()
    };
    Object::String(bytes, StringFormat::Hexadecimal)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// 깔린 글꼴을 모두 한 번씩 넣어 본다: 종류(TrueType · CFF · 묶음)마다 실패 없이 줄어들어야 한다
    #[test]
    fn every_listed_font_embeds() {
        let mut doc = Document::with_version("1.7");
        let (mut cff, mut big) = (0, Vec::new());
        for f in sysfont::families() {
            let mut book = FontBook::default();
            let run = book.encode(&mut doc, &Style::family(Some(&f.name)), "Ab 가").unwrap();
            assert!(run.width > 0.0 && run.ascent > 0.0 && run.descent >= 0.0, "{}", f.name);
            assert!(book.faces[0].1.name.ends_with(&f.latin), "{}: 다른 글꼴로 바뀜", f.name);
            cff += usize::from(book.faces[0].1.cff);
            let before = doc.max_id;
            book.finish(&mut doc).unwrap_or_else(|e| panic!("{}: {e}", f.name));
            let size = doc.objects.range((before, 0)..).filter_map(|(_, o)| o.as_stream().ok()).map(|s| s.content.len()).max().unwrap_or(0);
            if size > 200_000 {
                big.push((f.name.as_str(), size));
            }
        }
        println!("글꼴 {}개, CFF {cff}개", sysfont::families().len());
        assert!(big.is_empty(), "쓴 글자만 넣어야 한다: {big:?}");
    }
}
