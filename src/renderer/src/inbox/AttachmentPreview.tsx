import { useEffect, useState } from 'react'
import type { AttachmentSearchResult } from '@shared/ipc'
import { attachmentIcon, attachmentName, decodeTextDataUrl, previewKind } from './attachments'
import { formatBytes } from './reading'
import { errorText } from './util'
import Icon, { type IconName } from './icons'

type PreviewState =
  | { status: 'loading' }
  | { status: 'image'; dataUrl: string }
  | { status: 'text'; text: string }
  | { status: 'unsupported' } // type that can't render inline (PDF, media, archive, oversized)
  | { status: 'unavailable' } // a previewable type whose bytes couldn't be fetched (offline/gone)
  | { status: 'error'; message: string }

export interface AttachmentPreviewProps {
  attachment: AttachmentSearchResult
  /** Jump to the attachment's message (opens the reading pane in its place). */
  onJump: (messageId: number) => void
  /** Save the attachment to disk (reuses the #29 download path). */
  onDownload: (attachmentId: number) => void
  onClose: () => void
}

/**
 * Inline preview of a search hit (#34). Images render as an `<img>` (a data: URL — the app CSP
 * allows `img-src data:` but not `blob:`), text as a `<pre>`; everything else — PDF, media,
 * archives, oversized parts, or bytes that couldn't be fetched — shows a metadata card. Fetching
 * the bytes may trigger a body fetch on first open (#80). The parent keys this by `attachment.id`,
 * so switching hits remounts with fresh state (no synchronous reset in the effect).
 */
function AttachmentPreview({
  attachment,
  onJump,
  onDownload,
  onClose
}: AttachmentPreviewProps): React.JSX.Element {
  const kind = previewKind(attachment.mimeType, attachment.size)
  // Seed non-previewable types straight to the card so no fetch runs and no setState hits the
  // effect body synchronously (the repo's react-hooks/set-state-in-effect rule).
  const [state, setState] = useState<PreviewState>(() =>
    kind === 'none' ? { status: 'unsupported' } : { status: 'loading' }
  )

  useEffect(() => {
    if (kind === 'none') return
    let active = true
    window.mailAPI
      .attachmentBytes(attachment.id)
      .then((bytes) => {
        if (!active) return
        if (!bytes) {
          setState({ status: 'unavailable' }) // no stored file even after the fetch, or over the cap
        } else if (kind === 'image') {
          setState({ status: 'image', dataUrl: bytes.dataUrl })
        } else {
          setState({ status: 'text', text: decodeTextDataUrl(bytes.dataUrl) })
        }
      })
      .catch((e) => {
        if (active) setState({ status: 'error', message: errorText(e) })
      })
    return () => {
      active = false
    }
  }, [attachment.id, kind])

  const name = attachmentName(attachment.filename)
  const size = formatBytes(attachment.size)

  return (
    <section className="attach-preview" aria-label="Attachment preview">
      <header className="attach-preview__header">
        <button
          type="button"
          className="attach-preview__close"
          onClick={onClose}
          aria-label="Close preview"
        >
          <Icon name="close" size={15} />
        </button>
        <span className="attach-preview__icon" aria-hidden="true">
          <Icon name={attachmentIcon(attachment.mimeType)} size={15} />
        </span>
        <span className="attach-preview__name" title={name}>
          {name}
        </span>
        {size ? <span className="attach-preview__size">{size}</span> : null}
      </header>
      <div className="attach-preview__body">
        <PreviewBody state={state} name={name} icon={attachmentIcon(attachment.mimeType)} />
      </div>
      <footer className="attach-preview__actions">
        <button
          type="button"
          className="attach-preview__action"
          onClick={() => onJump(attachment.messageId)}
        >
          Open message
        </button>
        <button
          type="button"
          className="attach-preview__action"
          onClick={() => onDownload(attachment.id)}
        >
          Download
        </button>
      </footer>
    </section>
  )
}

/** The preview body per state — kept apart so the frame (header/actions) stays constant across loads. */
function PreviewBody({
  state,
  name,
  icon
}: {
  state: PreviewState
  name: string
  icon: IconName
}): React.JSX.Element {
  if (state.status === 'loading') {
    return (
      <div className="attach-preview__state" role="status" aria-live="polite">
        <span className="inbox-state__spinner" aria-hidden="true" />
        <span>Loading preview…</span>
      </div>
    )
  }
  if (state.status === 'error') {
    return (
      <div className="attach-preview__state" role="alert">
        <span>Couldn’t load this attachment.</span>
        <span className="inbox-state__detail">{state.message}</span>
      </div>
    )
  }
  if (state.status === 'image') {
    return <img className="attach-preview__image" src={state.dataUrl} alt={name} />
  }
  if (state.status === 'text') {
    return <pre className="attach-preview__text">{state.text}</pre>
  }
  // unsupported (type can't render inline) vs unavailable (previewable, but the bytes wouldn't load).
  // Both keep the download/open actions below; only the copy differs so the reason isn't misleading.
  const message =
    state.status === 'unsupported'
      ? 'No inline preview for this file type.'
      : 'Preview unavailable.'
  const detail =
    state.status === 'unsupported'
      ? 'Use Download to open it in another app.'
      : 'The file may not have finished downloading — try Download.'
  return (
    <div className="attach-preview__state">
      <span className="attach-preview__fallback-icon" aria-hidden="true">
        <Icon name={icon} size={28} />
      </span>
      <span>{message}</span>
      <span className="inbox-state__detail">{detail}</span>
    </div>
  )
}

export default AttachmentPreview
