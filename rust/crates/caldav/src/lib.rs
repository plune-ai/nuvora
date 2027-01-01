//! Reads calendars from a CalDAV server (RFC 4791), and puts new events there. Every request carries the password, and the
//! server itself says where the next one goes, so each address is checked first.

use reqwest::{
    Client, Method, StatusCode, Url,
    header::{CONTENT_TYPE, HeaderMap, IF_NONE_MATCH, LOCATION, WWW_AUTHENTICATE},
};
use roxmltree::{Document, Node};
use std::{fmt, time::Duration};

const DAV: &str = "DAV:";
const CALDAV: &str = "urn:ietf:params:xml:ns:caldav";
const TIMEOUT: Duration = Duration::from_secs(60);
const LIMIT: usize = 32 * 1024 * 1024;
const REDIRECTS: usize = 5;

const WHO: &str = r#"<propfind xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><prop><current-user-principal/><C:calendar-home-set/><resourcetype/><displayname/><C:supported-calendar-component-set/></prop></propfind>"#;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    /// Not an address, or one that would send the password in plain sight.
    Address,
    Network,
    /// The user name or the password is wrong.
    Auth,
    /// The server wants another kind of sign-in than a password.
    Method,
    /// The server sends the password to a server that has nothing to do with it.
    Elsewhere,
    NoCalendars,
    /// This calendar is not on the server any more.
    Gone,
    /// The person may look at this calendar, but not change it.
    ReadOnly,
    TooLarge,
    /// The server has cut its answer short.
    Incomplete,
    Protocol,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Address => "The address has to begin with https://.",
            Self::Network => "The calendar server could not be reached.",
            Self::Auth => "The server refused the user name or the password.",
            Self::Method => "The server does not accept a user name and a password.",
            Self::Elsewhere => {
                "The server points to another server. Nuvora did not send the password there."
            }
            Self::NoCalendars => "There are no calendars at this address.",
            Self::Gone => "This calendar is no longer on the server.",
            Self::ReadOnly => "The server does not let you change this calendar.",
            Self::TooLarge => "The calendar server sent too much.",
            Self::Incomplete => "The calendar server did not send everything.",
            Self::Protocol => "The calendar server sent an unknown answer.",
        })
    }
}

impl std::error::Error for Error {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Calendar {
    pub name: String,
    pub url: String,
}

/// The calendars in an answer, the homes of others, and the person's own page.
type Found = (Vec<Calendar>, Vec<Url>, Option<Url>);

/// A server and who asks it.
pub struct Server {
    http: Client,
    address: Url,
    user: String,
    password: String,
}

/// Where a password may go: over TLS, or not out of this computer.
fn safe(url: &Url) -> bool {
    match url.scheme() {
        "https" => url.has_host(),
        "http" => matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost")),
        _ => false,
    }
}

/// Whether the owner of `known` has a say over `next`: the same server, or one below its name.
/// Apple spreads its people over servers next to the one that everybody writes down.
fn related(known: &Url, next: &Url) -> bool {
    if known.origin() == next.origin() {
        return true;
    }
    let (Some(known_host), Some(next_host)) = (known.domain(), next.domain()) else {
        return false;
    };
    let below = |host: &str, name: &str| {
        host.strip_suffix(name)
            .is_some_and(|rest| rest.ends_with('.'))
    };
    known.scheme() == next.scheme()
        && known.port() == next.port()
        && (known_host == next_host
            || below(next_host, known_host)
            || (below(known_host, "icloud.com") && below(next_host, "icloud.com")))
}

fn child<'a>(node: Node<'a, 'a>, space: &str, name: &str) -> Option<Node<'a, 'a>> {
    node.children()
        .find(|child| child.has_tag_name((space, name)))
}

fn href<'a>(node: Node<'a, 'a>) -> impl Iterator<Item = &'a str> {
    node.children()
        .filter(|child| child.has_tag_name((DAV, "href")))
        .filter_map(|href| href.text())
        .map(str::trim)
}

/// The resources in an answer, each with the properties that it really has.
struct Resource<'a> {
    href: &'a str,
    properties: Vec<Node<'a, 'a>>,
}

