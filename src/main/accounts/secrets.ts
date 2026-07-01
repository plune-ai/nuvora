import { safeStorage } from 'electron'

/**
 * safeStorage-backed secret holder — a deliberate stub for #20.
 *
 * ponytail: in-memory only. It proves the OS-keychain encryption path end to end,
 * but does NOT persist. Durable on-disk storage, keyed lookup and account-removal
 * cleanup are SecretStore (#24/#72). Restarting the app forgets every secret,
 * which is fine until sync (#26) actually needs the password to reconnect.
 */
const secrets = new Map<number, Buffer>()

/** Encrypt and hold the account password. Falls back to plaintext when the OS
 * keychain is unavailable (headless Linux/CI) so onboarding still works. */
export function storeSecret(accountId: number, plaintext: string): void {
  const blob = safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(plaintext)
    : Buffer.from(plaintext, 'utf8')
  secrets.set(accountId, blob)
}
