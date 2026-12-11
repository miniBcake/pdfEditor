//! 저장: 원본 PDF 의 구조(양식 · 링크 · 제목 · 첨부)를 살린 채 쪽을 골라 새 파일을 만든다.
//! PDFium 을 쓰지 않으므로 PDF 엔진 스레드 밖에서 돌아간다 (저장하는 동안에도 화면이 멈추지 않는다).

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use lopdf::encryption::crypt_filters::{Aes256CryptFilter, CryptFilter};
use lopdf::{Dictionary, Document, LoadOptions, Object, ObjectId, Permissions, dictionary};
use serde::{Deserialize, Serialize};

use crate::engine::{Bookmark, Error, PageKey};
use crate::font::{self, FontBook};
use crate::marks::{self, FieldValue, Item};

/// 엔진이 들고 있던 원본 하나
pub struct Source {
    pub id: u64,
    pub bytes: Vec<u8>,
    pub password: Option<String>,
    /// PDFium 이 센 쪽 수. 두 라이브러리가 다르게 읽는 망가진 파일에서 엉뚱한 쪽을 저장하지 않도록 맞춰 본다.
    pub pages: usize,
}

/// 저장할 쪽 하나: 보이는 내용 + 화면에서 덧붙인 것
#[derive(Debug, Clone, Deserialize)]
pub struct PageSpec {
    #[serde(flatten)]
    pub key: PageKey,
    /// 글자 · 그림을 고친 쪽이면, 링크 · 주석 · 양식을 가져올 원래 쪽 (원본 번호, 쪽 번호)
    #[serde(default)]
    pub from: Option<(u64, i32)>,
    /// 지운 주석 (원래 쪽의 /Annots 안 위치)
    #[serde(default)]
    pub drop: Vec<usize>,
    #[serde(default)]
    pub items: Vec<Item>,
    #[serde(default)]
    pub fields: Vec<FieldValue>,
}

impl PageSpec {
    pub fn origin(&self) -> (u64, i32) {
        self.from.unwrap_or((self.key.src, self.key.index))
    }
}