impl<'a> Resource<'a> {
    fn property(&self, space: &str, name: &str) -> Option<Node<'a, 'a>> {
        let mut properties = self.properties.iter();
        properties
            .find(|property| property.has_tag_name((space, name)))
            .copied()
    }

    fn is_calendar(&self) -> bool {
        let kind = self.property(DAV, "resourcetype");
        let kept = self.property(CALDAV, "supported-calendar-component-set");
        // A server that does not say what it keeps, keeps everything.
        let events = kept.is_none_or(|kept| {
            let mut kinds = kept.children().filter(|kind| kind.is_element());
            kinds.any(|kind| {
                let name = kind.attribute("name");
                name.is_some_and(|name| name.eq_ignore_ascii_case("VEVENT"))
            })
        });
        events && kind.is_some_and(|kind| child(kind, CALDAV, "calendar").is_some())
    }
}

fn status(node: Node<'_, '_>) -> Option<u16> {
    let line = node
        .children()
        .find(|child| child.has_tag_name((DAV, "status")))?;
    line.text()?.split_whitespace().nth(1)?.parse().ok()
}

fn resources<'a>(document: &'a Document<'a>) -> Result<Vec<Resource<'a>>, Error> {
    let root = document.root_element();
    if !root.has_tag_name((DAV, "multistatus")) {
        return Err(Error::Protocol);
    }
    let mut found = Vec::new();
    for response in root
        .children()
        .filter(|node| node.has_tag_name((DAV, "response")))
    {
        if status(response) == Some(507) {
            return Err(Error::Incomplete);
        }
        let Some(href) = href(response).next() else {
            continue;
        };
        let answered = response
            .children()
            .filter(|node| node.has_tag_name((DAV, "propstat")) && status(*node) == Some(200));
        let properties = answered
            .filter_map(|node| child(node, DAV, "prop"))
            .flat_map(|prop| prop.children().filter(|node| node.is_element()));
        found.push(Resource {
            href,
            properties: properties.collect(),
        });
    }
    Ok(found)
}

impl Server {
    pub fn new(address: &str, user: &str, password: &str) -> Result<Self, Error> {
        let mut address = Url::parse(address.trim()).map_err(|_| Error::Address)?;
        // Nobody should keep a password in an address.
        if !safe(&address) || !address.username().is_empty() || address.password().is_some() {
            return Err(Error::Address);
        }
        address.set_fragment(None);
        Ok(Self {
            http: nuvora_net::http().map_err(|_| Error::Network)?,
            address,
            user: user.to_owned(),
            password: password.to_owned(),
        })
    }

    fn follow(&self, from: &Url, link: &str) -> Result<Url, Error> {
        let next = from.join(link).map_err(|_| Error::Protocol)?;
        match safe(&next) && related(&self.address, &next) {
            true => Ok(next),
            false => Err(Error::Elsewhere),
        }
    }

