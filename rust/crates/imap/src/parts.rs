//! Attachments found in a BODYSTRUCTURE, without downloading the message.

use async_imap::imap_proto::{BodyContentCommon, BodyContentSinglePart, BodyStructure};
use nuvora_core::AttachmentPart;
use std::borrow::Cow;

type Params<'a> = Option<Vec<(Cow<'a, str>, Cow<'a, str>)>>;

pub(crate) fn attachments(root: &BodyStructure<'_>) -> Vec<AttachmentPart> {
    let mut found = Vec::new();
    match root {
        BodyStructure::Multipart { bodies, .. } => walk_all(bodies, "", &mut found),
        single => walk(single, "1", &mut found),
    }
    found
}

fn walk_all(bodies: &[BodyStructure<'_>], prefix: &str, found: &mut Vec<AttachmentPart>) {
    for (index, body) in bodies.iter().enumerate() {
        walk(body, &format!("{prefix}{}", index + 1), found);
    }
}

fn walk(node: &BodyStructure<'_>, path: &str, found: &mut Vec<AttachmentPart>) {
    match node {
        BodyStructure::Multipart { bodies, .. } => walk_all(bodies, &format!("{path}."), found),
        BodyStructure::Basic { common, other, .. }
        | BodyStructure::Text { common, other, .. }
        | BodyStructure::Message { common, other, .. } => {
            found.extend(leaf(common, other, path));
        }
    }
}

fn leaf(
    common: &BodyContentCommon<'_>,
    other: &BodyContentSinglePart<'_>,
    path: &str,
) -> Option<AttachmentPart> {
    let disposition = common.disposition.as_ref();
    let kind = disposition.map(|value| value.ty.to_ascii_lowercase());
    let filename = disposition
        .and_then(|value| param(&value.params, "filename"))
        .or_else(|| param(&common.ty.params, "name"));
    let content_id = other
        .id
        .as_deref()
        .map(|id| id.trim_matches(['<', '>']).to_owned());
    let inline = kind.as_deref() == Some("inline");
    // Some programs send a file as inline too. Only a picture can be a part of the text by its name.
    let within = inline && (content_id.is_some() || common.ty.ty.eq_ignore_ascii_case("image"));
    let attached = kind.as_deref() == Some("attachment") || (!within && filename.is_some());
    if !attached && filename.is_none() && !(inline && content_id.is_some()) {
        return None;
    }
    Some(AttachmentPart {
        filename,
        mime_type: Some(format!("{}/{}", common.ty.ty, common.ty.subtype).to_ascii_lowercase()),
        size: Some(i64::from(other.octets)),
        content_id,
        part_id: Some(path.to_owned()),
        inline: !attached,
    })
}

/// A parameter value, decoding both `=?charset?…?=` and the RFC 2231 `name*` form.
fn param(params: &Params<'_>, name: &str) -> Option<String> {
    let params = params.as_ref()?;
    let find = |wanted: &str| {
        params
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(wanted))
            .map(|(_, value)| value.as_ref())
    };
    let header = match (find(&format!("{name}*")), find(name)) {
        (Some(extended), _) => format!("filename*={extended}"),
        (None, Some(plain)) => {
            let escaped = plain.replace('\\', "\\\\").replace('"', "\\\"");
            format!("filename=\"{escaped}\"")
        }
        (None, None) => return None,
    };
    nuvora_mime::attachment_name(&header)
}
