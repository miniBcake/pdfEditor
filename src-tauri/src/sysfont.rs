//! 이 PC 에 깔린 글꼴 찾기 (윈도우 DirectWrite). 파일 경로가 아니라 글꼴 이름만 주고받는다.

use std::path::PathBuf;
use std::sync::OnceLock;

use ttf_parser::{Permissions, Tag, fvar, os2};

pub struct Family {
    /// 목록에 보이는 이름 (한글 이름이 있으면 한글). 화면의 font-family 로도 쓴다.
    pub name: String,
    /// PDF 에 적는 이름 (영문이 있으면 영문, 띄어쓰기 없이)
    pub latin: String,
    /// 이름들을 견주기 좋게 다듬은 것
    keys: Vec<String>,
}

/// 문서에 넣을 수 있는 글꼴들. 처음 한 번만 읽는다.
pub fn families() -> &'static [Family] {
    static ALL: OnceLock<Vec<Family>> = OnceLock::new();
    ALL.get_or_init(|| imp::list().unwrap_or_default())
}

/// 글꼴 파일과 그 안의 순서 (.ttc 는 여러 글꼴이 한 파일)
pub fn file(name: &str, bold: bool) -> Option<(PathBuf, u32)> {
    imp::file(name, bold)
}

/// PDF 에 적힌 글꼴 이름('ABCDEF+NanumGothic-Bold') 과 같은 글꼴이 깔려 있으면 그 글꼴
pub fn same_as(pdf_name: &str) -> Option<&'static Family> {
    let name = key(pdf_name.split_once('+').filter(|(tag, _)| tag.len() == 6).map_or(pdf_name, |(_, n)| n));
    let mut short = name.as_str();
    for tail in ["mt", "italic", "oblique", "bold", "regular", "ps"] {
        short = short.strip_suffix(tail).unwrap_or(short);
    }
    // PDF 기본 글꼴은 윈도우에 없고, 글자 폭이 같은 짝이 있다
    let short = match short {
        "helvetica" => "arial",
        "times" | "timesroman" => "timesnewroman",
        "courier" => "couriernew",
        s => s,
    };
    families().iter().find(|f| f.keys.contains(&name)).or_else(|| families().iter().find(|f| f.keys.iter().any(|k| k == short)))
}

