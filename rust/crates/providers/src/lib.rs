//! Finding the mail servers for an address: the large providers from a table, the rest from
//! Mozilla's public ISP database. When both fail, the person types the settings.

use nuvora_core::ServerConfig;
use std::time::Duration;

const ISPDB: &str = "https://autoconfig.thunderbird.net/v1.1/";
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(5);
/// Real entries are a few kilobytes.
const MAX_DOCUMENT: usize = 256 * 1024;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Source {
    BuiltIn,
    Ispdb,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Settings {
    pub source: Source,
    pub name: Option<String>,
    pub imap: Option<ServerConfig>,
    pub smtp: Option<ServerConfig>,
    /// The provider does not accept the account password.
    pub oauth_required: bool,
}

fn server(host: &str, port: u16, implicit_tls: bool) -> ServerConfig {
    ServerConfig {
        host: host.into(),
        port,
        implicit_tls,
    }
}

/// The large providers. They answer without a network, and Gmail, Outlook and Yahoo refuse
/// plain passwords, which the public database does not always say.
fn built_in(domain: &str) -> Option<Settings> {
    let (name, imap, smtp, oauth_required) = match domain {
        "gmail.com" | "googlemail.com" => (
            "Gmail",
            "imap.gmail.com",
            server("smtp.gmail.com", 465, true),
            true,
        ),
        "outlook.com" | "hotmail.com" | "live.com" | "msn.com" => (
            "Outlook",
            "outlook.office365.com",
            server("smtp.office365.com", 587, false),
            true,
        ),
        "yahoo.com" | "ymail.com" | "rocketmail.com" => (
            "Yahoo",
            "imap.mail.yahoo.com",
            server("smtp.mail.yahoo.com", 465, true),
            true,
        ),
        "icloud.com" | "me.com" | "mac.com" => (
            "iCloud",
            "imap.mail.me.com",
            server("smtp.mail.me.com", 587, false),
            false,
        ),
        _ => return None,
    };
    Some(Settings {
        source: Source::BuiltIn,
        name: Some(name.into()),
        imap: Some(server(imap, 993, true)),
        smtp: Some(smtp),
        oauth_required,
    })
}

/// Settings for an address, or `None` when they are unknown or cannot be looked up.
pub async fn resolve(http: &reqwest::Client, email: &str) -> Option<Settings> {
    resolve_at(http, ISPDB, email).await
}

/// [`resolve`] with another database address.
pub async fn resolve_at(http: &reqwest::Client, ispdb: &str, email: &str) -> Option<Settings> {
    let domain = domain(email)?;
    match built_in(&domain) {
        Some(settings) => Some(settings),
        None => tokio::time::timeout(LOOKUP_TIMEOUT, look_up(http, &format!("{ispdb}{domain}")))
            .await
            .ok()?,
    }
}

async fn look_up(http: &reqwest::Client, url: &str) -> Option<Settings> {
    let mut response = http.get(url).send().await.ok()?.error_for_status().ok()?;
    let mut document = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        document.extend_from_slice(&chunk);
        if document.len() > MAX_DOCUMENT {
            return None;
        }
    }
    parse(std::str::from_utf8(&document).ok()?)
}

/// The lower-case domain, only when it is safe to put into an address.
fn domain(email: &str) -> Option<String> {
    let (user, domain) = email.trim().rsplit_once('@')?;
    let domain = domain.to_lowercase();
    let safe = domain.contains('.')
        && domain.split('.').all(|label| !label.is_empty())
        && domain
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '.'));
    (!user.is_empty() && safe).then_some(domain)
}

