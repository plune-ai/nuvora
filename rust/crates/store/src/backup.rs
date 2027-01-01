//! Copies of the whole profile, and going back to one. A profile that is open is never replaced:
//! a restore is prepared next to it and takes its place at the next start.

use crate::{MailStore, StoreError, applied_migrations};
use rusqlite::{Connection, params};
use std::{
    error::Error,
    fmt, fs, io,
    path::{Path, PathBuf},
};

pub const DATABASE: &str = "mail.sqlite";
/// The earlier app's name for the same database.
const LEGACY_DATABASE: &str = "nuvora.db";
pub const ATTACHMENTS: &str = "attachments";
/// Ready to take the place of the profile's own files.
const STAGED: &str = "restore";
/// The profile's own files are out of the way; what is staged goes in.
const PLACING: &str = "restore-placing";
const PREVIOUS: &str = "previous";

#[derive(Debug)]
pub enum BackupError {
    Files(io::Error),
    Store(StoreError),
    /// The folder a person chose has no mail database.
    NoDatabase,
    Damaged,
    InsideProfile,
}

impl fmt::Display for BackupError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Files(error) => write!(f, "The files could not be copied: {error}"),
            Self::Store(StoreError::IncompatibleHistory) => {
                f.write_str("This backup comes from a newer version of Nuvora.")
            }
            Self::Store(_) | Self::Damaged => f.write_str("The database of the backup is damaged."),
            Self::NoDatabase => f.write_str("This folder is not a Nuvora backup."),
            Self::InsideProfile => f.write_str("Choose a folder outside the mail profile."),
        }
    }
}

impl Error for BackupError {}

impl From<io::Error> for BackupError {
    fn from(error: io::Error) -> Self {
        Self::Files(error)
    }
}

impl From<StoreError> for BackupError {
    fn from(error: StoreError) -> Self {
        Self::Store(error)
    }
}

impl From<rusqlite::Error> for BackupError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Store(error.into())
    }
}

/// Copy the profile into a new folder inside `into` and return that folder. The app can go on
/// working: SQLite makes the copy from one moment, with the changes that are still in its log.
pub fn back_up(profile: &Path, into: &Path) -> Result<PathBuf, BackupError> {
    if into.canonicalize()?.starts_with(profile.canonicalize()?) {
        return Err(BackupError::InsideProfile);
    }
    let db = Connection::open(profile.join(DATABASE))?;
    let name = format!("nuvora-backup-{}", stamp(&db)?);
    let (target, partial) = (into.join(&name), into.join(format!("{name}.partial")));
    fs::create_dir(&partial)?;
    let copy = || {
        let file = partial.join(DATABASE);
        let file = file.to_str().ok_or(io::ErrorKind::InvalidFilename);
        db.execute("VACUUM INTO ?1", [file.map_err(io::Error::from)?])
            .map_err(|error| io::Error::other(error.to_string()))?;
        // After the database: a file it knows was on the disk before.
        copy_tree(&profile.join(ATTACHMENTS), &partial.join(ATTACHMENTS))?;
        // Only a complete copy gets the name of a backup.
        fs::rename(&partial, &target)
    };
    if let Err(error) = copy() {
        let _ = fs::remove_dir_all(&partial);
        return Err(error.into());
    }
    Ok(target)
}

/// Check a backup and put a copy of it next to the profile. Nothing of the profile changes.
pub fn stage_restore(backup: &Path, profile: &Path) -> Result<(), BackupError> {
    let mut names = [DATABASE, LEGACY_DATABASE].into_iter();
    let name = names.find(|name| backup.join(name).is_file());
    let name = name.ok_or(BackupError::NoDatabase)?;
    let partial = profile.join("restore.partial");
    remove_tree(&partial)?;
    fs::create_dir(&partial)?;
    let stage = || {
        let copy = partial.join(DATABASE);
        fs::copy(backup.join(name), &copy)?;
        // The folder of an app that did not close well has changes in the log, too.
        let log = backup.join(format!("{name}-wal"));
        if log.is_file() {
            fs::copy(log, partial.join(format!("{DATABASE}-wal")))?;
        }
        copy_tree(&backup.join(ATTACHMENTS), &partial.join(ATTACHMENTS))?;
        prepare(&copy, &partial, profile)?;
        remove_tree(&profile.join(STAGED))?;
        fs::rename(&partial, profile.join(STAGED))?;
        Ok(())
    };
    let staged = stage();
    if staged.is_err() {
        let _ = fs::remove_dir_all(&partial);
    }
    staged
}

