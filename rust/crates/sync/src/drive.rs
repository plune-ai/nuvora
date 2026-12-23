//! Files from Google Drive, to attach to a message.

use crate::{Engine, Failure, Result};
use nuvora_auth::{Error as AuthError, Grant};
use nuvora_core::view::{DriveFile, PickedFile};
use serde::{Deserialize, de::DeserializeOwned};
use std::path::PathBuf;

/// No mail server takes more.
const LIMIT: i64 = 25 * 1024 * 1024;
const FILES: [&str; 3] = ["drive", "v3", "files"];
const FIELDS: &str = "id,name,mimeType,size";
/// Where the files wait inside the directory of the attachments.
const DIRECTORY: &str = "drive";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    id: String,
    name: String,
    #[serde(default)]
    mime_type: String,
    /// Google sends the number as text, and nothing for its own documents.
    size: Option<String>,
}

#[derive(Deserialize)]
struct Files {
    #[serde(default)]
    files: Vec<File>,
}

/// Google's own documents have no bytes. They are attached as a file that anybody can open.
fn exported(mime_type: &str) -> Option<(&'static str, &'static str)> {
    Some(
        match mime_type.strip_prefix("application/vnd.google-apps.")? {
            "document" | "presentation" => ("application/pdf", "pdf"),
            "spreadsheet" => (
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "xlsx",
            ),
            "drawing" => ("image/png", "png"),
            _ => return None,
        },
    )
}

impl From<File> for DriveFile {
    fn from(file: File) -> Self {
        let saved_as = exported(&file.mime_type).map(|(_, extension)| extension.to_owned());
        let native = file.mime_type.starts_with("application/vnd.google-apps.");
        let size = file.size.and_then(|size| size.parse().ok());
        Self {
            id: file.id,
            name: file.name,
            size,
            attachable: match native {
                true => saved_as.is_some(),
                false => size.is_none_or(|size| size <= LIMIT),
            },
            saved_as,
        }
    }
}

/// The search as Drive reads it. An apostrophe of a person must not end the text.
fn search(query: &str) -> String {
    let mut search = "trashed = false".to_owned();
    if !query.is_empty() {
        let text = query.replace('\\', "\\\\").replace('\'', "\\'");
        search += &format!(" and name contains '{text}'");
    }
    search
}

/// `None` stands for an access that the person has not given yet, or has withdrawn.
fn allowed<T>(result: std::result::Result<T, Problem>) -> Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(Problem::Auth(AuthError::NeedsSignIn)) => Ok(None),
        Err(Problem::Auth(AuthError::Network)) => Err(offline()),
        Err(Problem::Auth(error)) => Err(error.into()),
        Err(Problem::Other(failure)) => Err(failure),
    }
}

enum Problem {
    Auth(AuthError),
    Other(Failure),
}

impl From<AuthError> for Problem {
    fn from(error: AuthError) -> Self {
        Self::Auth(error)
    }
}

impl From<Failure> for Problem {
    fn from(failure: Failure) -> Self {
        Self::Other(failure)
    }
}

fn offline() -> Failure {
    Failure::Offline("Google Drive could not be reached.".into())
}

fn refused(why: &str) -> Problem {
    Failure::Refused(why.into()).into()
}

impl Engine {
    /// Ask the person for access to the Drive of this account. False when they refuse.
    pub async fn connect_drive(
        &self,
        account: i64,
        open: impl FnOnce(&str) -> std::io::Result<()>,
    ) -> Result<bool> {
        let email = self.account(account)?.email;
        match self.0.auth.allow(&email, Grant::Drive, open).await {
            Ok(()) => Ok(true),
            Err(AuthError::Cancelled) => Ok(false),
            Err(error) => Err(error.into()),
        }
    }

    /// The files that changed last, or those whose name has a word that starts with `query`.
    pub async fn drive_files(&self, account: i64, query: &str) -> Result<Option<Vec<DriveFile>>> {
        let email = self.account(account)?.email;
        let query = [
            ("q", search(query.trim())),
            ("orderBy", "modifiedTime desc".into()),
            ("pageSize", "25".into()),
            ("fields", format!("files({FIELDS})")),
        ];
        let query = query
            .each_ref()
            .map(|(name, value)| (*name, value.as_str()));
        let found: std::result::Result<Files, _> = self.drive_json(&email, &FILES, &query).await;
        let found = allowed(found)?;
        Ok(found.map(|found| found.files.into_iter().map(DriveFile::from).collect()))
    }

    /// Download a file, so that it can be attached like any other.
    pub async fn drive_file(&self, account: i64, id: &str) -> Result<Option<PickedFile>> {
        let email = self.account(account)?.email;
        allowed(self.fetch_drive_file(&email, id).await)
    }

