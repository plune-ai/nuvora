import { safeStorage } from 'electron'
import type { SecretsRepo } from '@main/db/dao'

/**
 * Durable, encrypted-at-rest secret storage (#24).
 *
 * Replaces the #20 in-memory stub. Each account's credential blob (IMAP/SMTP
 * password or OAuth token bundle) is encrypted with the OS keychain via
 * `safeStorage` and persisted as a BLOB in `account_secrets` (see dao.secrets).
 * The decryption key lives in the keychain, never on disk.
 *
 * The crypto is injected (`Encryptor`) so the tier logic runs under Vitest with
 * no Electron; the real safeStorage round-trip is covered by scripts/db-smoke.mjs.
 *
 * Out of scope (own issues): consuming `get()` for XOAUTH2 IMAP/SMTP + refresh (#25).
 */

/** The slice of Electron `safeStorage` this module needs; faked in tests. */
export interface Encryptor {
  isAvailable(): boolean
  encrypt(plaintext: string): Buffer
  decrypt(ciphertext: Uint8Array): string
}

/** Default encryptor wrapping Electron `safeStorage` (DPAPI / Keychain). */
const safeStorageEncryptor: Encryptor = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (plaintext) => safeStorage.encryptString(plaintext),
  decrypt: (ciphertext) => safeStorage.decryptString(Buffer.from(ciphertext))
}

export interface SecretStore {
  /** Encrypt + persist, or hold in memory when the keychain is unavailable. */
  set(accountId: number, plaintext: string): void
  /** Decrypt the stored secret, or null if none. */
  get(accountId: number): string | null
  /** Forget an account's secret (DB row + any in-memory copy). */
  remove(accountId: number): void
}

/**
 * Build a SecretStore over a secrets repo. When the OS keychain is unavailable
 * (headless Linux / CI) secrets are kept in a session-only in-memory map and
 * NEVER written to disk in plaintext — persisted rows are always ciphertext.
 */
export function createSecretStore(
  secrets: SecretsRepo,
  encryptor: Encryptor = safeStorageEncryptor
): SecretStore {
  // Fallback tier: populated only when encryption is unavailable. Never persisted.
  const memory = new Map<number, string>()
  return {
    set(accountId, plaintext) {
      if (encryptor.isAvailable()) {
        secrets.put(accountId, encryptor.encrypt(plaintext))
        memory.delete(accountId)
      } else {
        // ponytail: session-only; the DoD forbids plaintext at rest.
        memory.set(accountId, plaintext)
      }
    },
    get(accountId) {
      if (encryptor.isAvailable()) {
        const blob = secrets.get(accountId)
        return blob ? encryptor.decrypt(blob) : null
      }
      return memory.get(accountId) ?? null
    },
    remove(accountId) {
      secrets.remove(accountId)
      memory.delete(accountId)
    }
  }
}