/// Make the copied database fit for this profile, and fail now when it cannot be used.
fn prepare(copy: &Path, staged: &Path, profile: &Path) -> Result<(), BackupError> {
    let db = Connection::open(copy)?;
    let healthy: String = db
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(|_| BackupError::Damaged)?;
    if healthy != "ok" {
        return Err(BackupError::Damaged);
    }
    // Any other database, or an empty file.
    let ours: i64 = db.query_row(
        "SELECT count(*) FROM sqlite_schema WHERE name IN ('schema_migrations', 'messages')",
        [],
        |row| row.get(0),
    )?;
    if ours != 2 || applied_migrations(&db)? == 0 {
        return Err(BackupError::NoDatabase);
    }
    drop(db);
    let MailStore { mut db, .. } = MailStore::open_profile(copy)?;
    let tx = db.transaction()?;
    // What waited to be sent then may have been sent since. A person decides.
    tx.execute(
        "UPDATE outbox_queue SET status = 'failed',
             last_error = 'This message comes from a backup and may have been sent already.'
         WHERE type = 'send' AND status IN ('pending', 'scheduled', 'claimed_unsent', 'sending')",
        [],
    )?;
    // The server knows better than an old list of changes.
    tx.execute(
        "DELETE FROM outbox_queue WHERE type <> 'send' OR status = 'delivered'",
        [],
    )?;
    // It would start a program, and a backup can come from somebody else.
    tx.execute(
        "UPDATE settings SET value = json_remove(value, '$.assistant.command')
         WHERE CASE WHEN json_valid(value)
             THEN json_extract(value, '$.assistant.command') IS NOT NULL END",
        [],
    )?;
    let files: Vec<(i64, String)> = tx
        .prepare("SELECT id, storage_path FROM attachments WHERE storage_path IS NOT NULL")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, path) in files {
        // The paths are those of the profile the backup was made from.
        let path = path.replace('\\', "/");
        let inside = path.rsplit_once("/attachments/").map(|(_, inside)| inside);
        let inside = inside.filter(|inside| inside.split('/').all(|part| part != ".."));
        let inside = inside.filter(|inside| staged.join(ATTACHMENTS).join(inside).is_file());
        match inside {
            Some(inside) => tx.execute(
                "UPDATE attachments SET storage_path = ?2 WHERE id = ?1",
                params![id, profile.join(ATTACHMENTS).join(inside).to_string_lossy()],
            )?,
            // Without the file the message is downloaded again when somebody opens it.
            None => {
                tx.execute(
                    "UPDATE messages SET body_fetched = 0 WHERE uid IS NOT NULL
                       AND id = (SELECT message_id FROM attachments WHERE id = ?1)",
                    [id],
                )?;
                tx.execute(
                    "UPDATE attachments SET storage_path = NULL WHERE id = ?1",
                    [id],
                )?
            }
        };
    }
    tx.commit()?;
    // One file, without a log beside it.
    db.pragma_update(None, "journal_mode", "DELETE")?;
    db.close().map_err(|(_, error)| error)?;
    Ok(())
}

/// Finish a restore that waits. To be called before the database is opened. Every step is a
/// rename, and a start that was interrupted goes on where the last one stopped. Returns the
/// folder with the files that were replaced.
pub fn finish_restore(profile: &Path) -> Result<Option<PathBuf>, BackupError> {
    let (staged, placing) = (profile.join(STAGED), profile.join(PLACING));
    if staged.is_dir() && !placing.exists() {
        let previous = staged.join(PREVIOUS);
        fs::create_dir_all(&previous)?;
        for name in ["-wal", "-shm", ""].map(|end| format!("{DATABASE}{end}")) {
            move_if_there(&profile.join(&name), &previous.join(&name))?;
        }
        move_if_there(&profile.join(ATTACHMENTS), &previous.join(ATTACHMENTS))?;
        fs::rename(&staged, &placing)?;
    }
    if !placing.is_dir() {
        return Ok(None);
    }
    for name in [ATTACHMENTS, DATABASE] {
        move_if_there(&placing.join(name), &profile.join(name))?;
    }
    let previous = placing.join(PREVIOUS);
    let kept = profile.join(format!(
        "before-restore-{}",
        stamp(&Connection::open_in_memory()?)?
    ));
    move_if_there(&previous, &kept)?;
    fs::remove_dir_all(&placing)?;
    Ok(Some(kept))
}