    async fn drive_json<T: DeserializeOwned>(
        &self,
        email: &str,
        path: &[&str],
        query: &[(&str, &str)],
    ) -> std::result::Result<T, Problem> {
        let bytes = self.drive_bytes(email, path, query).await?;
        serde_json::from_slice(&bytes).map_err(|_| refused("Google Drive sent an unknown answer."))
    }

    async fn drive_bytes(
        &self,
        email: &str,
        path: &[&str],
        query: &[(&str, &str)],
    ) -> std::result::Result<Vec<u8>, Problem> {
        let mut answer = self.0.auth.get(email, Grant::Drive, path, query).await?;
        let status = answer.status();
        if status.is_server_error() || status.as_u16() == 429 {
            return Err(offline().into());
        }
        if status.as_u16() == 404 {
            return Err(refused("This file is no longer in Google Drive."));
        }
        if !status.is_success() {
            let why = format!("Google Drive refused the request ({}).", status.as_u16());
            return Err(refused(&why));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = answer.chunk().await.map_err(|_| offline())? {
            bytes.extend_from_slice(&chunk);
            if bytes.len() as i64 > LIMIT {
                return Err(refused("This file is too large to attach."));
            }
        }
        Ok(bytes)
    }

    async fn fetch_drive_file(
        &self,
        email: &str,
        id: &str,
    ) -> std::result::Result<PickedFile, Problem> {
        let [a, b, c] = FILES;
        let about = [("fields", FIELDS)];
        let file: File = self.drive_json(email, &[a, b, c, id], &about).await?;
        let export = exported(&file.mime_type);
        let file = DriveFile::from(file);
        if !file.attachable {
            return Err(refused("This file can’t be attached."));
        }
        let bytes = match export {
            Some((mime_type, _)) => {
                let query = [("mimeType", mime_type)];
                self.drive_bytes(email, &[a, b, c, id, "export"], &query)
                    .await?
            }
            None => {
                self.drive_bytes(email, &[a, b, c, id], &[("alt", "media")])
                    .await?
            }
        };
        let filename = match file.saved_as {
            // Google names its documents without an ending.
            Some(ending) if !file.name.ends_with(&format!(".{ending}")) => {
                format!("{}.{ending}", file.name)
            }
            _ => file.name,
        };
        let size = i64::try_from(bytes.len()).ok();
        let path = self.keep_drive_file(bytes).await?;
        Ok(PickedFile {
            path: path.to_string_lossy().into_owned(),
            filename,
            size,
        })
    }

    /// In the profile and not among the temporary files: a message can wait there for days. The
    /// name on the disk is ours, because the one in Drive may be anything.
    async fn keep_drive_file(&self, bytes: Vec<u8>) -> Result<PathBuf> {
        let not_kept = || Failure::Store("The file could not be saved on this computer.".into());
        let mut name = [0; 16];
        getrandom::fill(&mut name).map_err(|_| not_kept())?;
        let name: String = name.iter().map(|byte| format!("{byte:02x}")).collect();
        let directory = self.0.files.join(DIRECTORY);
        let path = directory.join(name);
        let written = path.clone();
        let write = move || {
            std::fs::create_dir_all(&directory)?;
            std::fs::write(&path, bytes)
        };
        match tokio::task::spawn_blocking(write).await {
            Ok(Ok(())) => Ok(written),
            _ => Err(not_kept()),
        }
    }

    /// Delete the files whose message is sent or was never finished.
    pub(crate) fn remove_used_drive_files(&self) {
        let Ok(waiting) = self.store(|store| store.unsent_sends()) else {
            return;
        };
        let files = waiting.iter().flat_map(|send| &send.message.attachments);
        let needed: Vec<PathBuf> = files
            .filter_map(|file| file.path.as_ref().map(PathBuf::from))
            .collect();
        let entries = std::fs::read_dir(self.0.files.join(DIRECTORY));
        for entry in entries.into_iter().flatten().flatten() {
            if !needed.contains(&entry.path()) {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_search_cannot_be_broken_by_what_a_person_types() {
        assert_eq!(search(""), "trashed = false");
        assert_eq!(
            search(r"Ann's \ plan"),
            r"trashed = false and name contains 'Ann\'s \\ plan'"
        );
    }

    #[test]
    fn a_file_says_whether_and_how_it_can_be_attached() {
        let known = |mime_type: &str, size: Option<&str>| {
            let file = DriveFile::from(File {
                id: "1".into(),
                name: "Plan".into(),
                mime_type: mime_type.into(),
                size: size.map(str::to_owned),
            });
            (file.attachable, file.saved_as, file.size)
        };
        let google = "application/vnd.google-apps.";
        assert_eq!(
            known(&format!("{google}document"), None),
            (true, Some("pdf".into()), None)
        );
        assert_eq!(known(&format!("{google}form"), None), (false, None, None));
        assert_eq!(known("text/plain", Some("12")), (true, None, Some(12)));
        assert!(!known("video/mp4", Some("26214401")).0);
    }
}
