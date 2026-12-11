//! 압축 저장: 페이지 크기에 비해 지나치게 큰 사진을 줄이고 JPEG 로 다시 굽는다. 작아지지 않는 그림은 건드리지 않는다.

use std::io::Cursor;
use std::sync::atomic::{AtomicUsize, Ordering};

use image::{DynamicImage, GrayImage, ImageFormat, ImageReader, RgbImage, codecs::jpeg::JpegEncoder, imageops::FilterType};
use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

use crate::assemble::{Shrink, array, int};

/// 이보다 작은 그림은 줄여 봐야 이득이 없다
const MIN_BYTES: usize = 20_000;
/// 압축을 풀었을 때 이 픽셀 수를 넘는 그림은 건드리지 않는다 (작은 파일로 메모리를 다 쓰게 하는 PDF 막기)
const MAX_PIXELS: i64 = 100_000_000;

pub fn images(doc: &mut Document, how: Shrink) {
    let (dpi, quality) = match how {
        Shrink::Lossless => return,
        Shrink::Normal => (150.0, 75),
        Shrink::Small => (100.0, 55),
    };
    // 그림은 쪽보다 크게 놓이는 일이 드물므로, 가장 큰 쪽을 채웠을 때의 픽셀 수를 넘는 만큼만 줄인다
    // ponytail: 작게 놓인 큰 사진은 덜 줄어든다. 더 줄이려면 그림마다 놓인 크기를 재야 한다.
    let long_side = doc
        .page_iter()
        .filter_map(|p| {
            let b: Vec<f32> = array(doc, doc.get_dictionary(p).ok()?.get(b"MediaBox").ok()).iter().filter_map(|o| o.as_float().ok()).collect();
            (b.len() == 4).then(|| (b[2] - b[0]).abs().max((b[3] - b[1]).abs()))
        })
        .fold(0.0f32, f32::max);
    let cap = ((long_side / 72.0 * dpi) as u32).max(200);

    let ids: Vec<ObjectId> = doc.objects.keys().copied().collect();
    let shared: &Document = doc;
    // 사진을 풀고 굽는 일이 거의 전부라 코어를 나눠 쓴다. 한꺼번에 푸는 장수는 메모리 때문에 6장까지.
    let next = AtomicUsize::new(0);
    let work = || {
        let mut out = Vec::new();
        while let Some(&id) = ids.get(next.fetch_add(1, Ordering::Relaxed)) {
            let new = shared.get_object(id).ok().and_then(|o| o.as_stream().ok()).and_then(|s| smaller(shared, s, cap, quality));
            out.extend(new.map(|s| (id, s)));
        }
        out
    };
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get()).min(6);
    let done: Vec<(ObjectId, Stream)> = std::thread::scope(|t| {
        let all: Vec<_> = (0..cores).map(|_| t.spawn(&work)).collect();
        // 한 갈래가 실패해도 나머지는 쓴다: 줄이지 못한 그림은 원래대로 남는다
        all.into_iter().filter_map(|h| h.join().ok()).flatten().collect()
    });
    doc.objects.extend(done.into_iter().map(|(id, s)| (id, s.into())));
}

fn smaller(doc: &Document, s: &Stream, cap: u32, quality: u8) -> Option<Stream> {
    let d = &s.dict;
    let name = |key: &[u8]| d.get(key).ok().and_then(|o| doc.dereference(o).ok()).and_then(|(_, o)| o.as_name().ok());
    if name(b"Subtype") != Some(b"Image") || s.content.len() < MIN_BYTES || d.has(b"Mask") || d.has(b"Decode") || d.has(b"ImageMask") {
        return None;
    }
    let (w, h) = (int(doc, d.get(b"Width").ok())?, int(doc, d.get(b"Height").ok())?);
    if w <= 0 || h <= 0 || w.checked_mul(h)? > MAX_PIXELS || int(doc, d.get(b"BitsPerComponent").ok())? != 8 {
        return None;
    }
    let channels = channels(doc, d)?;
    let img = match s.filters().ok()?.as_slice() {
        [b"DCTDecode"] => {
            let mut r = ImageReader::with_format(Cursor::new(&s.content), ImageFormat::Jpeg);
            r.limits(image::Limits::default());
            r.decode().ok()?
        }
        [b"FlateDecode"] => {
            let size = usize::try_from(w * h).ok()? * channels;
            let mut px = s.decompressed_content_with_limit(size + usize::try_from(h).ok()? + 1024).ok()?;
            if px.len() < size {
                return None;
            }
            px.truncate(size);
            let (w, h) = (w as u32, h as u32);
            if channels == 1 { DynamicImage::ImageLuma8(GrayImage::from_raw(w, h, px)?) } else { DynamicImage::ImageRgb8(RgbImage::from_raw(w, h, px)?) }
        }
        _ => return None,
    };
    // 색 성분 수가 적힌 것과 다르면 (CMYK JPEG 등) 색이 틀어지므로 둔다
    if usize::from(img.color().channel_count()) != channels {
        return None;
    }
    let img = if img.width().max(img.height()) > cap { img.resize(cap, cap, FilterType::Triangle) } else { img };
    let mut jpeg = Vec::new();
    img.write_with_encoder(JpegEncoder::new_with_quality(&mut jpeg, quality)).ok()?;
    if jpeg.len() >= s.content.len() * 9 / 10 {
        return None;
    }
    let mut dict = d.clone();
    dict.remove(b"DecodeParms");
    dict.set("Filter", "DCTDecode");
    dict.set("Width", i64::from(img.width()));
    dict.set("Height", i64::from(img.height()));
    Some(Stream::new(dict, jpeg).with_compression(false))
}

/// 다시 구워도 색이 그대로인 색 공간만: 회색 1, RGB 3
fn channels(doc: &Document, d: &Dictionary) -> Option<usize> {
    let (_, cs) = doc.dereference(d.get(b"ColorSpace").ok()?).ok()?;
    match cs {
        Object::Name(n) if n == b"DeviceRGB" => Some(3),
        Object::Name(n) if n == b"DeviceGray" => Some(1),
        Object::Array(a) if a.first()?.as_name().ok()? == b"ICCBased" => {
            let (_, icc) = doc.dereference(a.get(1)?).ok()?;
            match int(doc, icc.as_stream().ok()?.dict.get(b"N").ok())? {
                1 => Some(1),
                3 => Some(3),
                _ => None,
            }
        }
        _ => None,
    }
}
