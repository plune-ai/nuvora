import { useMemo, useState } from 'react'
import { buildEmailDocument, hasRemoteImages } from './reading'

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
  const doc = useMemo(
    () => buildEmailDocument({ html, text, allowRemoteImages: showImages }),
    [html, text, showImages]
  )

  return (
    <div className="msg-body">
      {remote && !showImages ? (
        <div className="msg-body__banner">
          <span>Remote images are blocked to protect your privacy.</span>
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
