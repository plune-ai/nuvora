use ammonia::{Builder, UrlRelative};
use std::{borrow::Cow, sync::LazyLock};

/// Make a message body safe to hand to the interface: no scripts, forms, frames, event
/// handlers or `javascript:` links. Layout markup and inline styles stay, because mail depends
/// on them. Remote images stay as addresses; the reading pane decides whether to load them.
///
/// This is one of two layers. The reading pane also renders the result in a sandboxed frame
/// with its own content policy.
pub fn sanitize_html(html: &str) -> String {
    POLICY.clean(html).to_string()
}

static POLICY: LazyLock<Builder<'static>> = LazyLock::new(|| {
    let mut policy = Builder::default();
    policy
        .add_tags(["center", "font", "style"])
        .rm_clean_content_tags(["style"])
        .add_generic_attributes([
            "align", "bgcolor", "border", "class", "dir", "height", "style", "valign", "width",
        ])
        .add_tag_attributes("font", ["color", "face", "size"])
        .add_tag_attributes("table", ["background", "cellpadding", "cellspacing"])
        .add_tag_attributes("td", ["background", "nowrap"])
        .url_schemes(["cid", "data", "http", "https", "mailto", "tel"].into())
        // A relative address has no meaning in mail and would resolve against the app itself.
        .url_relative(UrlRelative::Deny)
        .link_rel(Some("noopener noreferrer nofollow"))
        .attribute_filter(|element, attribute, value| {
            let value_is = |prefix: &str| {
                value
                    .trim_start()
                    .get(..prefix.len())
                    .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
            };
            // `data:` only as a picture. A `data:` link opens a page the sender controls.
            let picture = element == "img"
                && attribute == "src"
                && value_is("data:image/")
                && !value_is("data:image/svg");
            (!value_is("data:") || picture).then_some(Cow::Borrowed(value))
        });
    policy
});

#[cfg(test)]
mod tests {
    use super::sanitize_html;

    #[test]
    fn removes_everything_that_can_act() {
        for hostile in [
            "<script>steal()</script>",
            "<img src=x onerror=steal()>",
            "<svg onload=steal()><script>steal()</script></svg>",
            "<a href=\" JaVaScRiPt:steal()\">x</a>",
            "<a href=\"data:text/html,<script>steal()</script>\">x</a>",
            "<img src=\"data:image/svg+xml,<svg onload=steal()>\">",
            "<iframe srcdoc=\"<script>steal()</script>\"></iframe>",
            "<form action=\"https://evil.test/steal()\"><input name=p></form>",
            "<meta http-equiv=refresh content=\"0;url=https://evil.test/steal()\">",
            "<base href=\"https://evil.test/steal()\">",
            "<object data=\"https://evil.test/steal()\"></object>",
            "<style></style><script>steal()</script>",
            "<style><!--</style><img src=x onerror=steal()>--></style>",
            "<math><mtext><style><img src=x onerror=steal()></style></mtext></math>",
        ] {
            let clean = sanitize_html(hostile);
            let shown = clean.to_lowercase();
            for bad in [
                "<script",
                "onerror",
                "onload",
                "javascript:",
                "srcdoc",
                "evil.test",
            ] {
                assert!(!shown.contains(bad), "{hostile} -> {clean}");
            }
        }
    }

    #[test]
    fn keeps_layout_links_and_picture_addresses() {
        let html = "<table width=\"600\" bgcolor=\"#fff\"><tbody><tr><td style=\"color:red\">\
            <img src=\"https://t.example.test/o.gif\" width=\"1\" height=\"1\">\
            <img src=\"data:image/png;base64,iVBORw==\">\
            <a href=\"https://example.test/a?b=1\">Go</a></td></tr></tbody></table>";
        let clean = sanitize_html(html);
        for kept in [
            "width=\"600\"",
            "color:red",
            "https://t.example.test/o.gif",
            "width=\"1\"",
            "data:image/png;base64,iVBORw==",
            "href=\"https://example.test/a?b=1\"",
        ] {
            assert!(clean.contains(kept), "{kept} is missing: {clean}");
        }
    }
}