fn key(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// 글꼴 만든 이가 '고칠 수 있는 문서에 일부만 넣기' 를 허락했는지
pub fn embeddable(os2: &os2::Table) -> bool {
    matches!(os2.permissions(), Some(Permissions::Installable | Permissions::Editable)) && os2.is_subsetting_allowed()
}

/// 굵기를 바꿀 수 있는 글꼴은 기본 굵기로만 넣을 수 있다. 기본이 '얇게' 인 것은 화면과 달라지므로 뺀다.
/// ponytail: 굵기를 골라 넣으려면 subsetter 의 variable-fonts 기능을 켠다.
fn plain_weight(fvar: &[u8]) -> bool {
    fvar::Table::parse(fvar).is_none_or(|t| t.axes.into_iter().all(|a| a.tag != Tag::from_bytes(b"wght") || (350.0..=450.0).contains(&a.def_value)))
}

#[cfg(windows)]
mod imp {
    use std::path::PathBuf;

    use ttf_parser::os2;
    use windows::Win32::Graphics::DirectWrite::{
        DWRITE_FACTORY_TYPE_SHARED, DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_WEIGHT_BOLD, DWRITE_FONT_WEIGHT_NORMAL,
        DWriteCreateFactory, IDWriteFactory, IDWriteFontCollection, IDWriteFontFace, IDWriteFontFamily, IDWriteLocalFontFileLoader, IDWriteLocalizedStrings,
    };
    use windows::core::{BOOL, Error, HSTRING, Interface, Result, w};

    use super::{Family, embeddable, key, plain_weight};

    fn installed() -> Result<IDWriteFontCollection> {
        // SAFETY: 이 파일의 호출은 모두 DirectWrite 가 준 객체에, 살아 있는 버퍼를 넘겨 부른다.
        unsafe {
            let factory: IDWriteFactory = DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?;
            let mut all = None;
            factory.GetSystemFontCollection(&mut all, false)?;
            all.ok_or_else(Error::empty)
        }
    }

    pub fn list() -> Result<Vec<Family>> {
        let all = installed()?;
        let mut out: Vec<Family> = (0..unsafe { all.GetFontFamilyCount() }).filter_map(|i| family(&unsafe { all.GetFontFamily(i) }.ok()?)).collect();
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    fn family(f: &IDWriteFontFamily) -> Option<Family> {
        unsafe {
            let font = f.GetFirstMatchingFont(DWRITE_FONT_WEIGHT_NORMAL, DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL).ok()?;
            if font.IsSymbolFont().as_bool() || !usable(&font.CreateFontFace().ok()?) {
                return None;
            }
            let names = f.GetFamilyNames().ok()?;
            let all: Vec<String> = (0..names.GetCount()).filter_map(|i| string(&names, i)).collect();
            let latin = local(&names, w!("en-us")).or_else(|| all.first().cloned())?;
            Some(Family {
                name: local(&names, w!("ko-kr")).unwrap_or_else(|| latin.clone()),
                latin: latin.replace(' ', ""),
                keys: all.iter().map(|n| key(n)).collect(),
            })
        }
    }

    pub fn file(name: &str, bold: bool) -> Option<(PathBuf, u32)> {
        let weight = if bold { DWRITE_FONT_WEIGHT_BOLD } else { DWRITE_FONT_WEIGHT_NORMAL };
        unsafe {
            let all = installed().ok()?;
            let (mut at, mut found) = (0, BOOL(0));
            all.FindFamilyName(&HSTRING::from(name), &mut at, &mut found).ok()?;
            if !found.as_bool() {
                return None;
            }
            let font = all.GetFontFamily(at).ok()?.GetFirstMatchingFont(weight, DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL).ok()?;
            let face = font.CreateFontFace().ok()?;
            Some((path(&face)?, face.GetIndex()))
        }
    }

    unsafe fn usable(face: &IDWriteFontFace) -> bool {
        unsafe {
            table(face, b"OS/2", |d| os2::Table::parse(d).is_some_and(|t| embeddable(&t))).unwrap_or(false)
                && table(face, b"fvar", plain_weight).unwrap_or(true)
                && (table(face, b"glyf", |_| ()).is_some() || table(face, b"CFF ", |_| ()).is_some())
                && path(face).is_some()
        }
    }

    unsafe fn table<T>(face: &IDWriteFontFace, tag: &[u8; 4], read: impl FnOnce(&[u8]) -> T) -> Option<T> {
        unsafe {
            let (mut data, mut size, mut lock, mut exists) = (std::ptr::null_mut(), 0, std::ptr::null_mut(), BOOL(0));
            face.TryGetFontTable(u32::from_le_bytes(*tag), &mut data, &mut size, &mut lock, &mut exists).ok()?;
            let out = (exists.as_bool() && !data.is_null()).then(|| read(std::slice::from_raw_parts(data.cast::<u8>(), size as usize)));
            if exists.as_bool() {
                face.ReleaseFontTable(lock);
            }
            out
        }
    }

    unsafe fn path(face: &IDWriteFontFace) -> Option<PathBuf> {
        unsafe {
            let mut count = 1;
            let mut file = None;
            face.GetFiles(&mut count, Some(&mut file)).ok()?;
            let file = file?;
            let (mut id, mut len) = (std::ptr::null_mut(), 0);
            file.GetReferenceKey(&mut id, &mut len).ok()?;
            // 내려받아야 쓰는 클라우드 글꼴은 파일이 없어 여기서 걸러진다
            let loader: IDWriteLocalFontFileLoader = file.GetLoader().ok()?.cast().ok()?;
            let mut buf = vec![0u16; loader.GetFilePathLengthFromKey(id, len).ok()? as usize + 1];
            loader.GetFilePathFromKey(id, len, &mut buf).ok()?;
            buf.pop();
            Some(String::from_utf16(&buf).ok()?.into())
        }
    }

    unsafe fn string(names: &IDWriteLocalizedStrings, i: u32) -> Option<String> {
        unsafe {
            let mut buf = vec![0u16; names.GetStringLength(i).ok()? as usize + 1];
            names.GetString(i, &mut buf).ok()?;
            buf.pop();
            String::from_utf16(&buf).ok()
        }
    }

    unsafe fn local(names: &IDWriteLocalizedStrings, locale: windows::core::PCWSTR) -> Option<String> {
        unsafe {
            let (mut i, mut found) = (0, BOOL(0));
            names.FindLocaleName(locale, &mut i, &mut found).ok()?;
            found.as_bool().then(|| string(names, i)).flatten()
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn list() -> Option<Vec<super::Family>> {
        None
    }
    pub fn file(_: &str, _: bool) -> Option<(std::path::PathBuf, u32)> {
        None
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn finds_installed_fonts() {
        let all = families();
        let malgun = all.iter().find(|f| f.latin == "MalgunGothic").expect("맑은 고딕");
        assert_eq!(malgun.name, "맑은 고딕");
        assert!(!all.iter().any(|f| f.latin == "Wingdings"), "기호 글꼴은 뺀다");
        // 한글 이름 · 영문 이름 어느 쪽으로도 같은 파일을 찾는다
        let path = file("맑은 고딕", false).unwrap();
        assert_eq!(path, file("Malgun Gothic", false).unwrap());
        assert_ne!(path, file("맑은 고딕", true).unwrap(), "굵은 글꼴은 다른 파일");
        assert!(file("없는 글꼴 이름", false).is_none());
        for (pdf, want) in [("ABCDEF+MalgunGothicBold", "MalgunGothic"), ("ArialMT", "Arial"), ("TimesNewRomanPS-BoldMT", "TimesNewRoman"), ("Arial,Bold", "Arial"), ("Helvetica-Oblique", "Arial"), ("Times-Roman", "TimesNewRoman"), ("Courier-Bold", "CourierNew")] {
            assert_eq!(same_as(pdf).map(|f| f.latin.as_str()), Some(want), "{pdf}");
        }
        assert!(same_as("NoSuchFont").is_none());
    }
}
