use crate::{Error, Provider};
use serde::{Deserialize, Serialize};
use std::fmt;

/// What signs an account in. `Debug` never prints the secret.
#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Secret {
    Password {
        user: String,
        password: String,
    },
    /// Only the refresh token is kept. Access tokens expire within the hour, and both together
    /// do not fit into one entry of the Windows Credential Manager.
    OAuth {
        provider: Provider,
        refresh_token: String,
    },
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret")
    }
}

/// Where secrets live. There is no fallback: when the store does not work, nothing is saved.
pub trait SecretStore: Send + Sync {
    fn load(&self, account: &str) -> Result<Option<Secret>, Error>;
    fn save(&self, account: &str, secret: &Secret) -> Result<(), Error>;
    /// Succeeds when there is nothing to delete.
    fn delete(&self, account: &str) -> Result<(), Error>;
}

/// Credential Manager on Windows, Keychain on macOS, Secret Service on Linux.
pub struct Keyring {
    service: String,
}

impl Keyring {
    /// `service` separates profiles: one machine can hold the same address in several.
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }

    fn entry(&self, account: &str) -> Result<keyring::Entry, Error> {
        keyring::Entry::new(&self.service, account).map_err(unavailable)
    }
}

impl SecretStore for Keyring {
    fn load(&self, account: &str) -> Result<Option<Secret>, Error> {
        match self.entry(account)?.get_secret() {
            // An entry this version cannot read is as good as none: the person signs in again.
            Ok(bytes) => Ok(serde_json::from_slice(&bytes).ok()),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(unavailable(error)),
        }
    }

    fn save(&self, account: &str, secret: &Secret) -> Result<(), Error> {
        let bytes = serde_json::to_vec(secret).map_err(|_| Error::Protocol)?;
        self.entry(account)?.set_secret(&bytes).map_err(unavailable)
    }

    fn delete(&self, account: &str) -> Result<(), Error> {
        match self.entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(unavailable(error)),
        }
    }
}

/// Some keyring errors carry the stored bytes, so only their kind is reported.
fn unavailable(error: keyring::Error) -> Error {
    Error::SecretsUnavailable(match error {
        keyring::Error::NoStorageAccess(_) => "it is locked or access was denied",
        keyring::Error::NoDefaultStore => "no credential store is running",
        keyring::Error::TooLong(..) => "the secret is too long for it",
        _ => "it reported a failure",
    })
}