fn parse(document: &str) -> Option<Settings> {
    let document = roxmltree::Document::parse(document).ok()?;
    let mut methods = Vec::new();
    let mut pick = |tag: &str, kind: &str| {
        document
            .descendants()
            .filter(|node| node.has_tag_name(tag) && node.attribute("type") == Some(kind))
            .find_map(|node| {
                let text = |name: &str| {
                    node.children()
                        .find(|child| child.has_tag_name(name))
                        .and_then(|child| child.text())
                        .map(str::trim)
                };
                // An unencrypted server is not an option, so it is skipped, not downgraded to.
                let implicit_tls = match text("socketType")?.to_uppercase().as_str() {
                    "SSL" => true,
                    "STARTTLS" => false,
                    _ => return None,
                };
                let host = text("hostname").filter(|host| !host.is_empty())?;
                let found = server(host, text("port")?.parse().ok()?, implicit_tls);
                methods.extend(
                    node.children()
                        .filter(|child| child.has_tag_name("authentication"))
                        .filter_map(|child| child.text())
                        .map(|method| method.trim().to_lowercase()),
                );
                Some(found)
            })
    };
    let imap = pick("incomingServer", "imap");
    let smtp = pick("outgoingServer", "smtp");
    if imap.is_none() && smtp.is_none() {
        return None;
    }
    let name = document
        .descendants()
        .find(|node| node.has_tag_name("displayName"))
        .and_then(|node| node.text())
        .map(|name| name.trim().to_owned());
    Some(Settings {
        source: Source::Ispdb,
        name,
        imap,
        smtp,
        oauth_required: methods.iter().any(|method| method == "oauth2")
            && !methods.iter().any(|method| method.starts_with("password")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_providers_and_their_aliases_need_no_network() {
        for (domain, host, oauth) in [
            ("gmail.com", "imap.gmail.com", true),
            ("googlemail.com", "imap.gmail.com", true),
            ("hotmail.com", "outlook.office365.com", true),
            ("ymail.com", "imap.mail.yahoo.com", true),
            ("me.com", "imap.mail.me.com", false),
        ] {
            let settings = built_in(domain).unwrap();
            assert_eq!(settings.imap.unwrap().host, host);
            assert_eq!(settings.oauth_required, oauth, "{domain}");
        }
        assert_eq!(built_in("example.test"), None);
    }

    #[test]
    fn only_a_plain_domain_reaches_the_lookup_address() {
        assert_eq!(
            domain(" Ann@Example.TEST ").as_deref(),
            Some("example.test")
        );
        for wrong in [
            "ann",
            "@example.test",
            "ann@",
            "ann@localhost",
            "ann@example.test/../x",
            "ann@example.test?q",
            "ann@example..test",
        ] {
            assert_eq!(domain(wrong), None, "{wrong}");
        }
    }

    const ENTRY: &str = r#"<?xml version="1.0"?>
<clientConfig version="1.1"><emailProvider id="example.test">
  <displayName> Example Mail </displayName>
  <incomingServer type="pop3"><hostname>pop.example.test</hostname><port>995</port>
    <socketType>SSL</socketType></incomingServer>
  <incomingServer type="imap"><hostname>open.example.test</hostname><port>143</port>
    <socketType>plain</socketType></incomingServer>
  <incomingServer type="imap"><hostname>imap.example.test</hostname><port>993</port>
    <socketType>SSL</socketType><authentication>OAuth2</authentication>AUTH</incomingServer>
  <outgoingServer type="smtp"><hostname>smtp.example.test</hostname><port>587</port>
    <socketType>STARTTLS</socketType><authentication>OAuth2</authentication></outgoingServer>
</emailProvider></clientConfig>"#;

    #[test]
    fn reads_an_entry_and_never_suggests_an_unencrypted_server() {
        let settings = parse(&ENTRY.replace("AUTH", "")).unwrap();
        assert_eq!(settings.name.as_deref(), Some("Example Mail"));
        assert_eq!(settings.imap, Some(server("imap.example.test", 993, true)));
        assert_eq!(settings.smtp, Some(server("smtp.example.test", 587, false)));
        assert!(settings.oauth_required);
        let both = ENTRY.replace(
            "AUTH",
            "<authentication>password-cleartext</authentication>",
        );
        assert!(!parse(&both).unwrap().oauth_required);
        assert_eq!(parse("<clientConfig/>"), None);
        assert_eq!(parse("not xml"), None);
        // Entity definitions are how XML files grow without limit.
        assert_eq!(parse("<!DOCTYPE x [<!ENTITY a 'b'>]><x>&a;</x>"), None);
    }
}
