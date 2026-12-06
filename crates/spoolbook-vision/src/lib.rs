//! Reads what's on a label from a photo: barcodes and QR codes, and the
//! printed text (a maker's SKU, serial number, color, temperatures). On macOS
//! this is Apple's Vision framework, the reader behind Live Text; elsewhere
//! Windows uses ZXing for codes and Windows.Media.Ocr for text, and Linux
//! reads codes only.

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct Code {
    pub text: String,
    /// Vision's symbology name, e.g. "VNBarcodeSymbologyCode128".
    pub format: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Reading {
    pub codes: Vec<Code>,
    /// Lines of printed text, top to bottom as Vision found them.
    pub lines: Vec<String>,
}

/// Whether this computer can read printed text, not just codes.
pub const READS_TEXT: bool = cfg!(any(target_os = "macos", windows));

/// Barcodes with ZXing (the pure-Rust port), and on Windows the text with
/// Windows' own reader (Windows.Media.Ocr, the one behind Snipping Tool's
/// text actions). Linux reads codes only for now.
#[cfg(not(target_os = "macos"))]
pub fn read_image(image: &[u8]) -> Result<Reading, String> {
    use rxing::{BarcodeFormat, DecodeHints};
    let img = image::load_from_memory(image).map_err(|e| format!("The photo couldn't be read: {e}"))?.to_luma8();
    let (w, h) = img.dimensions();
    let mut hints = DecodeHints {
        TryHarder: Some(true),
        PossibleFormats: Some(
            [BarcodeFormat::EAN_13, BarcodeFormat::EAN_8, BarcodeFormat::UPC_A, BarcodeFormat::UPC_E, BarcodeFormat::CODE_128, BarcodeFormat::QR_CODE, BarcodeFormat::DATA_MATRIX].into_iter().collect(),
        ),
        ..Default::default()
    };
    let mut out = Reading::default();
    if let Ok(found) = rxing::helpers::detect_multiple_in_luma_with_hints(img.into_raw(), w, h, &mut hints) {
        for r in found {
            let code = Code { text: r.getText().to_string(), format: format!("{:?}", r.getBarcodeFormat()) };
            if !out.codes.iter().any(|c| c.text == code.text) {
                out.codes.push(code);
            }
        }
    }
    #[cfg(windows)]
    {
        out.lines = windows_ocr(image).unwrap_or_default();
    }
    Ok(out)
}

#[cfg(windows)]
fn windows_ocr(image: &[u8]) -> windows::core::Result<Vec<String>> {
    use windows::Graphics::Imaging::BitmapDecoder;
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
    let stream = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&stream)?;
    writer.WriteBytes(image)?;
    writer.StoreAsync()?.join()?;
    writer.FlushAsync()?.join()?;
    writer.DetachStream()?;
    stream.Seek(0)?;
    let bitmap = BitmapDecoder::CreateAsync(&stream)?.join()?.GetSoftwareBitmapAsync()?.join()?;
    let engine = OcrEngine::TryCreateFromUserProfileLanguages()?;
    let result = engine.RecognizeAsync(&bitmap)?.join()?;
    let mut lines = Vec::new();
    for line in result.Lines()? {
        lines.push(line.Text()?.to_string());
    }
    Ok(lines)
}

#[cfg(target_os = "macos")]
pub fn read_image(image: &[u8]) -> Result<Reading, String> {
    use objc2::rc::Retained;
    use objc2::AnyThread;
    use objc2_foundation::{NSArray, NSData, NSDictionary};
    use objc2_vision::{VNDetectBarcodesRequest, VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel};

    objc2::rc::autoreleasepool(|_| unsafe {
        let data = NSData::with_bytes(image);
        let handler = VNImageRequestHandler::initWithData_options(VNImageRequestHandler::alloc(), &data, &NSDictionary::new());
        let barcodes = VNDetectBarcodesRequest::new();
        let text = VNRecognizeTextRequest::new();
        text.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
        // Product codes aren't words: don't "correct" AHPLCY-107.
        text.setUsesLanguageCorrection(false);
        let b: Retained<VNRequest> = Retained::into_super(Retained::into_super(barcodes.clone()));
        let t: Retained<VNRequest> = Retained::into_super(Retained::into_super(text.clone()));
        let requests = NSArray::from_retained_slice(&[b, t]);
        handler.performRequests_error(&requests).map_err(|e| format!("The photo couldn't be read: {}", e.localizedDescription()))?;

        let mut out = Reading::default();
        if let Some(found) = barcodes.results() {
            for o in found.iter() {
                if let Some(s) = o.payloadStringValue() {
                    let code = Code { text: s.to_string(), format: o.symbology().to_string() };
                    if !out.codes.iter().any(|c| c.text == code.text) {
                        out.codes.push(code);
                    }
                }
            }
        }
        if let Some(found) = text.results() {
            for o in found.iter() {
                if let Some(best) = o.topCandidates(1).firstObject() {
                    out.lines.push(best.string().to_string());
                }
            }
        }
        Ok(out)
    })
}
