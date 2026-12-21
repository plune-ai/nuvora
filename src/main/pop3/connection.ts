import { getAccessToken } from '@main/accounts/auth-provider'
import type { SecretStore } from '@main/accounts/secrets'
import type { Account } from '@main/db/models'
import { connectPop3, type Pop3Client, type Pop3ConnectOptions } from './client'

/**
 * Open a live, authenticated POP3 connection for a stored account (#91).
 *
 * The POP3 twin of `openImap` (same seams, same credential rules): OAuth accounts get
 * a fresh access token from the AuthProvider (#25) and auth via `AUTH PLAIN` carrying
 * the SASL XOAUTH2 blob — base64(`user=<email>\x01auth=Bearer <token>\x01\x01`), which
 * is Gmail's POP3 OAuth path; password accounts use the stored password (#90). The
 * caller owns the client's lifecycle (`quit()` / `close()`).
 *
 * The POP3 server rides the account's `imap_host/port/secure` columns — POP3 is a
 * receive protocol, so those fields are "receive server" for a pop3 account (SMTP
 * keeps its own columns for sending).
 */
export async function openPop3(
  account: Account,
  store: SecretStore,
  deps: { getAccessToken?: typeof getAccessToken } = {}
): Promise<Pop3Client> {
  const options: Pop3ConnectOptions = {
    host: account.imap_host ?? '',
    port: account.imap_port ?? 0,
    secure: !!account.imap_secure,
    user: account.email,
    timeoutMs: 10_000
  }
  if (account.auth_type === 'oauth2') {
    const token = await (deps.getAccessToken ?? getAccessToken)(account, store)
    // SASL XOAUTH2: `user=<email>\x01auth=Bearer <token>\x01\x01`, base64 of the whole
    // thing, handed to POP3's AUTH PLAIN as the initial response.
    const blob = Buffer.from(
      `user=${account.email}\x01auth=Bearer ${token.accessToken}\x01\x01`,
      'utf8'
    ).toString('base64')
    options.oauth2 = blob
  } else {
    const password = store.get(account.id)
    if (!password) throw new Error(`No stored password for account ${account.id}`)
    options.password = password
  }
  return connectPop3(options)
}
