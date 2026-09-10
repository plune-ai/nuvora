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

const SHAPES = {
  mail: [
    { r: [2, 4, 20, 16, 2] as [number, number, number, number, number] },
    'm22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7'
  ],
  inbox: [
    'M22 12h-6l-2 3h-4l-2-3H2',
    'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z'
  ],
  send: ['m22 2-7 20-4-9-9-4Z', 'M22 2 11 13'],
  file: [
    'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z',
    'M14 2v4a2 2 0 0 0 2 2h4',
    'M10 9H8',
    'M16 13H8',
    'M16 17H8'
  ],
  folder: [
    'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z'
  ],
  calendar: [
    'M8 2v4',
    'M16 2v4',
    { r: [3, 4, 18, 18, 2] as [number, number, number, number, number] },
    'M3 10h18'
  ],
  clock: [{ c: [12, 12, 10] as [number, number, number] }, 'M12 6v6l4 2'],
  bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.94 1.94 0 0 0 3.4 0'],
  lock: [
    { r: [3, 11, 18, 11, 2] as [number, number, number, number, number] },
    'M7 11V7a5 5 0 0 1 10 0v4'
  ],
  shield: [
    'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z',
    'm9 12 2 2 4-4'
  ],
  paperclip: [
    'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48'
  ],
  search: [{ c: [11, 11, 8] as [number, number, number] }, 'm21 21-4.3-4.3'],
  settings: [
    'M20 7h-9',
    'M14 17H5',
    { c: [17, 17, 3] as [number, number, number] },
    { c: [7, 7, 3] as [number, number, number] }
  ],
  moon: ['M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z'],
  sun: [
    { c: [12, 12, 4] as [number, number, number] },
    'M12 2v2',
    'M12 20v2',
    'm4.93 4.93 1.41 1.41',
    'm17.66 17.66 1.41 1.41',
    'M2 12h2',
    'M20 12h2',
    'm6.34 17.66-1.41 1.41',
    'm19.07 4.93-1.41 1.41'
  ],
  monitor: [
    { r: [2, 3, 20, 14, 2] as [number, number, number, number, number] },
    'M8 21h8',
    'M12 17v4'
  ],
  chevronRight: ['m9 18 6-6-6-6'],
  chevronLeft: ['m15 18-6-6 6-6'],
  chevronDown: ['m6 9 6 6 6-6'],
  check: ['M20 6 9 17l-5-5'],
  close: ['M18 6 6 18', 'm6 6 12 12'],
  plus: ['M5 12h14', 'M12 5v14'],
  refresh: [
    'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8',
    'M21 3v5h-5',
    'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16',
    'M8 16H3v5'
  ],
  alert: [{ c: [12, 12, 10] as [number, number, number] }, 'M12 8v4', 'M12 16h.01'],
  info: [{ c: [12, 12, 10] as [number, number, number] }, 'M12 16v-4', 'M12 8h.01'],
  user: [
    'M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2',
    { c: [12, 7, 4] as [number, number, number] }
  ],
  pin: [
    'M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0',
    { c: [12, 10, 3] as [number, number, number] }
  ],
  star: ['M12 2.5 15 8.7l6.8 1-4.9 4.8 1.2 6.8-6.1-3.2-6.1 3.2 1.2-6.8L2.2 9.7l6.8-1z'],
  trash: [
    'M3 6h18',
    'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6',
    'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'
  ],
  sparkles: [
    'M12 2.4 13.6 8 19.2 9.6 13.6 11.2 12 16.8 10.4 11.2 4.8 9.6 10.4 8z',
    'M18.5 15.5 19.3 18l2.5.8-2.5.8-.8 2.5-.8-2.5-2.5-.8 2.5-.8z'
  ],
  atSign: [
    { c: [12, 12, 4] as [number, number, number] },
    'M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-3.92 7.94'
  ],
  // The lane canon names alarm-clock, shopping-bag and plane. Without them Snoozed borrowed
  // Waiting's clock and Travel borrowed the Signatures pin, so two sidebar rows read alike.
  alarmClock: [
    { c: [12, 13, 8] as [number, number, number] },
    'M12 9v4l2 2',
    'M5 3 2 6',
    'm22 6-3-3',
    'M6.38 18.7 4 21',
    'M17.64 18.67 20 21'
  ],
  image: [
    { r: [3, 3, 18, 18, 2] as [number, number, number, number, number] },
    { c: [9, 9, 2] as [number, number, number] },
    'm21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21'
  ],
  music: [
    'M9 18V5l12-2v13',
    { c: [6, 18, 3] as [number, number, number] },
    { c: [18, 16, 3] as [number, number, number] }
  ],
  film: [
    { r: [3, 3, 18, 18, 2] as [number, number, number, number, number] },
    'M7 3v18',
    'M17 3v18',
    'M3 12h18',
    'M3 7.5h4',
    'M3 16.5h4',
    'M17 7.5h4',
    'M17 16.5h4'
  ],
  package: [
    'm7.5 4.27 9 5.15',
    'M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z',
    'm3.3 7 8.7 5 8.7-5',
    'M12 22V12'
  ],
  shoppingBag: [
    'M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z',
    'M3 6h18',
    'M16 10a4 4 0 0 1-8 0'
  ],
  plane: [
    'M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z'
  ]
} satisfies Record<string, Shape[]>

export type IconName = keyof typeof SHAPES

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
