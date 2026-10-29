use aes_gcm::{
    aead::{rand_core::RngCore, Aead, KeyInit, OsRng, Payload},
    Aes256Gcm, Nonce,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use std::{path::Path, time::Duration};
use zeroize::Zeroizing;

pub type Result<T> = std::result::Result<T, String>;
pub struct EncryptedVault {
    connection: Connection,
    key: Zeroizing<Vec<u8>>,
}

fn valid_namespace(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 100
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
}
fn valid_record(value: &str) -> bool {
    value.len() <= 256
        && (value == "library" || value.starts_with("asset:") || value.starts_with("secret:"))
        && !value.chars().any(|c| c.is_control())
}
fn validate(namespace: &str, id: &str) -> Result<()> {
    if !valid_namespace(namespace) || !valid_record(id) {
        return Err("INVALID_VAULT_RECORD".into());
    }
    Ok(())
}
fn aad(namespace: &str, id: &str) -> Vec<u8> {
    format!("life-scribe/v1/{namespace}/{id}").into_bytes()
}
fn open_record(key: &[u8], namespace: &str, id: &str, envelope: &[u8]) -> Result<String> {
    if envelope.len() < 29 || envelope[0] != 1 {
        return Err("VAULT_CORRUPT".into());
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "VAULT_KEY_INVALID")?;
    let plain = cipher
        .decrypt(
            Nonce::from_slice(&envelope[1..13]),
            Payload {
                msg: &envelope[13..],
                aad: &aad(namespace, id),
            },
        )
        .map_err(|_| "VAULT_CORRUPT")?;
    String::from_utf8(plain).map_err(|_| "VAULT_CORRUPT".into())
}
fn seal_record(cipher: &Aes256Gcm, namespace: &str, id: &str, value: &str) -> Result<Vec<u8>> {
    if value.len() > 64000000 {
        return Err("LOCAL_RECORD_TOO_LARGE".into());
    }
    let mut nonce = [0u8; 12];
    OsRng.fill_bytes(&mut nonce);
    let data = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: value.as_bytes(),
                aad: &aad(namespace, id),
            },
        )
        .map_err(|_| "LOCAL_STORAGE_FAILED")?;
    let mut envelope = Vec::with_capacity(data.len() + 13);
    envelope.push(1);
    envelope.extend_from_slice(&nonce);
    envelope.extend_from_slice(&data);
    Ok(envelope)
}