    /// Ask, and follow the server to where the answer is. `None` when there is nothing.
    async fn ask(
        &self,
        method: &str,
        url: &Url,
        depth: &str,
        body: &str,
    ) -> Result<Option<(Url, String)>, Error> {
        let method = Method::from_bytes(method.as_bytes()).map_err(|_| Error::Protocol)?;
        let mut url = url.clone();
        for _ in 0..=REDIRECTS {
            let request = self
                .http
                .request(method.clone(), url.clone())
                .basic_auth(&self.user, Some(&self.password))
                .header("Depth", depth)
                .header(CONTENT_TYPE, "application/xml; charset=utf-8")
                .timeout(TIMEOUT)
                .body(body.to_owned());
            let mut answer = request.send().await.map_err(|_| Error::Network)?;
            let status = answer.status();
            if status.is_redirection() {
                let link = answer.headers().get(LOCATION);
                let link = link.and_then(|link| link.to_str().ok());
                url = self.follow(&url, link.ok_or(Error::Protocol)?)?;
                continue;
            }
            match status {
                StatusCode::MULTI_STATUS => {}
                StatusCode::UNAUTHORIZED if takes_password(answer.headers()) => {
                    return Err(Error::Auth);
                }
                StatusCode::UNAUTHORIZED => return Err(Error::Method),
                StatusCode::INSUFFICIENT_STORAGE => return Err(Error::Incomplete),
                StatusCode::TOO_MANY_REQUESTS => return Err(Error::Network),
                status if status.is_server_error() && status != StatusCode::NOT_IMPLEMENTED => {
                    return Err(Error::Network);
                }
                StatusCode::NOT_FOUND | StatusCode::GONE if method.as_str() == "REPORT" => {
                    return Err(Error::Gone);
                }
                _ => return Ok(None),
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = answer.chunk().await.map_err(|_| Error::Network)? {
                bytes.extend_from_slice(&chunk);
                if bytes.len() > LIMIT {
                    return Err(Error::TooLarge);
                }
            }
            let text = String::from_utf8(bytes).map_err(|_| Error::Protocol)?;
            return Ok(Some((url, text)));
        }
        Err(Error::Protocol)
    }

    /// The calendars of the person: at the address itself, or where it leads.
    pub async fn calendars(&self) -> Result<Vec<Calendar>, Error> {
        let known = self.follow(&self.address, "/.well-known/caldav")?;
        for start in [&self.address, &known] {
            let Some((url, text)) = self.ask("PROPFIND", start, "0", WHO).await? else {
                continue;
            };
            let (found, homes, principal) = self.read(&url, &text)?;
            if !found.is_empty() {
                return Ok(found);
            }
            let homes = match principal {
                Some(principal) if homes.is_empty() => {
                    match self.ask("PROPFIND", &principal, "0", WHO).await? {
                        Some((url, text)) => self.read(&url, &text)?.1,
                        None => Vec::new(),
                    }
                }
                _ => homes,
            };
            let mut found = Vec::new();
            for home in homes {
                if let Some((url, text)) = self.ask("PROPFIND", &home, "1", WHO).await? {
                    found.extend(self.read(&url, &text)?.0);
                }
            }
            if !found.is_empty() {
                return Ok(found);
            }
        }
        Err(Error::NoCalendars)
    }

    fn read(&self, url: &Url, text: &str) -> Result<Found, Error> {
        let document = Document::parse(text).map_err(|_| Error::Protocol)?;
        let (mut calendars, mut homes, mut principal) = (Vec::new(), Vec::new(), None);
        for resource in resources(&document)? {
            if resource.is_calendar() {
                let name = resource.property(DAV, "displayname");
                let name = name.and_then(|name| name.text()).map(str::trim);
                let name = name.filter(|name| !name.is_empty()).unwrap_or("Calendar");
                calendars.push(Calendar {
                    name: name.replace(char::is_control, " "),
                    url: self.follow(url, resource.href)?.into(),
                });
            }
            if let Some(home) = resource.property(CALDAV, "calendar-home-set") {
                for link in href(home) {
                    homes.push(self.follow(url, link)?);
                }
            }
            if let Some(who) = resource.property(DAV, "current-user-principal")
                && let Some(link) = href(who).next()
            {
                principal = Some(self.follow(url, link)?);
            }
        }
        Ok((calendars, homes, principal))
    }

    /// The iCalendar files of a calendar with an event between two moments, both in UTC as
    /// `20261224T100000Z`. An event that repeats comes whole.
    pub async fn events(&self, calendar: &str, from: &str, to: &str) -> Result<Vec<String>, Error> {
        let url = self.follow(&self.address, calendar)?;
        let body = format!(
            r#"<C:calendar-query xmlns="DAV:" xmlns:C="{CALDAV}"><prop><C:calendar-data/></prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range start="{from}" end="{to}"/></C:comp-filter></C:comp-filter></C:filter></C:calendar-query>"#
        );
        let Some((_, text)) = self.ask("REPORT", &url, "1", &body).await? else {
            return Err(Error::Protocol);
        };
        let document = Document::parse(&text).map_err(|_| Error::Protocol)?;
        let resources = resources(&document)?;
        let files = resources.iter().filter_map(|resource| {
            let data = resource.property(CALDAV, "calendar-data")?;
            Some(data.text()?.to_owned())
        });
        Ok(files.collect())
    }

    /// Keep an iCalendar file with one event as `name` in a calendar. A file of that name that is
    /// there already is left alone: it is this one, from an attempt whose answer was lost.
    pub async fn create(&self, calendar: &str, name: &str, file: &str) -> Result<(), Error> {
        let mut url = self.follow(&self.address, calendar)?;
        url.path_segments_mut()
            .map_err(|()| Error::Protocol)?
            .pop_if_empty()
            .push(&format!("{name}.ics"));
        let request = self
            .http
            .put(url)
            .basic_auth(&self.user, Some(&self.password))
            .header(CONTENT_TYPE, "text/calendar; charset=utf-8")
            .header(IF_NONE_MATCH, "*")
            .timeout(TIMEOUT)
            .body(file.to_owned());
        let answer = request.send().await.map_err(|_| Error::Network)?;
        match answer.status() {
            status if status.is_success() => Ok(()),
            StatusCode::PRECONDITION_FAILED => Ok(()),
            StatusCode::UNAUTHORIZED => Err(Error::Auth),
            StatusCode::FORBIDDEN => Err(Error::ReadOnly),
            StatusCode::TOO_MANY_REQUESTS => Err(Error::Network),
            status if status.is_server_error() => Err(Error::Network),
            _ => Err(Error::Protocol),
        }
    }
}

/// Without a word about the methods a wrong password is the better guess.
fn takes_password(headers: &HeaderMap) -> bool {
    let mut offers = headers.get_all(WWW_AUTHENTICATE).iter().peekable();
    offers.peek().is_none()
        || offers.any(|offer| {
            let offer = offer.to_str().unwrap_or_default().to_ascii_lowercase();
            offer
                .split(',')
                .any(|one| one.trim_start().starts_with("basic"))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_password_stays_with_the_server_it_was_given_for() {
        let new = |address| Server::new(address, "me", "secret").map(|_| ());
        assert_eq!(new("http://cloud.example.test"), Err(Error::Address));
        assert_eq!(new("https://me:secret@example.test"), Err(Error::Address));
        assert_eq!(new("cloud.example.test"), Err(Error::Address));
        assert_eq!(new("http://localhost:5232"), Ok(()));

        let server = Server::new("https://example.test/dav/", "me", "secret").unwrap();
        let go = |link| server.follow(&server.address, link).map(String::from);
        assert_eq!(go("me/").unwrap(), "https://example.test/dav/me/");
        assert!(go("https://p1.example.test/me/").is_ok());
        for link in [
            "http://example.test/dav/",
            "https://example.test:8443/dav/",
            "https://notexample.test/",
            "https://example.test.evil.test/",
            "//evil.test/",
        ] {
            assert_eq!(go(link), Err(Error::Elsewhere), "{link}");
        }
        let apple = Server::new("https://caldav.icloud.com", "me", "secret").unwrap();
        let go = |link| apple.follow(&apple.address, link).is_ok();
        assert!(go("https://p1-caldav.icloud.com/1/calendars/"));
        assert!(!go("https://caldav.icloud.com.evil.test/"));
    }

    #[test]
    fn only_what_the_server_really_has_counts() {
        let server = Server::new("https://example.test", "me", "secret").unwrap();
        let read = |text: &str| server.read(&server.address, text);
        let calendar = r#"<resourcetype><collection/><C:calendar/></resourcetype>"#;
        let answer = |inside: &str| {
            format!(
                r#"<multistatus xmlns="DAV:" xmlns:C="{CALDAV}"><response><href>/c/</href>{inside}</response></multistatus>"#
            )
        };
        let has = |status: u16, more: &str| {
            answer(&format!(
                "<propstat><prop>{calendar}{more}</prop><status>HTTP/1.1 {status} X</status></propstat>"
            ))
        };
        let tasks = r#"<C:supported-calendar-component-set><C:comp name="VTODO"/></C:supported-calendar-component-set>"#;
        assert_eq!(read(&has(200, "")).unwrap().0[0].name, "Calendar");
        assert!(read(&has(404, "")).unwrap().0.is_empty());
        assert!(read(&has(200, tasks)).unwrap().0.is_empty());
        let cut = answer("<status>HTTP/1.1 507 Insufficient Storage</status>");
        assert_eq!(read(&cut), Err(Error::Incomplete));
        assert_eq!(read("<html/>"), Err(Error::Protocol));
        assert_eq!(
            read(r#"<!DOCTYPE a [<!ENTITY b "c">]><a>&b;</a>"#),
            Err(Error::Protocol)
        );
    }
}
