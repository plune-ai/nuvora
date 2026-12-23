//! The address book that an account has at Google or Microsoft. It is read when a person asks for
//! it, and joins the contacts here. Nothing is written there.

use crate::{
    Engine, Failure, Result,
    google_calendar::filled,
    online::{Problem, Service, allowed, refused},
};
use nuvora_auth::Grant;
use serde::Deserialize;

const GOOGLE: Service = Service {
    grant: Grant::GoogleContacts,
    name: "Google Contacts",
    missing: "This account has no Google Contacts.",
    limit: 32 * 1024 * 1024,
    too_large: TOO_MANY,
};
const MICROSOFT: Service = Service {
    grant: Grant::MicrosoftContacts,
    name: "Outlook",
    missing: "This account has no contacts in Outlook.",
    limit: 32 * 1024 * 1024,
    too_large: TOO_MANY,
};
const TOO_MANY: &str = "There are too many contacts online.";
const PAGES: usize = 250;

/// An address, and the name of its owner.
type Person = (String, Option<String>);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GooglePage {
    #[serde(default)]
    connections: Vec<GooglePerson>,
    next_page_token: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct GooglePerson {
    names: Vec<GoogleName>,
    email_addresses: Vec<GoogleAddress>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleName {
    display_name: Option<String>,
}

#[derive(Deserialize)]
struct GoogleAddress {
    value: Option<String>,
}

#[derive(Deserialize)]
struct MicrosoftPage {
    value: Vec<MicrosoftPerson>,
    #[serde(rename = "@odata.nextLink")]
    next: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct MicrosoftPerson {
    display_name: Option<String>,
    email_addresses: Vec<MicrosoftAddress>,
}

#[derive(Deserialize)]
struct MicrosoftAddress {
    address: Option<String>,
}

/// One entry for each address that mail can go to. A company's Outlook also has internal ones.
fn entries(
    name: Option<String>,
    addresses: impl Iterator<Item = Option<String>>,
) -> impl Iterator<Item = Person> {
    let name = filled(name);
    let usable = |address: &String| {
        address.contains('@') && !address.contains([',', ';', '<', '>', '\r', '\n'])
    };
    addresses
        .flatten()
        .filter(usable)
        .map(move |address| (address, name.clone()))
}

impl Engine {
    fn address_book(&self, account: i64) -> Result<(String, &'static Service)> {
        let account = self.account(account)?;
        let service = match account.provider.as_str() {
            "gmail" => &GOOGLE,
            "outlook" => &MICROSOFT,
            _ => {
                return Err(Failure::Refused(
                    "This account has no online contacts.".into(),
                ));
            }
        };
        Ok((account.email, service))
    }

    /// Ask the person for access to the address book of an account. False when they refuse.
    pub async fn connect_contacts(
        &self,
        account: i64,
        open: impl FnOnce(&str) -> std::io::Result<()>,
    ) -> Result<bool> {
        let grant = self.address_book(account)?.1.grant;
        self.allow(account, grant, open).await
    }

    /// Bring the contacts here in step with the address book. False while the person has not given
    /// access.
    pub async fn refresh_contacts(&self, account: i64) -> Result<bool> {
        let (email, service) = self.address_book(account)?;
        let found = match service.grant {
            Grant::GoogleContacts => self.google_contacts(&email).await,
            _ => self.microsoft_contacts(&email).await,
        };
        let Some(found) = allowed(service, found)? else {
            return Ok(false);
        };
        self.store(|store| store.set_online_contacts(account, &found))?;
        Ok(true)
    }

    /// Forget the access and the contacts that came only from there.
    pub async fn disconnect_contacts(&self, account: i64) -> Result<()> {
        let (email, service) = self.address_book(account)?;
        self.0.auth.withdraw(&email, service.grant).await?;
        Ok(self.store(|store| store.set_online_contacts(account, &[]))?)
    }

    async fn google_contacts(&self, email: &str) -> std::result::Result<Vec<Person>, Problem> {
        let mut found = Vec::new();
        let mut token = String::new();
        for _ in 0..PAGES {
            let mut query = vec![
                ("personFields", "names,emailAddresses"),
                ("pageSize", "1000"),
            ];
            if !token.is_empty() {
                query.push(("pageToken", &token));
            }
            let path = ["v1", "people", "me", "connections"];
            let page: GooglePage = self.online_json(&GOOGLE, email, &path, &query).await?;
            for person in page.connections {
                let name = person.names.into_iter().find_map(|name| name.display_name);
                let addresses = person.email_addresses.into_iter();
                found.extend(entries(name, addresses.map(|address| address.value)));
            }
            match page.next_page_token {
                Some(next) => token = next,
                None => return Ok(found),
            }
        }
        // Half of a list would remove the other half here.
        Err(refused(TOO_MANY))
    }

    async fn microsoft_contacts(&self, email: &str) -> std::result::Result<Vec<Person>, Problem> {
        let query = [("$top", "100"), ("$select", "displayName,emailAddresses")];
        let path = ["v1.0", "me", "contacts"];
        let mut page: MicrosoftPage = self.online_json(&MICROSOFT, email, &path, &query).await?;
        let mut found = Vec::new();
        for _ in 0..PAGES {
            for person in page.value {
                let addresses = person.email_addresses.into_iter();
                let addresses = addresses.map(|address| address.address);
                found.extend(entries(person.display_name, addresses));
            }
            match page.next {
                Some(next) => page = self.online_next(&MICROSOFT, email, &next).await?,
                None => return Ok(found),
            }
        }
        Err(refused(TOO_MANY))
    }
}