/// Take over the profile that an earlier version kept in another folder. Nothing happens when
/// there is none, or when this version has mail of its own. Nobody else may have it open.
///
/// The paths are changed first and the folder last, so a start that was interrupted can do both
/// again.
pub fn move_profile(from: &Path, to: &Path) -> Result<bool, BackupError> {
    if to.join(DATABASE).exists() {
        return Ok(false);
    }
    finish_restore(from)?;
    if !from.join(DATABASE).is_file() {
        return Ok(false);
    }
    let files = |profile: &Path| {
        let inside = profile.join(ATTACHMENTS).join("");
        inside.to_string_lossy().into_owned()
    };
    let (old, new) = (files(from), files(to));
    let in_json = |path: &str| {
        let text = serde_json::json!(path).to_string();
        text.trim_matches('"').to_owned()
    };
    let mut db = Connection::open(from.join(DATABASE))?;
    let tx = db.transaction()?;
    tx.execute(
        "UPDATE attachments SET storage_path = replace(storage_path, ?1, ?2)
         WHERE storage_path IS NOT NULL",
        [&old, &new],
    )?;
    tx.execute(
        "UPDATE outbox_queue SET payload = replace(payload, ?1, ?2) WHERE type = 'send'",
        [in_json(&old), in_json(&new)],
    )?;
    tx.commit()?;
    db.close().map_err(|(_, error)| error)?;
    // Only an empty folder goes away here.
    let _ = fs::remove_dir(to);
    fs::rename(from, to)?;
    Ok(true)
}

fn move_if_there(from: &Path, to: &Path) -> io::Result<()> {
    match fs::rename(from, to) {
        Err(error) if error.kind() == io::ErrorKind::NotFound && !from.exists() => Ok(()),
        done => done,
    }
}

fn remove_tree(path: &Path) -> io::Result<()> {
    match fs::remove_dir_all(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        done => done,
    }
}

