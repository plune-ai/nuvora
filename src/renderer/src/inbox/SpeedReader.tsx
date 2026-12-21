import { useEffect, useMemo, useRef, useState } from 'react'
import Icon from './icons'
import { buildSpeedWords, intervalFor, progressOf, type SpeedWord } from './speed-reader'

/**
 * The Speed Reader overlay (#55): flashes the message's words one at a time, RSVP-style.
 *
 * A full-screen overlay over the reading pane — this is a focused, timed activity, not
 * something to half-attend. The word list builds once from the fetched body; a single
 * timer advances through it, pacing each word by its weight (sentence ends pause, long
 * words hold). Space toggles play/pause, Escape closes, the slider sets words per minute.
 */

const MIN_WPM = 200
const MAX_WPM = 800
const DEFAULT_WPM = 400

export interface SpeedReaderProps {
  /** The fetched plaintext body to read. */
  text: string
  onClose: () => void
}

export function SpeedReader({ text, onClose }: SpeedReaderProps): React.JSX.Element {
  const words: SpeedWord[] = useMemo(() => buildSpeedWords(text), [text])
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [wpm, setWpm] = useState(DEFAULT_WPM)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
      if (e.key === ' ') {
        e.preventDefault()
        setPlaying((p) => !p)
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    if (!playing || index >= words.length) return
    const word = words[index]
    timer.current = setTimeout(() => setIndex((i) => i + 1), intervalFor(word, wpm))
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [playing, index, words, wpm])

  const done = index >= words.length
  const current = words[Math.min(index, words.length - 1)]

  return (
    <div className="speed-reader" role="dialog" aria-modal="true" aria-label="Speed reader">
      <header className="speed-reader__head">
        <button
          type="button"
          className="thread-view__back"
          onClick={onClose}
          aria-label="Close speed reader"
        >
          <Icon name="close" size={15} />
        </button>
        <span className="speed-reader__wpm">{wpm} wpm</span>
        <span className="speed-reader__progress-label">
          {done ? 'Done' : `${index + 1} / ${words.length}`}
        </span>
      </header>
      <div className="speed-reader__stage" onClick={() => setPlaying((p) => !p)}>
        {done ? (
          <p className="speed-reader__done">Done — {words.length} words.</p>
        ) : (
          <span
            className={`speed-reader__word${current.word === '¶' ? ' speed-reader__word--beat' : ''}`}
          >
            {current.word === '¶' ? '¶' : current.word}
          </span>
        )}
      </div>
      <footer className="speed-reader__controls">
        <button
          type="button"
          className="speed-reader__play"
          onClick={() => (done ? (setIndex(0), setPlaying(true)) : setPlaying((p) => !p))}
          aria-label={done ? 'Restart' : playing ? 'Pause' : 'Play'}
        >
          <Icon name={done ? 'refresh' : playing ? 'close' : 'send'} size={18} />
        </button>
        <input
          type="range"
          className="speed-reader__slider"
          min={MIN_WPM}
          max={MAX_WPM}
          step={25}
          value={wpm}
          aria-label="Words per minute"
          onChange={(e) => setWpm(Number(e.target.value))}
        />
        <div className="speed-reader__bar" aria-hidden="true">
          <div
            className="speed-reader__bar-fill"
            style={{ width: `${progressOf(index, words.length) * 100}%` }}
          />
        </div>
      </footer>
    </div>
  )
}

export default SpeedReader