impl From<PageKey> for PageSpec {
    fn from(key: PageKey) -> Self {
        PageSpec { key, from: None, drop: vec![], items: vec![], fields: vec![] }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Lock {
    /// 원본에 걸려 있던 암호 · 제한을 그대로
    #[default]
    Keep,
    /// 암호 없애기. 쓰기 제한이 있는 문서면 거절한다.
    None,
    /// 프로그램 안에서만 쓰는 임시 문서
    #[serde(skip)]
    Plain,
    Set(String),
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Shrink {
    #[default]
    Lossless,
    Normal,
    Small,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SaveOptions {
    pub outline: Vec<Bookmark>,
    pub lock: Lock,
    pub shrink: Shrink,
    /// 일부만 떼어 내는 저장(추출 · 분할): 문서 전체에 딸린 첨부 파일은 넣지 않는다
    pub part: bool,
}

/// 한 원본에서 읽은 것
struct Loaded {
    pages: Vec<ObjectId>,
    catalog: Dictionary,
}

pub fn assemble(mut sources: Vec<Source>, pages: &[PageSpec], opts: &SaveOptions) -> Result<Vec<u8>, Error> {
    // 먼저 연 문서가 바탕: 제목 · 첨부 · 보기 설정은 바탕 문서의 것을 쓴다
    let base_id = pages.iter().map(|p| p.origin().0).min().ok_or(Error::Empty)?;
    sources.sort_by_key(|s| (s.id != base_id, s.id));

    let mut doc = Document::with_version("1.7");
    let mut loaded: HashMap<u64, Loaded> = HashMap::new();
    let mut keep: Option<(String, Permissions)> = None;
    for s in sources {
        let load = LoadOptions { password: s.password.clone(), ..Default::default() };
        let mut d = Document::load_mem_with_options(&s.bytes, load)?;
        drop(s.bytes);
        if d.is_encrypted() {
            return Err(Error::NeedPassword);
        }
        if let (None, Some(state)) = (&keep, &d.encryption_state) {
            keep = Some((s.password.unwrap_or_default(), state.permissions()));
        }
        shift(&mut d, doc.max_id)?;
        let page_ids: Vec<ObjectId> = d.get_pages().into_values().collect();
        if page_ids.len() != s.pages {
            return Err(Error::Invalid(format!("page count {} != {}", page_ids.len(), s.pages)));
        }
        let catalog = d.catalog()?.clone();
        if s.id == base_id {
            doc.trailer = Dictionary::new();
            for key in [&b"Root"[..], b"Info", b"ID"] {
                if let Ok(v) = d.trailer.get(key) {
                    doc.trailer.set(key, v.clone());
                }
            }
            doc.version = d.version.clone().max("1.7".into());
        }
        doc.max_id = doc.max_id.max(d.max_id);
        doc.objects.append(&mut d.objects);
        loaded.insert(s.id, Loaded { pages: page_ids, catalog });
    }

    let base_pages = loaded[&base_id].pages.clone();
    let at = |src: u64, index: i32| -> Result<ObjectId, Error> {
        let l = loaded.get(&src).ok_or(Error::Internal)?;
        l.pages.get(usize::try_from(index).map_err(|_| Error::Internal)?).copied().ok_or(Error::Internal)
    };

    // 쪽 나무를 새로 짠다. 상위에서 물려받던 값은 쪽에 직접 적는다.
    let root = doc.new_object_id();
    let mut kept: Vec<ObjectId> = Vec::with_capacity(pages.len());
    let mut used = HashSet::new();
    for spec in pages {
        let (src, index) = spec.origin();
        let origin = at(src, index)?;
        let mut page = doc.get_dictionary(origin)?.clone();
        for key in [&b"Resources"[..], b"MediaBox", b"CropBox", b"Rotate"] {
            if !page.has(key) {
                if let Some(v) = inherited(&doc, origin, key) {
                    page.set(key, v);
                }
            }
        }
        if spec.from.is_some() {
            let body = at(spec.key.src, spec.key.index)?;
            for key in [&b"Contents"[..], b"Resources"] {
                match inherited(&doc, body, key) {
                    Some(v) => page.set(key, v),
                    None => drop(page.remove(key)),
                }
            }
            page.remove(b"Thumb");
        }
        let turned = int(&doc, page.get(b"Rotate").ok()).unwrap_or(0) + i64::from(spec.key.rot);
        page.set("Rotate", turned.rem_euclid(360));
        page.set("Parent", root);
        // 글 흐름(Article) 고리는 빠진 쪽의 내용을 붙들고 있으므로 뺀다
        page.remove(b"B");
        // 같은 쪽을 두 번 쓰면 두 번째부터는 새 번호로
        let id = if used.insert(origin) { origin } else { doc.new_object_id() };
        doc.objects.insert(id, page.into());
        kept.push(id);
    }

    // 빠진 쪽은 통째로 지운다. 링크 · 양식이 가리키고 있어도 지운 내용이 파일에 남지 않게.
    let mut gone = Vec::new();
    for l in loaded.values() {
        gone.extend(l.pages.iter().filter(|id| !used.contains(id)));
    }
    for id in gone {
        for annot in refs(&doc, doc.get_dictionary(id).ok().and_then(|p| p.get(b"Annots").ok())) {
            doc.objects.remove(&annot);
        }
        doc.objects.remove(&id);
    }

    let mut catalog = loaded[&base_id].catalog.clone();
    let mut form = merge_forms(&mut doc, base_id, &loaded, pages);

    // 덧붙인 것: 양식 값 → 주석 지우기 → 새 주석 순서 (앞의 둘은 원래 /Annots 위치로 가리킨다)
    let mut fonts = FontBook::default();
    for (id, spec) in kept.iter().zip(pages) {
        marks::fill_fields(&mut doc, &mut fonts, *id, &spec.fields)?;
        drop_annots(&mut doc, *id, &spec.drop)?;
        marks::add_items(&mut doc, &mut fonts, *id, spec.key.rot, &spec.items, &mut form)?;
    }
    fonts.finish(&mut doc)?;

    if let Some(mut f) = form.take() {
        let fields = f.get(b"Fields").and_then(|o| doc.dereference(o)).and_then(|(_, o)| o.as_array()).cloned().unwrap_or_default();
        let fields = prune_fields(&mut doc, fields, 0);
        if fields.is_empty() {
            catalog.remove(b"AcroForm");
        } else {
            f.set("Fields", fields);
            // XFA 가 남아 있으면 어떤 뷰어는 우리가 채운 값 대신 옛 값을 보여 준다
            f.remove(b"XFA");
            let id = doc.add_object(f);
            catalog.set("AcroForm", id);
        }
    }

    let count = kept.len() as i64;
    let kids: Vec<Object> = kept.iter().map(|id| (*id).into()).collect();
    doc.objects.insert(root, dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }.into());
    catalog.set("Type", "Catalog");
    catalog.set("Pages", root);
    catalog.remove(b"Outlines");
    catalog.remove(b"Threads");
    let same = kept == base_pages;
    if !same {
        catalog.remove(b"PageLabels");
    }
    if !base_pages.iter().all(|p| used.contains(p)) || pages.iter().any(|p| p.from.is_some()) {
        // 문서 구조 정보에는 빠진 쪽 · 고치기 전의 글이 그대로 들어 있을 수 있다
        catalog.remove(b"StructTreeRoot");
        catalog.remove(b"MarkInfo");
    }
    if opts.part {
        catalog.remove(b"AF");
        catalog.remove(b"Collection");
        if let Some(mut names) = catalog.get(b"Names").ok().and_then(|o| doc.dereference(o).ok()).and_then(|(_, o)| o.as_dict().ok()).cloned() {
            names.remove(b"EmbeddedFiles");
            catalog.set("Names", names);
        }
    }
    if !opts.outline.is_empty() {
        let id = write_outline(&mut doc, &opts.outline, &kept)?;
        catalog.set("Outlines", id);
    }
    let root_id = doc.add_object(catalog);
    doc.trailer.set("Root", root_id);

    if opts.shrink != Shrink::Lossless {
        crate::shrink::images(&mut doc, opts.shrink);
    }
    doc.prune_objects();
    doc.compress();

    let mut out = Vec::new();
    let lock = match &opts.lock {
        Lock::Plain => None,
        // 암호만 새로 걸거나 없애서 원래 걸려 있던 편집 · 인쇄 제한을 벗겨 내지는 못하게 한다
        Lock::None if keep.as_ref().is_some_and(|(_, p)| !p.contains(Permissions::all())) => return Err(Error::Restricted),
        Lock::None => None,
        Lock::Set(pw) => Some((pw.clone(), keep.map_or(Permissions::all(), |(_, p)| p))),
        Lock::Keep => keep,
    };
    match lock {
        Some((pw, permissions)) => {
            encrypt(&mut doc, &pw, permissions)?;
            doc.save_to(&mut out)?;
        }
        None => doc.save_modern(&mut out)?,
    }
    Ok(out)
}

/// 여러 문서를 한 문서로 합칠 수 있게 객체 번호를 모두 `by` 만큼 민다
fn shift(doc: &mut Document, by: u32) -> Result<(), Error> {
    if by == 0 {
        return Ok(());
    }
    let max = doc.objects.keys().map(|id| id.0).max().unwrap_or(0).max(doc.max_id);
    max.checked_add(by).ok_or_else(|| Error::Pdf("too many objects".into()))?;
    fn walk(o: &mut Object, by: u32) {
        match o {
            Object::Reference(id) => id.0 = id.0.saturating_add(by),
            Object::Array(a) => a.iter_mut().for_each(|o| walk(o, by)),
            Object::Dictionary(d) => d.iter_mut().for_each(|(_, o)| walk(o, by)),
            Object::Stream(s) => s.dict.iter_mut().for_each(|(_, o)| walk(o, by)),
            _ => {}
        }
    }
    doc.objects = std::mem::take(&mut doc.objects)
        .into_iter()
        .map(|((id, generation), mut o)| {
            walk(&mut o, by);
            ((id + by, generation), o)
        })
        .collect();
    doc.trailer.iter_mut().for_each(|(_, o)| walk(o, by));
    doc.max_id = max + by;
    Ok(())
}

/// 쪽에 없으면 상위 /Pages 에서 물려받는 값
pub fn inherited(doc: &Document, mut id: ObjectId, key: &[u8]) -> Option<Object> {
    for _ in 0..64 {
        let d = doc.get_dictionary(id).ok()?;
        if let Ok(v) = d.get(key) {
            return Some(v.clone());
        }
        id = d.get(b"Parent").and_then(Object::as_reference).ok()?;
    }
    None
}

pub fn int(doc: &Document, o: Option<&Object>) -> Option<i64> {
    let (_, o) = doc.dereference(o?).ok()?;
    o.as_i64().ok().or_else(|| o.as_float().ok().map(|f| f as i64))
}

pub fn array(doc: &Document, o: Option<&Object>) -> Vec<Object> {
    o.and_then(|o| doc.dereference(o).ok()).and_then(|(_, o)| o.as_array().ok()).cloned().unwrap_or_default()
}

fn refs(doc: &Document, o: Option<&Object>) -> Vec<ObjectId> {
    array(doc, o).iter().filter_map(|o| o.as_reference().ok()).collect()
}

/// 고른 주석을 지운다 (딸린 팝업까지). 이미 없어진 것을 가리키는 자리도 치운다.
fn drop_annots(doc: &mut Document, page: ObjectId, drop: &[usize]) -> Result<(), Error> {
    let annots = array(doc, doc.get_dictionary(page)?.get(b"Annots").ok());
    if annots.is_empty() {
        return Ok(());
    }
    for id in drop.iter().filter_map(|i| annots.get(*i)?.as_reference().ok()) {
        if let Some(Ok(popup)) = doc.get_dictionary(id).ok().and_then(|d| d.get(b"Popup").ok()).map(Object::as_reference) {
            doc.objects.remove(&popup);
        }
        doc.objects.remove(&id);
    }
    let left: Vec<Object> = annots
        .into_iter()
        .enumerate()
        .filter(|(i, o)| !drop.contains(i) && o.as_reference().map_or(true, |id| doc.has_object(id)))
        .map(|(_, o)| o)
        .collect();
    doc.get_dictionary_mut(page)?.set("Annots", left);
    Ok(())
}

/// 쓰는 원본들의 양식을 하나로. 바탕이 아닌 문서의 칸 이름이 겹치면 뒤에 번호를 붙인다 (같은 이름이면 값이 함께 바뀌므로).
fn merge_forms(doc: &mut Document, base: u64, loaded: &HashMap<u64, Loaded>, pages: &[PageSpec]) -> Option<Dictionary> {
    let mut srcs: Vec<u64> = pages.iter().map(|p| p.origin().0).collect();
    srcs.sort_unstable();
    srcs.dedup();
    srcs.retain(|s| *s != base);
    srcs.insert(0, base);
    let mut out: Option<Dictionary> = None;
    let mut names = HashSet::new();
    for src in srcs {
        let Some(mut form) = dict(doc, loaded[&src].catalog.get(b"AcroForm").ok()) else { continue };
        let fields = array(doc, form.get(b"Fields").ok());
        for id in fields.iter().filter_map(|o| o.as_reference().ok()) {
            let Ok(d) = doc.get_dictionary_mut(id) else { continue };
            let Some(name) = d.get(b"T").ok().and_then(|o| lopdf::decode_text_string(o).ok()) else { continue };
            let mut unique = name.clone();
            let mut n = 2;
            while !names.insert(unique.clone()) && out.is_some() {
                unique = format!("{name}_{n}");
                n += 1;
            }
            if unique != name {
                d.set("T", font::text(&unique));
            }
        }
        match &mut out {
            None => {
                form.set("Fields", fields);
                out = Some(form);
            }
            Some(o) => {
                let mut all = array(doc, o.get(b"Fields").ok());
                all.extend(fields);
                o.set("Fields", all);
                // 칸 모양이 이름으로 부르는 글꼴도 옮긴다
                let (mut dr, add) = (dict(doc, o.get(b"DR").ok()).unwrap_or_default(), dict(doc, form.get(b"DR").ok()).unwrap_or_default());
                let mut fonts = dict(doc, dr.get(b"Font").ok()).unwrap_or_default();
                for (k, v) in dict(doc, add.get(b"Font").ok()).unwrap_or_default().iter() {
                    if !fonts.has(k) {
                        fonts.set(k.clone(), v.clone());
                    }
                }
                dr.set("Font", fonts);
                o.set("DR", dr);
            }
        }
    }
    out
}

pub fn dict(doc: &Document, o: Option<&Object>) -> Option<Dictionary> {
    doc.dereference(o?).ok()?.1.as_dict().ok().cloned()
}

/// 빠진 쪽에만 있던 양식 칸을 걷어 낸다 (칸에 적힌 값도 함께 사라지게)
fn prune_fields(doc: &mut Document, fields: Vec<Object>, depth: usize) -> Vec<Object> {
    if depth > 32 {
        return fields;
    }
    let mut out = Vec::new();
    for f in fields {
        let Ok(id) = f.as_reference() else { continue };
        let Ok(d) = doc.get_dictionary(id) else { continue };
        if d.has(b"Kids") {
            let kids = array(doc, d.get(b"Kids").ok());
            let left = prune_fields(doc, kids, depth + 1);
            if left.is_empty() {
                doc.objects.remove(&id);
                continue;
            }
            if let Ok(d) = doc.get_dictionary_mut(id) {
                d.set("Kids", left);
            }
        }
        out.push(f);
    }
    out
}

fn write_outline(doc: &mut Document, outline: &[Bookmark], pages: &[ObjectId]) -> Result<ObjectId, Error> {
    let root = doc.new_object_id();
    let (first, last) = write_bookmarks(doc, outline, root, pages).ok_or(Error::Internal)?;
    let count = outline.len() as i64;
    doc.objects.insert(root, dictionary! { "Type" => "Outlines", "First" => first, "Last" => last, "Count" => count }.into());
    Ok(root)
}

/// 한 단계의 항목들을 쓰고 (첫째, 마지막) 번호를 돌려준다. 하위 항목은 접힌 채로 둔다 (Count 음수).
fn write_bookmarks(doc: &mut Document, items: &[Bookmark], parent: ObjectId, pages: &[ObjectId]) -> Option<(ObjectId, ObjectId)> {
    let ids: Vec<ObjectId> = items.iter().map(|_| doc.new_object_id()).collect();
    for (i, item) in items.iter().enumerate() {
        let mut d = dictionary! { "Title" => font::text(&item.title), "Parent" => parent };
        if i > 0 {
            d.set("Prev", ids[i - 1]);
        }
        if let Some(next) = ids.get(i + 1) {
            d.set("Next", *next);
        }
        if let Some(page) = item.index.and_then(|x| pages.get(x as usize)) {
            d.set("Dest", vec![Object::Reference(*page), "Fit".into()]);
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

/// AES-256 (PDF 2.0 방식). 쓰기 제한이 있던 문서는 소유자 암호를 아무도 모르는 값으로 걸어 제한을 지킨다.
fn encrypt(doc: &mut Document, password: &str, permissions: Permissions) -> Result<(), Error> {
    let mut key = [0u8; 32];
    let mut owner = [0u8; 32];
    for buf in [&mut key, &mut owner] {
        getrandom::fill(buf).map_err(|e| Error::Pdf(e.to_string()))?;
    }
    let owner: String = owner.iter().map(|b| format!("{b:02x}")).collect();
    let filter: Arc<dyn CryptFilter> = Arc::new(Aes256CryptFilter);
    let state = lopdf::EncryptionState::try_from(lopdf::EncryptionVersion::V5 {
        encrypt_metadata: true,
        crypt_filters: BTreeMap::from([(b"StdCF".to_vec(), filter)]),
        file_encryption_key: &key,
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        owner_password: if permissions.contains(Permissions::all()) { password } else { &owner },
        user_password: password,
        permissions,
    })?;
    doc.encrypt(&state)?;
    Ok(())
}