/// Copy a directory, or nothing when there is none. Links are not followed.
fn copy_tree(from: &Path, to: &Path) -> io::Result<()> {
    let entries = match fs::read_dir(from) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        entries => entries?,
    };
    fs::create_dir_all(to)?;
    for entry in entries {
        let entry = entry?;
        let (kind, target) = (entry.file_type()?, to.join(entry.file_name()));
        if kind.is_dir() {
            copy_tree(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// The local time for the name of a folder. SQLite knows the time zone.
fn stamp(db: &Connection) -> rusqlite::Result<String> {
    db.query_row(
        "SELECT strftime('%Y%m%d-%H%M%S', 'now', 'localtime')",
        [],
        |row| row.get(0),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Place(PathBuf);

    impl Place {
        fn new(name: &str) -> Self {
            let path =
                std::env::temp_dir().join(format!("nuvora-backup-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(path.join("disk")).unwrap();
            Self(path)
        }

        fn profile(&self, name: &str) -> PathBuf {
            let path = self.0.join(name);
            fs::create_dir_all(&path).unwrap();
            path
        }
    }

    impl Drop for Place {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    /// A profile with one message that has a file, one that lost it, and an outbox.
    fn fill(profile: &Path) -> MailStore {
        let store = MailStore::open_profile(profile.join(DATABASE)).unwrap();
        let directory = profile.join(ATTACHMENTS).join("1");
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("plan.txt"), "plan").unwrap();
        let path = |name: &str| directory.join(name).to_string_lossy().into_owned();
        store
            .db
            .execute_batch(
                "INSERT INTO accounts(id,email,provider,auth_type) VALUES
                   (1,'a@example.test','imap','password');
                 INSERT INTO folders(id,account_id,name) VALUES (1,1,'INBOX');
                 INSERT INTO messages(id,account_id,folder_id,uid,subject,body_fetched) VALUES
                   (1,1,1,1,'one',1),(2,1,1,2,'two',1);
                 INSERT INTO outbox_queue(account_id,type,payload,status) VALUES
                   (1,'send','{}','pending'),(1,'send','{}','delivered'),(1,'flag','{}','pending');",
            )
            .unwrap();
        for (message, name) in [(1, "plan.txt"), (2, "gone.txt")] {
            store
                .db
                .execute(
                    "INSERT INTO attachments(message_id, filename, storage_path) VALUES (?1,?2,?3)",
                    params![message, name, path(name)],
                )
                .unwrap();
        }
        store
    }

    fn rows(profile: &Path, sql: &str) -> Vec<String> {
        let db = Connection::open(profile.join(DATABASE)).unwrap();
        let mut stmt = db.prepare(sql).unwrap();
        let rows = stmt.query_map([], |row| row.get::<_, Option<String>>(0));
        rows.unwrap()
            .map(|row| row.unwrap().unwrap_or_default())
            .collect()
    }

    #[test]
    fn a_backup_of_an_open_profile_comes_back_in_an_empty_one() {
        let place = Place::new("round");
        let old = place.profile("old");
        // Still open, with everything in the log.
        let store = fill(&old);
        let mut settings = store.settings().unwrap();
        settings.keep_running = true;
        settings.assistant.command = "opencode acp".into();
        store.save_settings(&settings).unwrap();
        let backup = back_up(&old, &place.0.join("disk")).unwrap();
        assert!(matches!(
            back_up(&old, &old.join(ATTACHMENTS)),
            Err(BackupError::InsideProfile)
        ));

        let new = place.profile("new");
        stage_restore(&backup, &new).unwrap();
        assert!(!new.join(DATABASE).exists());
        finish_restore(&new).unwrap();
        assert_eq!(rows(&new, "SELECT subject FROM messages"), ["one", "two"]);
        assert_eq!(rows(&new, "SELECT status FROM outbox_queue"), ["failed"]);
        let files = rows(&new, "SELECT storage_path FROM attachments ORDER BY id");
        assert_eq!(fs::read_to_string(&files[0]).unwrap(), "plan");
        assert!(Path::new(&files[0]).starts_with(&new) && files[1].is_empty());
        let fetched = "SELECT CAST(body_fetched AS TEXT) FROM messages ORDER BY id";
        assert_eq!(rows(&new, fetched), ["1", "0"]);
        assert!(finish_restore(&new).unwrap().is_none());
        // The choices come back, but not the program that would be started.
        settings.assistant.command.clear();
        let store = MailStore::open_profile(new.join(DATABASE)).unwrap();
        assert_eq!(store.settings().unwrap(), settings);
    }

    #[test]
    fn a_restore_survives_a_stop_at_every_step() {
        let place = Place::new("stops");
        let source = place.profile("source");
        drop(fill(&source));
        let backup = back_up(&source, &place.0.join("disk")).unwrap();
        // How many of the renames were done before the stop.
        for done in 0..=6 {
            let profile = place.profile(&format!("profile-{done}"));
            fs::write(profile.join(DATABASE), "old mail").unwrap();
            fs::write(profile.join(format!("{DATABASE}-wal")), "old log").unwrap();
            fs::create_dir_all(profile.join(ATTACHMENTS).join("7")).unwrap();
            stage_restore(&backup, &profile).unwrap();
            let (staged, placing) = (profile.join(STAGED), profile.join(PLACING));
            let previous = staged.join(PREVIOUS);
            fs::create_dir_all(&previous).unwrap();
            let log = format!("{DATABASE}-wal");
            let steps = [
                (profile.join(&log), previous.join(&log)),
                (profile.join(DATABASE), previous.join(DATABASE)),
                (profile.join(ATTACHMENTS), previous.join(ATTACHMENTS)),
                (staged, placing.clone()),
                (placing.join(ATTACHMENTS), profile.join(ATTACHMENTS)),
                (placing.join(DATABASE), profile.join(DATABASE)),
            ];
            for (from, to) in steps.iter().take(done) {
                fs::rename(from, to).unwrap();
            }
            let kept = finish_restore(&profile).unwrap().unwrap();
            assert_eq!(
                rows(&profile, "SELECT subject FROM messages"),
                ["one", "two"]
            );
            assert!(
                profile
                    .join(ATTACHMENTS)
                    .join("1")
                    .join("plan.txt")
                    .is_file()
            );
            assert_eq!(fs::read_to_string(kept.join(DATABASE)).unwrap(), "old mail");
            assert_eq!(fs::read_to_string(kept.join(&log)).unwrap(), "old log");
            assert!(kept.join(ATTACHMENTS).join("7").is_dir() && !placing.exists());
        }
    }

    #[test]
    fn a_profile_moves_with_its_files_and_after_a_stop() {
        let place = Place::new("moves");
        let (from, to) = (place.profile("preview"), place.0.join("app"));
        drop(fill(&from));
        let waiting = from.join(ATTACHMENTS).join("drive").join("plan.pdf");
        let own = place.0.join("own.txt");
        let payload = serde_json::json!({ "attachments": [waiting, own] });
        let db = Connection::open(from.join(DATABASE)).unwrap();
        db.execute(
            "INSERT INTO outbox_queue(account_id, type, payload) SELECT id, 'send', ?1 FROM accounts LIMIT 1",
            [payload.to_string()],
        )
        .unwrap();
        drop(db);

        // Something is in the way, so the folder stays where it is.
        fs::create_dir_all(to.join("other")).unwrap();
        assert!(move_profile(&from, &to).is_err());
        assert!(from.join(DATABASE).is_file());
        fs::remove_dir(to.join("other")).unwrap();
        assert!(move_profile(&from, &to).unwrap());

        assert!(!from.exists());
        let files = "SELECT storage_path FROM attachments WHERE storage_path IS NOT NULL";
        let files = rows(&to, files);
        assert!(!files.is_empty());
        for file in files {
            assert!(Path::new(&file).starts_with(&to), "{file}");
        }
        let payload = rows(
            &to,
            "SELECT payload FROM outbox_queue WHERE payload LIKE '%plan.pdf%'",
        );
        let payload: serde_json::Value = serde_json::from_str(&payload[0]).unwrap();
        let moved = to.join(ATTACHMENTS).join("drive").join("plan.pdf");
        assert_eq!(payload["attachments"], serde_json::json!([moved, own]));

        // Mail that is here already stays.
        drop(fill(&place.profile("preview")));
        assert!(!move_profile(&from, &to).unwrap());
        assert!(from.join(DATABASE).is_file());
    }

    #[test]
    fn what_is_not_a_backup_changes_nothing() {
        let place = Place::new("wrong");
        let profile = place.profile("profile");
        drop(fill(&profile));
        let disk = place.0.join("disk");
        let refused = || {
            let error = stage_restore(&disk, &profile).unwrap_err();
            assert!(!profile.join(STAGED).exists() && !profile.join("restore.partial").exists());
            assert!(finish_restore(&profile).unwrap().is_none());
            error
        };
        assert!(matches!(refused(), BackupError::NoDatabase));
        fs::write(disk.join(DATABASE), "").unwrap();
        assert!(matches!(refused(), BackupError::NoDatabase));
        // A copy that stopped in the middle.
        let backup = back_up(&profile, &disk).unwrap();
        let whole = fs::read(backup.join(DATABASE)).unwrap();
        fs::write(disk.join(DATABASE), &whole[..whole.len() / 2]).unwrap();
        assert!(matches!(refused(), BackupError::Damaged));
        assert_eq!(
            rows(&profile, "SELECT subject FROM messages"),
            ["one", "two"]
        );

        // The earlier app's name, from a newer version.
        fs::remove_file(disk.join(DATABASE)).unwrap();
        fs::write(disk.join(LEGACY_DATABASE), whole).unwrap();
        stage_restore(&disk, &profile).unwrap();
        fs::remove_dir_all(profile.join(STAGED)).unwrap();
        let db = Connection::open(disk.join(LEGACY_DATABASE)).unwrap();
        db.execute(
            "INSERT INTO schema_migrations(version, name) VALUES (999, 'x')",
            [],
        )
        .unwrap();
        drop(db);
        let newer = refused();
        assert!(matches!(
            newer,
            BackupError::Store(StoreError::IncompatibleHistory)
        ));
    }
}
