import { useMemo, useState } from 'react'
import { buildEmailDocument, hasRemoteImages } from './reading'
import { detectTrackers } from './privacy'

export interface BodyFrameProps {
  html: string | null
  text: string | null
}

/**
 * Renders one email body inside a sandboxed iframe (#29).
 *
 * The body HTML is never touched by the app DOM: {@link buildEmailDocument} wraps it in a full
 * document with a strict `<meta>` CSP, and the `sandbox=""` attribute (no allow-scripts /
 * allow-same-origin) gives it an opaque origin with scripts, forms and navigation disabled. Remote
 * images are blocked by the CSP until the user opts in; `srcDoc` re-renders with the wider policy.
 */
function BodyFrame({ html, text }: BodyFrameProps): React.JSX.Element {
  const [showImages, setShowImages] = useState(false)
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
          <button type="button" className="msg-body__show" onClick={() => setShowImages(true)}>
            Show images
          </button>
        </div>
      ) : null}
      {/* sandbox="" = maximally locked down; the CSP inside `doc` is defence in depth. */}
      <iframe className="msg-body__frame" title="Message content" sandbox="" srcDoc={doc} />
    </div>
  )
}

export default BodyFrame
