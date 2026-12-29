use std::io::Cursor;

use calamine::Reader;
use serde_json::Value;

use super::error::{BackendError, BackendResult};

pub const MAX_BYTES: usize = 25 * 1024 * 1024;
const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;
const MAX_ARCHIVE_BYTES: u64 = 128 * 1024 * 1024;

fn invalid(message: impl Into<String>) -> BackendError {
    BackendError::validation(message, Value::Null)
}

fn limit_archive(bytes: &[u8]) -> BackendResult<()> {
    if !bytes.starts_with(b"PK") {
        return Ok(());
    }
    let archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| invalid("Office 文档压缩包无效"))?;
    let expanded = archive.decompressed_size().ok_or_else(|| invalid("无法确定 Office 文档的解压大小"))?;
    if archive.len() > 5000 || expanded > MAX_ARCHIVE_BYTES as u128 {
        return Err(invalid("Office 文档解压后超出处理上限"));
    }
    Ok(())
}

fn append_text(output: &mut String, text: &str) -> BackendResult<()> {
    if output.len().saturating_add(text.len()) >= MAX_TEXT_BYTES {
        return Err(invalid("文档正文超过 2 MB"));
    }
    output.push_str(text);
    output.push('\n');
    Ok(())
}

fn word_text(blocks: &[rust_docx::DocumentBlock], output: &mut String) -> BackendResult<()> {
    for block in blocks {
        if block.children.is_empty() {
            if !block.content.trim().is_empty() && block.r#type != rust_docx::BlockType::Figure {
                append_text(output, &block.content)?;
            }
        } else {
            word_text(&block.children, output)?;
        }
    }
    Ok(())
}

fn slide_text(blocks: &[rust_pptx::PresentationBlock], output: &mut String) -> BackendResult<()> {
    for block in blocks {
        if block.children.is_empty() {
            if !block.content.trim().is_empty() && block.r#type != "figure" {
                append_text(output, &block.content)?;
            }
        } else {
            slide_text(&block.children, output)?;
        }
    }
    Ok(())
}

pub fn extract(bytes: &[u8], extension: &str) -> BackendResult<String> {
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err(invalid("请选择非空且不超过 25 MB 的文档"));
    }
    limit_archive(bytes)?;
    let mut output = String::new();
    match extension {
        "doc" | "docx" => {
            let document = rust_docx::parse_document_blocks(bytes).map_err(invalid)?;
            word_text(&document.blocks, &mut output)?;
        }
        "xls" | "xlsx" => {
            let mut workbook = calamine::open_workbook_auto_from_rs(Cursor::new(bytes))
                .map_err(|error| invalid(format!("无法读取 Excel：{error}")))?;
            for name in workbook.sheet_names() {
                let sheet = workbook.worksheet_range(&name)
                    .map_err(|error| invalid(format!("无法读取工作表：{error}")))?;
                if sheet.is_empty() {
                    continue;
                }
                append_text(&mut output, &name)?;
                for row in sheet.rows() {
                    if row.iter().any(|cell| !matches!(cell, calamine::Data::Empty)) {
                        let line = row.iter().map(ToString::to_string).collect::<Vec<_>>().join("\t");
                        append_text(&mut output, line.trim_end())?;
                    }
                }
            }
        }
        "ppt" | "pptx" => {
            let limits = rust_pptx::ParseLimits { max_input_bytes: MAX_BYTES, ..rust_pptx::ParseLimits::server() };
            let presentation = rust_pptx::parse_presentation(bytes, &limits).map_err(|error| invalid(error.to_string()))?;
            let document = rust_pptx::extract_presentation_blocks(&presentation, &Default::default()).map_err(invalid)?;
            slide_text(&document.blocks, &mut output)?;
        }
        "pdf" => {
            let document = lopdf::Document::load_mem(bytes).map_err(|error| invalid(format!("无法读取 PDF：{error}")))?;
            if document.is_encrypted() {
                return Err(invalid("请先解除 PDF 密码保护"));
            }
            let pages = document.get_pages();
            if pages.len() > 1000 {
                return Err(invalid("PDF 超过 1000 页"));
            }
            for page in pages.keys() {
                let text = document.extract_text_with_limit(&[*page], 16 * 1024 * 1024)
                    .map_err(|error| invalid(format!("无法提取 PDF 第 {page} 页：{error}")))?;
                if !text.trim().is_empty() {
                    append_text(&mut output, text.trim())?;
                }
            }
        }
        "rtf" => {
            let source = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
            let start = source.iter().position(|byte| !byte.is_ascii_whitespace()).unwrap_or(source.len());
            if !source[start..].starts_with(b"{\\rtf") {
                return Err(invalid("RTF 文件格式无效"));
            }
            let document = rtf_parser_tt::RtfDocument::from_bytes(&source[start..])
                .map_err(|error| invalid(format!("无法读取 RTF：{error}")))?;
            output = document.get_text();
        }
        _ => return Err(invalid("不支持该文档格式")),
    }
    if output.trim().is_empty() {
        return Err(invalid(if extension == "pdf" { "PDF 没有可提取的文字，扫描件需先进行 OCR" } else { "文档中没有可提取的文字" }));
    }
    if output.len() > MAX_TEXT_BYTES {
        return Err(invalid("文档正文超过 2 MB"));
    }
    Ok(output.replace('\0', "").trim().to_owned())
}
