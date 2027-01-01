use ammonia::{Builder, UrlRelative};
use nuvora_core::view::Trackers;
use std::{
    borrow::Cow,
    io::{self, Read},
    sync::LazyLock,
    time::{Duration, Instant},
};

/// Make a message body safe to hand to the interface: no scripts, forms, frames, event
/// handlers or `javascript:` links. Layout markup and inline styles stay, because mail depends
/// on them. Remote images stay as addresses; the reading pane decides whether to load them.
///
/// This is one of two layers. The reading pane also renders the result in a sandboxed frame
/// with its own content policy.
///
/// Empty when the body takes longer than [`PATIENCE`]: then the text of the message is shown.
pub fn sanitize_html(html: &str) -> String {
    clean_within(PATIENCE, html)
}

fn clean_within(patience: Duration, html: &str) -> String {
    let body = Hurried {
        rest: html.as_bytes(),
        until: Instant::now() + patience,
    };
    let clean = POLICY.clean_from_reader(body);
    clean.map(|clean| clean.to_string()).unwrap_or_default()
}

/// A usual body needs milliseconds, and one of several megabytes a second or two. Some hundred
/// kilobytes of tags that are never closed would keep the computer busy for minutes and fill its
/// memory.
const PATIENCE: Duration = Duration::from_secs(5);

/// A body that fails to be read on when its time is over.
struct Hurried<'a> {
    rest: &'a [u8],
    until: Instant,
}

impl Read for Hurried<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if Instant::now() > self.until {
            return Err(io::ErrorKind::TimedOut.into());
        }
        // One short tag can stand for thousands of elements, so the parser gets few at a time.
        let few = buffer.len().min(64);
        self.rest.read(&mut buffer[..few])
    }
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

/// Whether sanitized HTML shows a picture. One whose address was refused stays as an empty tag.
pub fn has_picture(clean: &str) -> bool {
    clean.match_indices("<img ").any(|(at, tag)| {
        attributes(&clean[at + tag.len()..]).any(|(name, value)| name == "src" && !value.is_empty())
    })
}

/// Companies that tell senders about opened mail. Their pictures count at any size.
const TRACKER_HOSTS: [&str; 9] = [
    "activehosted.com",
    "awstrack.me",
    "hubspotemail.net",
    "list-manage.com",
    "mailersend.net",
    "mailgun.net",
    "mandrillapp.com",
    "mcot.net",
    "sendgrid.net",
];

/// Remote pictures in sanitized HTML that a person cannot see, or that come from a company
/// that counts opened mail. It decides only what the reading pane says: remote pictures are
/// blocked either way.
pub fn trackers(clean: &str) -> Trackers {
    let mut found = Trackers::default();
    for (at, tag) in clean.match_indices("<img ") {
        let (mut hidden, mut host) = (false, None);
        for (name, value) in attributes(&clean[at + tag.len()..]) {
            match name {
                "src" => host = remote_host(value),
                "width" | "height" => hidden |= tiny(value),
                "style" => hidden |= value.split(';').any(hides),
                _ => {}
            }
        }
        let known = |host: &str| {
            TRACKER_HOSTS.iter().any(|known| {
                let rest = host.strip_suffix(known);
                rest.is_some_and(|rest| rest.is_empty() || rest.ends_with('.'))
            })
        };
        if let Some(host) = host.filter(|host| hidden || known(host)) {
            found.pixels += 1;
            found.hosts.insert(host);
        }
    }
    found
}

/// The attributes of one tag. The sanitizer writes each as `name="value"`, without a bare quote
/// in the value.
fn attributes(mut tag: &str) -> impl Iterator<Item = (&str, &str)> {
    std::iter::from_fn(move || {
        let (name, rest) = tag.trim_start().split_once("=\"")?;
        let (value, rest) = rest.split_once('"')?;
        tag = rest;
        (!name.contains('>')).then_some((name, value))
    })
}

fn remote_host(address: &str) -> Option<String> {
    let address = address.trim().to_ascii_lowercase();
    let rest = address
        .strip_prefix("https://")
        .or_else(|| address.strip_prefix("http://"))?;
    let host = rest.split(['/', '?', '#']).next()?;
    let host = host.rsplit('@').next()?.split(':').next()?;
    (!host.is_empty()).then(|| host.to_owned())
}

/// `0`, `1`, `1px`, but not `1.5em` or `100%`.
fn tiny(size: &str) -> bool {
    let size = size.trim().trim_end_matches("px").trim_end();
    size.parse::<f32>().is_ok_and(|size| size <= 1.0)
}