impl EncryptedVault {
    fn connection(path: &Path) -> Result<Connection> {
        let connection = Connection::open(path).map_err(|_| "LOCAL_STORAGE_FAILED")?;
        connection
            .busy_timeout(Duration::from_secs(5))
            .map_err(|_| "LOCAL_STORAGE_FAILED")?;
        connection.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;
            CREATE TABLE IF NOT EXISTS records (namespace TEXT NOT NULL, id TEXT NOT NULL, envelope BLOB NOT NULL, PRIMARY KEY(namespace, id));").map_err(|_| "LOCAL_STORAGE_FAILED")?;
        Ok(connection)
    }
    pub fn open(path: &Path, credential_name: &str) -> Result<Self> {
        let mut connection = Self::connection(path)?;
        let transaction = connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "LOCAL_STORAGE_FAILED")?;
        let entry = keyring::Entry::new("app.lifescribe.privatebook.desktop", credential_name)
            .map_err(|_| "SYSTEM_KEYSTORE_UNAVAILABLE")?;
        let key = match entry.get_secret() {
            Ok(key) => Zeroizing::new(key),
            Err(keyring::Error::NoEntry) => {
                let count: i64 = transaction
                    .query_row("SELECT COUNT(*) FROM records", [], |row| row.get(0))
                    .map_err(|_| "LOCAL_STORAGE_FAILED")?;
                if count > 0 {
                    return Err("VAULT_KEY_MISSING".into());
                }
                let mut key = Zeroizing::new(vec![0u8; 32]);
                OsRng.fill_bytes(&mut key);
                entry
                    .set_secret(&key)
                    .map_err(|_| "SYSTEM_KEYSTORE_UNAVAILABLE")?;
                key
            }
            Err(_) => return Err("SYSTEM_KEYSTORE_UNAVAILABLE".into()),
        };
        if key.len() != 32 {
            return Err("VAULT_KEY_INVALID".into());
        }
        transaction.commit().map_err(|_| "LOCAL_STORAGE_FAILED")?;
        Ok(Self { connection, key })
    }
    #[cfg(test)]
    fn with_key(path: &Path, key: &[u8; 32]) -> Result<Self> {
        Ok(Self {
            connection: Self::connection(path)?,
            key: Zeroizing::new(key.to_vec()),
        })
    }
    pub fn get(&self, namespace: &str, id: &str) -> Result<Option<String>> {
        validate(namespace, id)?;
        let envelope: Option<Vec<u8>> = self
            .connection
            .query_row(
                "SELECT envelope FROM records WHERE namespace=?1 AND id=?2",
                params![namespace, id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| "LOCAL_STORAGE_FAILED")?;
        let Some(envelope) = envelope else {
            return Ok(None);
        };
        open_record(&self.key, namespace, id, &envelope).map(Some)
    }
    #[cfg(test)]
    pub fn commit(
        &mut self,
        namespace: &str,
        entries: Vec<(String, String)>,
        removed: Vec<String>,
    ) -> Result<()> {
        self.commit_checked(namespace, entries, removed, None)
    }
    pub fn commit_checked(
        &mut self,
        namespace: &str,
        entries: Vec<(String, String)>,
        removed: Vec<String>,
        expected_library: Option<Option<&str>>,
    ) -> Result<()> {
        if !valid_namespace(namespace) {
            return Err("INVALID_VAULT_RECORD".into());
        }
        let cipher = Aes256Gcm::new_from_slice(&self.key).map_err(|_| "VAULT_KEY_INVALID")?;
        let mut encrypted = Vec::with_capacity(entries.len());
        for (id, value) in entries {
            validate(namespace, &id)?;
            let envelope = seal_record(&cipher, namespace, &id, &value)?;
            encrypted.push((id, envelope));
        }
        for id in &removed {
            validate(namespace, id)?;
        }
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "LOCAL_STORAGE_FAILED")?;
        if let Some(expected) = expected_library {
            let raw: Option<Vec<u8>> = transaction
                .query_row(
                    "SELECT envelope FROM records WHERE namespace=?1 AND id='library'",
                    [namespace],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|_| "LOCAL_STORAGE_FAILED")?;
            let actual = raw
                .as_deref()
                .map(|value| open_record(&self.key, namespace, "library", value))
                .transpose()?;
            if actual.as_deref() != expected {
                return Err("VAULT_WRITE_CONFLICT".into());
            }
        }
        for (id, envelope) in encrypted {
            transaction.execute("INSERT INTO records(namespace,id,envelope) VALUES (?1,?2,?3) ON CONFLICT(namespace,id) DO UPDATE SET envelope=excluded.envelope", params![namespace,id,envelope]).map_err(|_| "LOCAL_STORAGE_FAILED")?;
        }
        for id in removed {
            transaction
                .execute(
                    "DELETE FROM records WHERE namespace=?1 AND id=?2",
                    params![namespace, id],
                )
                .map_err(|_| "LOCAL_STORAGE_FAILED")?;
        }
        transaction.commit().map_err(|_| "LOCAL_STORAGE_FAILED")?;
        Ok(())
    }
    pub fn secret_if_absent(
        &mut self,
        namespace: &str,
        id: &str,
        proposed: &str,
    ) -> Result<String> {
        validate(namespace, id)?;
        if !id.starts_with("secret:") || proposed.len() > 16384 {
            return Err("INVALID_VAULT_RECORD".into());
        }
        let cipher = Aes256Gcm::new_from_slice(&self.key).map_err(|_| "VAULT_KEY_INVALID")?;
        let encrypted = seal_record(&cipher, namespace, id, proposed)?;
        let transaction = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| "LOCAL_STORAGE_FAILED")?;
        let raw: Option<Vec<u8>> = transaction
            .query_row(
                "SELECT envelope FROM records WHERE namespace=?1 AND id=?2",
                params![namespace, id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| "LOCAL_STORAGE_FAILED")?;
        let selected = if let Some(raw) = raw {
            open_record(&self.key, namespace, id, &raw)?
        } else {
            transaction
                .execute(
                    "INSERT INTO records(namespace,id,envelope) VALUES (?1,?2,?3)",
                    params![namespace, id, encrypted],
                )
                .map_err(|_| "LOCAL_STORAGE_FAILED")?;
            proposed.to_owned()
        };
        transaction.commit().map_err(|_| "LOCAL_STORAGE_FAILED")?;
        Ok(selected)
    }
    pub fn clear(&mut self, namespace: &str) -> Result<()> {
        if !valid_namespace(namespace) {
            return Err("INVALID_VAULT_RECORD".into());
        }
        self.connection
            .execute("DELETE FROM records WHERE namespace=?1", [namespace])
            .map_err(|_| "LOCAL_STORAGE_FAILED")?;
        self.connection
            .execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .map_err(|_| "LOCAL_STORAGE_FAILED")?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn persists_only_ciphertext_and_binds_to_record_and_namespace() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("private.db");
        let mut vault = EncryptedVault::with_key(&path, &[7; 32]).unwrap();
        vault
            .commit(
                "book",
                vec![
                    ("library".into(), "PRIVATE_ORIGINAL".into()),
                    ("asset:a".into(), "IMAGE_BYTES".into()),
                ],
                vec![],
            )
            .unwrap();
        assert_eq!(
            vault.get("book", "library").unwrap().as_deref(),
            Some("PRIVATE_ORIGINAL")
        );
        assert_eq!(vault.get("other", "library").unwrap(), None);
        vault.connection.execute("INSERT INTO records SELECT namespace,'asset:swapped',envelope FROM records WHERE id='library'", []).unwrap();
        assert_eq!(
            vault.get("book", "asset:swapped").unwrap_err(),
            "VAULT_CORRUPT"
        );
        drop(vault);
        let bytes = std::fs::read(&path).unwrap();
        assert!(!bytes.windows(16).any(|part| part == b"PRIVATE_ORIGINAL"));
        let reopened = EncryptedVault::with_key(&path, &[7; 32]).unwrap();
        assert_eq!(
            reopened.get("book", "asset:a").unwrap().as_deref(),
            Some("IMAGE_BYTES")
        );
        let wrong_key = EncryptedVault::with_key(&path, &[8; 32]).unwrap();
        assert_eq!(
            wrong_key.get("book", "library").unwrap_err(),
            "VAULT_CORRUPT"
        );
    }
    #[test]
    fn failed_transaction_rolls_back_media_and_library_together() {
        let directory = tempfile::tempdir().unwrap();
        let mut vault =
            EncryptedVault::with_key(&directory.path().join("private.db"), &[1; 32]).unwrap();
        vault
            .commit("book", vec![("library".into(), "before".into())], vec![])
            .unwrap();
        vault.connection.execute_batch("CREATE TRIGGER refuse_library BEFORE UPDATE ON records WHEN new.id='library' BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
        assert!(vault
            .commit(
                "book",
                vec![
                    ("asset:a".into(), "new-image".into()),
                    ("library".into(), "after".into())
                ],
                vec![]
            )
            .is_err());
        assert_eq!(
            vault.get("book", "library").unwrap().as_deref(),
            Some("before")
        );
        assert_eq!(vault.get("book", "asset:a").unwrap(), None);
    }
    #[test]
    fn checks_stale_library_before_changing_media_across_connections() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("private.db");
        let mut first = EncryptedVault::with_key(&path, &[1; 32]).unwrap();
        let mut second = EncryptedVault::with_key(&path, &[1; 32]).unwrap();
        first
            .commit_checked(
                "book",
                vec![
                    ("library".into(), "before".into()),
                    ("asset:keep".into(), "original".into()),
                ],
                vec![],
                Some(None),
            )
            .unwrap();
        let stale = second.get("book", "library").unwrap();
        first
            .commit_checked(
                "book",
                vec![("library".into(), "human edit".into())],
                vec![],
                Some(stale.as_deref()),
            )
            .unwrap();
        assert_eq!(
            second
                .commit_checked(
                    "book",
                    vec![
                        ("library".into(), "stale".into()),
                        ("asset:orphan".into(), "unused".into())
                    ],
                    vec!["asset:keep".into()],
                    Some(stale.as_deref())
                )
                .unwrap_err(),
            "VAULT_WRITE_CONFLICT"
        );
        assert_eq!(
            first.get("book", "library").unwrap().as_deref(),
            Some("human edit")
        );
        assert_eq!(
            first.get("book", "asset:keep").unwrap().as_deref(),
            Some("original")
        );
        assert_eq!(first.get("book", "asset:orphan").unwrap(), None);
    }
    #[test]
    fn creates_one_secret_and_allows_only_one_concurrent_initial_library() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("private.db");
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
        let mut workers = vec![];
        for label in ["first", "second"] {
            let mut vault = EncryptedVault::with_key(&path, &[1; 32]).unwrap();
            let barrier = barrier.clone();
            workers.push(std::thread::spawn(move || {
                barrier.wait();
                let secret = vault
                    .secret_if_absent("book", "secret:installation-token", label)
                    .unwrap();
                let committed = vault.commit_checked(
                    "book",
                    vec![("library".into(), label.into())],
                    vec![],
                    Some(None),
                );
                (secret, committed)
            }));
        }
        let results: Vec<_> = workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect();
        assert_eq!(results[0].0, results[1].0);
        assert_eq!(
            results.iter().filter(|(_, result)| result.is_ok()).count(),
            1
        );
        assert_eq!(
            results
                .iter()
                .filter(|(_, result)| result.as_ref().err().map(String::as_str)
                    == Some("VAULT_WRITE_CONFLICT"))
                .count(),
            1
        );
        let mut reopened = EncryptedVault::with_key(&path, &[1; 32]).unwrap();
        assert_eq!(
            reopened
                .secret_if_absent("book", "secret:installation-token", "new")
                .unwrap(),
            results[0].0
        );
        assert!(reopened
            .secret_if_absent("book", "library", "forbidden")
            .is_err());
    }
    #[test]
    fn clears_only_requested_book_and_refuses_invalid_records() {
        let directory = tempfile::tempdir().unwrap();
        let mut vault =
            EncryptedVault::with_key(&directory.path().join("private.db"), &[1; 32]).unwrap();
        for book in ["first", "second"] {
            vault
                .commit(book, vec![("library".into(), "page".into())], vec![])
                .unwrap();
        }
        vault.clear("first").unwrap();
        assert_eq!(vault.get("first", "library").unwrap(), None);
        assert_eq!(
            vault.get("second", "library").unwrap().as_deref(),
            Some("page")
        );
        assert!(vault.get("../../elsewhere", "library").is_err());
        assert!(vault
            .commit("second", vec![("arbitrary".into(), "value".into())], vec![])
            .is_err());
    }
}
