import { describe, it, expect, vi } from 'vitest'

// secrets.ts imports electron's safeStorage at module load; stub it. Every test
// injects a fake Encryptor, so this mock is never actually called.
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => Buffer.from(b).toString('utf8')
  }
}))

import { createSecretStore, type Encryptor } from '../src/main/accounts/secrets'
import type { SecretsRepo } from '../src/main/db/dao'

/** In-memory SecretsRepo with spies, standing in for dao.secrets. */
function fakeSecrets(): SecretsRepo & {
  putSpy: ReturnType<typeof vi.fn>
  removeSpy: ReturnType<typeof vi.fn>
} {
  const rows = new Map<number, Uint8Array>()
  const putSpy = vi.fn((id: number, blob: Uint8Array) => {
    rows.set(id, blob)
  })
  const removeSpy = vi.fn((id: number) => rows.delete(id))
  return {
    put: putSpy,
    get: (id) => rows.get(id),
    remove: (id) => removeSpy(id),
    putSpy,
    removeSpy
  }
}

/** Reversible fake encryptor: "encrypt" prefixes enc:, "decrypt" strips it. */
function fakeEncryptor(available: boolean): Encryptor {
  return {
    isAvailable: () => available,
    encrypt: (plaintext) => Buffer.from(`enc:${plaintext}`, 'utf8'),
    decrypt: (ciphertext) => Buffer.from(ciphertext).toString('utf8').replace(/^enc:/, '')
  }
}

describe('createSecretStore — encryption available', () => {
  it('persists ciphertext via the repo and reads it back decrypted', () => {
    const secrets = fakeSecrets()
    const store = createSecretStore(secrets, fakeEncryptor(true))
    store.set(1, 'hunter2')
    expect(secrets.putSpy).toHaveBeenCalledOnce()
    expect(Buffer.from(secrets.get(1)!).toString('utf8')).toBe('enc:hunter2') // ciphertext, not plaintext
    expect(store.get(1)).toBe('hunter2') // round-trips
  })

  it('returns null when no secret is stored', () => {
    const store = createSecretStore(fakeSecrets(), fakeEncryptor(true))
    expect(store.get(99)).toBeNull()
  })

  it('remove clears the repo row', () => {
    const secrets = fakeSecrets()
    const store = createSecretStore(secrets, fakeEncryptor(true))
    store.set(1, 'x')
    store.remove(1)
    expect(secrets.removeSpy).toHaveBeenCalledWith(1)
    expect(store.get(1)).toBeNull()
  })
})

describe('createSecretStore — encryption unavailable', () => {
  it('never writes to the repo (no plaintext at rest) and uses the memory tier', () => {
    const secrets = fakeSecrets()
    const store = createSecretStore(secrets, fakeEncryptor(false))
    store.set(1, 'hunter2')
    expect(secrets.putSpy).not.toHaveBeenCalled()
    expect(store.get(1)).toBe('hunter2') // from memory
  })

  it('remove clears the memory tier', () => {
    const store = createSecretStore(fakeSecrets(), fakeEncryptor(false))
    store.set(1, 'x')
    store.remove(1)
    expect(store.get(1)).toBeNull()
  })
})
