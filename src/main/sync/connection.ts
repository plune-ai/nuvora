/**
 * Open a live, authenticated IMAP connection for a stored account (#77).
 *
 * The first piece of the sync engine that keeps a connection *open* — the existing
 * IMAP users (oauth-connect, probe) log out immediately after a credential check.
 * Branches on the account's auth type: OAuth accounts get a SASL XOAUTH2 access
 * token from the AuthProvider (auto-refreshed near expiry, #25); password accounts
 * use the stored password (#90). The caller owns the returned client's lifecycle —
 * it must `logout()` (or `close()`) it.
 *
 * The client factory and token call are injectable, so the auth branching is
 * unit-tested with no real socket, network or Electron.
 */
import { ImapFlow } from 'imapflow'
import type { Account } from '@main/db/models'
import type { SecretStore } from '@main/accounts/secrets'
import { getAccessToken } from '@main/accounts/auth-provider'

/** Mirrors the connect timeouts used by the credential probes (oauth-connect / probe). */
const CONNECT_TIMEOUT_MS = 10_000

/**
 * How long imapflow holds a single IDLE before breaking and re-issuing it (#86). RFC 2177 says
 * a client SHOULD renew IDLE at least every 29 min; many servers/NATs drop an idle socket sooner,
 * so we refresh well under that. Inert for the sweep connection (it runs commands then logs out
 * and never idles this long); it keeps the push watcher's IDLE alive across the server timeout.
 */
const IDLE_KEEPALIVE_MS = 9 * 60_000

type ImapOptions = ConstructorParameters<typeof ImapFlow>[0]

export interface OpenImapDeps {
  getAccessToken?: typeof getAccessToken
  createClient?: (options: ImapOptions) => ImapFlow
}

/** Resolve the SASL auth block for the account: XOAUTH2 token or stored password. */
async function buildAuth(
  account: Account,
  store: SecretStore,
  getToken: typeof getAccessToken
): Promise<ImapOptions['auth']> {
  if (account.auth_type === 'oauth2') {
    const token = await getToken(account, store)
    return { user: token.user, accessToken: token.accessToken }
  }
  const password = store.get(account.id)
  if (!password) throw new Error(`No stored password for account ${account.id}`)
  return { user: account.email, pass: password }
}

/**
 * Connect and log in, returning the open `ImapFlow`. The caller must `logout()`
 * (or `close()`) it — this is the held-open connection the sync engine drives, not
 * a one-shot probe. Malformed rows (a null host/port) surface as a connect failure,
 * matching oauth-connect's handling.
 */
export async function openImap(
  account: Account,
  store: SecretStore,
  deps: OpenImapDeps = {}
): Promise<ImapFlow> {
  const createClient = deps.createClient ?? ((options) => new ImapFlow(options))
  const auth = await buildAuth(account, store, deps.getAccessToken ?? getAccessToken)

  const client = createClient({
    host: account.imap_host ?? '',
    port: account.imap_port ?? 0,
    secure: !!account.imap_secure,
    auth,
    logger: false,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    // Enable QRESYNC where the server supports it (a no-op otherwise). This makes the
    // incremental CHANGEDSINCE fetch also report expunged UIDs via VANISHED (EARLIER) and
    // carry UIDs on EXPUNGE — the cheap deletion-detection path for #84. Servers without
    // QRESYNC (Gmail, Yahoo) fall back to a UID-set comparison in incrementalSyncFolder.
    qresync: true,
    // Break and re-issue IDLE every IDLE_KEEPALIVE_MS so the push watcher (#85) keeps its
    // IDLE fresh across the server's ~29-min timeout (#86); the sweep connection never idles
    // this long, so it's inert there.
    maxIdleTime: IDLE_KEEPALIVE_MS
  })
  await client.connect()
  return client
}
