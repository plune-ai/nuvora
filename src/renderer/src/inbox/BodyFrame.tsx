import { useMemo, useState } from 'react'
import { buildEmailDocument, hasRemoteImages } from './reading'
import { detectTrackers } from './privacy'
import { isShownFor, isTrustedSender, markShownFor, trustSender } from './privacy-prefs'

export interface BodyFrameProps {
  html: string | null
  text: string | null
  /** The message's local id — the per-message "images shown" memory key (#54). */
  messageId?: number
  /** The sender's address — a trusted sender's images load without asking (#54). */
  fromAddress?: string | null
}

/**
 * Renders one email body inside a sandboxed iframe (#29).
 *
 * The body HTML is never touched by the app DOM: {@link buildEmailDocument} wraps it in a full
 * document with a strict `<meta>` CSP, and the `sandbox=""` attribute (no allow-scripts /
 * allow-same-origin) gives it an opaque origin with scripts, forms and navigation disabled. Remote
 * images are blocked by the CSP until the user opts in; `srcDoc` re-renders with the wider policy.
 * #54 adds the Privacy Hub preferences to that opt-in: a message the user already loaded images
 * for remembers, and a trusted sender's images load without asking at all.
 */
function BodyFrame({ html, text, messageId, fromAddress }: BodyFrameProps): React.JSX.Element {
  const storage = window.localStorage
  // A trusted sender skips the ask entirely; a message the user already opened loads at once.
  const [trusted] = useState(() => isTrustedSender(storage, fromAddress ?? null))
  const [showImages, setShowImages] = useState(
    () => (messageId != null && isShownFor(storage, messageId)) || trusted
  )
  const remote = useMemo(() => hasRemoteImages(html), [html])
  // #53: classify what's blocked — a tracking pixel gets named as such, not lumped
  // in with ordinary remote images the sender legitimately wants displayed.
  const trackers = useMemo(() => detectTrackers(html), [html])
  const doc = useMemo(
    () => buildEmailDocument({ html, text, allowRemoteImages: showImages }),
    [html, text, showImages]
  )

  return (
    <div className="msg-body">
      {remote && !showImages ? (
        <div className="msg-body__banner">
          <span>
            {trackers.pixels > 0
              ? `Blocked ${trackers.pixels} tracking pixel${trackers.pixels === 1 ? '' : 's'}` +
                (trackers.hosts.length > 0 ? ` (${trackers.hosts.join(', ')})` : '') +
                ' — loading images would tell the sender you opened this mail.'
              : 'Remote images are blocked to protect your privacy.'}
          </span>
          <button
            type="button"
            className="msg-body__show"
            onClick={() => {
              setShowImages(true)
              if (messageId != null) markShownFor(window.localStorage, messageId)
            }}
          >
            Show images
          </button>
          {messageId != null && fromAddress ? (
            <button
              type="button"
              className="msg-body__show msg-body__show--trust"
              onClick={() => {
                trustSender(window.localStorage, fromAddress)
                setShowImages(true)
              }}
            >
              Always for {fromAddress}
            </button>
          ) : null}
        </div>
      ) : null}
      {/* sandbox="" = maximally locked down; the CSP inside `doc` is defence in depth. */}
      <iframe className="msg-body__frame" title="Message content" sandbox="" srcDoc={doc} />
    </div>
  )
}

export default BodyFrame