/// Whether one line of a style makes a picture invisible.
fn hides(line: &str) -> bool {
    let line = line.to_ascii_lowercase();
    let Some((name, value)) = line.split_once(':') else {
        return false;
    };
    let value = value.trim().trim_end_matches("!important").trim_end();
    match name.trim() {
        "display" => value == "none",
        "visibility" => value == "hidden",
        "opacity" => value.parse::<f32>().is_ok_and(|opacity| opacity <= 0.0),
        "width" | "height" | "max-width" | "max-height" => tiny(value),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::{clean_within, has_picture, sanitize_html, trackers};
    use std::time::{Duration, Instant};

    #[test]
    fn a_body_that_only_keeps_the_computer_busy_is_given_up() {
        let fonts: String = (0..20_000).map(|n| format!("<font color={n}>")).collect();
        for body in ["<div>".repeat(200_000), fonts + &"<p>".repeat(200_000)] {
            let start = Instant::now();
            assert_eq!(clean_within(Duration::from_millis(50), &body), "");
            assert!(start.elapsed() < Duration::from_secs(20));
        }
        // Read in small pieces, and still whole.
        let long = "<p>Привіт <b>усім</b> 😀</p>".repeat(500);
        assert_eq!(sanitize_html(&long), long);
    }

    #[test]
    fn a_logo_is_a_picture_and_an_empty_tag_is_not() {
        let shows = |html: &str| has_picture(&sanitize_html(html));
        assert!(shows(
            "<p><img alt=Logo src='data:image/png;base64,AA=='></p>"
        ));
        assert!(shows("<img src='https://example.test/logo.png'>"));
        assert!(!shows("<img alt=Logo src='data:image/svg+xml,x'>"));
        assert!(!shows(
            "<img alt=Logo src='logo.png'><p>&lt;img src=\"x\"&gt;</p>"
        ));
        assert!(!shows("<div><br></div>"));
    }

    #[test]
    fn a_picture_nobody_can_see_is_a_tracker() {
        let count = |tag: &str| trackers(&sanitize_html(tag)).pixels;
        for tracker in [
            "<img src='https://t.example.com/open?id=1&n=2' width=1 height=1 alt=''>",
            "<IMG WIDTH=0 SRC=HTTPS://A.test/p>",
            "<img src='https://a.test/p' style='width:0;height:0;border:0'>",
            "<img src='https://a.test/p' style='WIDTH: 1px !important'>",
            "<img src='https://a.test/p' style='max-height:0'>",
            "<img src='https://a.test/p' style='Max-Width: 0px !important'>",
            "<img src='https://a.test/p' style='display:none'>",
            "<img src='https://a.test/p' style='visibility:hidden'>",
            "<img src='https://a.test/p' style='opacity:0.0'>",
            "<img alt='a > b' src='http://a.test/p' height=1>",
            "<img src='https://u1.ct.sendgrid.net/wf/open?md5=x' width=600 height=200>",
            "<img src='https://list-manage.com/track/open.php?u=x'>",
            "<img src='https://r.us-east-1.awstrack.me/I0/x' width=600 height=200>",
        ] {
            assert_eq!(count(tracker), 1, "{tracker}");
        }
        for picture in [
            "<img src='https://cdn.test/hero.jpg' width=600 height=200>",
            "<img src='https://cdn.test/hero.jpg' width='100%'>",
            "<img src='https://cdn.test/logo.png' style='opacity:0.05'>",
            "<img src='https://cdn.test/logo.png' style='border-width:0;min-width:0'>",
            "<img src='https://cdn.test/logo.png' style='max-width: 600px;min-height:0'>",
            "<img src='https://notsendgrid.net/logo.png'>",
            "<img src='https://notawstrack.me/logo.png'>",
            "<img src='data:image/png;base64,AAA' width=1>",
            "<img alt=x><p width=1>",
            "",
        ] {
            assert_eq!(count(picture), 0, "{picture}");
        }
    }

    #[test]
    fn every_tracker_counts_and_every_host_is_named_once() {
        let found = trackers(
            "<img src=\"https://t.a.test/1\" width=\"1\"><img src=\"https://t.a.test/2\" \
             width=\"1\"><img src=\"https://me@t.b.test:8080/3\" style=\"display:none\">",
        );
        assert_eq!(found.pixels, 3);
        assert_eq!(Vec::from_iter(found.hosts), ["t.a.test", "t.b.test"]);
    }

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
