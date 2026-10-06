import { SHAPES } from './icon-shapes'
import type { IconName } from './icon-shapes'

export type { IconName }
/**
 * Line icons, Lucide geometry, inlined.
 *
 * The design system asks for Lucide thin-stroke icons and flags them as its own
 * substitution for an icon set the concept art never had. Shipping a dependency for
 * ~25 glyphs is not worth it, and a local-first client should not pull them from a
 * CDN either (the CSP is `img-src 'self' data: https:` but `font-src 'self' data:`),
 * so the paths live here. Stroke is 1.75 — Lucide's 2 reads heavy at 14–16px, and
 * "calm" is the brief.
 *
 * Add a glyph by adding one entry to `SHAPES`; `IconName` follows from it.
 */

/** A shape in Lucide's 24×24 viewBox: a path, a circle, or a rounded rect. */
type Shape =
  string | { c: [number, number, number] } | { r: [number, number, number, number, number] }

/**
 * @param name Which glyph to draw.
 * @param size Square size in px — 16 in list rows and buttons, 20 in headers.
 */
function Icon({
  name,
  size = 16,
  className
}: {
  name: IconName
  size?: number
  className?: string
}): React.JSX.Element {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {(SHAPES[name] as Shape[]).map((shape, i) =>
        typeof shape === 'string' ? (
          <path key={i} d={shape} />
        ) : 'c' in shape ? (
          <circle key={i} cx={shape.c[0]} cy={shape.c[1]} r={shape.c[2]} />
        ) : (
          <rect
            key={i}
            x={shape.r[0]}
            y={shape.r[1]}
            width={shape.r[2]}
            height={shape.r[3]}
            rx={shape.r[4]}
          />
        )
      )}
    </svg>
  )
}

export default Icon
