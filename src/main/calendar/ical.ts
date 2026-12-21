/**
 * iCal (RFC 5545) parsing and reply generation for calendar invitations (#50).
 *
 * Deliberately a hand-rolled subset rather than a library dependency: an email
 * invitation is one VCALENDAR carrying one VEVENT, and what the DoD needs from
 * it is the event's facts and the participants — not recurrence evaluation (a
 * recurring invite imports its first occurrence; full RRULE expansion is a
 * follow-up) or free-busy/alarms. Everything this module doesn't understand is
 * skipped, the way a parser facing the open internet must be.
 *
 * Pure throughout: no fs, no Electron, no clock — tests pin everything.
 */

/** One participant of an event (organizer included in `attendees` never — they're separate). */
export interface IcalAttendee {
  email: string
  name: string | null
  /** RFC 5545 PARTSTAT, lowercased: 'accepted' | 'declined' | 'tentative' | 'needs-action' | … */
  partStat: string | null
}

/** The organizer of an event. */
export interface IcalOrganizer {
  email: string
  name: string | null
}

/** An event as invitations carry it, reduced to what the calendar stores. */
export interface IcalEvent {
  uid: string | null
  /** RFC 5545 SEQUENCE — bumped by organizers when an invite is revised. */
  sequence: number
  title: string | null
  description: string | null
  location: string | null
  /** Epoch ms. An all-day event starts at local midnight. */
  start: number
  /** Epoch ms, exclusive — an all-day event ends at the next day's midnight (RFC 5545 VALUE=DATE). */
  end: number
  allDay: boolean
  status: 'confirmed' | 'tentative' | 'cancelled'
  organizer: IcalOrganizer | null
  attendees: IcalAttendee[]
}

/** A parsed invitation: the VCALENDAR's METHOD plus its first usable VEVENT. */
export interface IcalInvite {
  /** 'REQUEST' | 'REPLY' | 'PUBLISH' | 'CANCEL' | …; null when the file declares none. */
  method: string | null
  /** Null when the file carried no readable event (a free-busy list, say). */
  event: IcalEvent | null
}

/** One parsed iCal content line: a name, its parameters, and the value. */
interface IcalLine {
  name: string
  /** Parameter map, values unquoted, keys uppercased (RFC 5545 names are case-insensitive). */
  params: Map<string, string>
  value: string
}

/**
 * Unfold RFC 5545 long lines and split into content lines.
 *
 * A CRLF (or bare LF — real-world files are sloppy) followed by a space or tab is a
 * continuation: the whitespace is the escape, the rest joins the previous line.
 */
function unfold(text: string): string[] {
  const joined = text.replace(/\r\n[ \t]|\n[ \t]/g, '')
  return joined.split(/\r\n|\n/).filter((line) => line.length > 0)
}

/**
 * Split one content line into name, parameters and value.
 *
 * The value starts at the first `:` that isn't inside a double-quoted parameter
 * (an attendee's `CN="Doe, Jane"` contains both). The name/parameter part then
 * splits on unquoted `;`. A line with no `:` is malformed and yields null —
 * skipping it beats failing the whole file.
 */
function parseLine(line: string): IcalLine | null {
  let inQuotes = false
  let colonAt = -1
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') inQuotes = !inQuotes
    else if (ch === ':' && !inQuotes) {
      colonAt = i
      break
    }
  }
  if (colonAt === -1) return null

  const value = line.slice(colonAt + 1)
  const head = line.slice(0, colonAt)
  const params = new Map<string, string>()
  let name = head
  let part = ''
  let quoteOpen = false
  // Second scan over the head: `;` separators, again quote-aware.
  const parts: string[] = []
  for (let i = 0; i < head.length; i++) {
    const ch = head[i]
    if (ch === '"') {
      quoteOpen = !quoteOpen
      part += ch
    } else if (ch === ';' && !quoteOpen) {
      parts.push(part)
      part = ''
    } else part += ch
  }
  parts.push(part)

  for (let i = 0; i < parts.length; i++) {
    const token = parts[i]
    if (i === 0) {
      name = token.toUpperCase()
      continue
    }
    const eq = token.indexOf('=')
    if (eq === -1) continue // a bare parameter token — not one we can key on; skip it
    const key = token.slice(0, eq).toUpperCase()
    const raw = token.slice(eq + 1)
    params.set(key, raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw)
  }
  return { name, params, value }
}

/** Wall-clock components for a date(-time) literal, before any zone is applied. */
interface WallTime {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

function parseDigits(value: string, re: RegExp): WallTime | null {
  const match = re.exec(value)
  if (!match) return null
  const t: WallTime = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: match[4] ? Number(match[4]) : 0,
    minute: match[5] ? Number(match[5]) : 0,
    second: match[6] ? Number(match[6]) : 0
  }
  // Basic plausibility: month 1-12, day 1-31. `new Date` would happily roll
  // month 13 into January next year; an invitation with a broken date should
  // be dropped, not shifted into a neighbouring month.
  if (
    t.month < 1 ||
    t.month > 12 ||
    t.day < 1 ||
    t.day > 31 ||
    t.hour > 24 ||
    t.minute > 59 ||
    t.second > 60
  ) {
    return null
  }
  return t
}

const DATETIME_RE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/
const DATE_RE = /^(\d{4})(\d{2})(\d{2})$/

/**
 * The UTC offset of `timeZone` at instant `at`, in ms east of UTC.
 *
 * Uses `Intl` — the platform's own IANA database — instead of shipping one.
 * `formatToParts` gives the zone's wall clock at `at`; reassembling it as UTC
 * and subtracting yields the offset, including whatever DST was in force there.
 */
function zoneOffsetMs(timeZone: string, at: number): number | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      // hour12:false can still yield '24' for midnight on some platforms; hourCycle 'h23' is the honest 0-23 form.
      hourCycle: 'h23'
    }).formatToParts(at)
    const get = (type: string): number | null => {
      const part = parts.find((p) => p.type === type)
      return part ? Number(part.value) : null
    }
    const year = get('year')
    const month = get('month')
    const day = get('day')
    const hour = get('hour')
    const minute = get('minute')
    const second = get('second')
    if (
      year == null ||
      month == null ||
      day == null ||
      hour == null ||
      minute == null ||
      second == null
    ) {
      return null
    }
    const asUtc = Date.UTC(year, month - 1, day, hour, minute, second)
    return asUtc - Math.floor(at / 1000) * 1000
  } catch {
    // Unknown time zone — Intl throws RangeError. The caller falls back to local time.
    return null
  }
}

/**
 * Convert wall time in a named IANA zone to epoch ms.
 *
 * Two passes: the offset is read at a guess instant, refined at the corrected
 * instant — one pass can land on the wrong side of a DST transition. The
 * residual ambiguity of a fall-back "repeated hour" resolves to the earlier
 * offset, the same convention most senders assume.
 */
function zonedTimeToMs(wall: WallTime, timeZone: string): number {
  const naive = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)
  const first = zoneOffsetMs(timeZone, naive)
  if (first == null) return localTimeToMs(wall)
  const corrected = zoneOffsetMs(timeZone, naive - first)
  const offset = corrected ?? first
  return naive - offset
}

/** Wall time interpreted in the machine's own zone — the fallback for unknown zones. */
function localTimeToMs(wall: WallTime): number {
  return new Date(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second
  ).getTime()
}

/** Parse a CAL-ADDRESS value (`mailto:` URI) into email; the CN parameter carries the name. */
function parseCalAddress(value: string): { email: string; name: string | null } | null {
  const email = value.replace(/^mailto:/i, '').trim()
  if (!email) return null
  return { email, name: null }
}

/** Lowercase a PARTSTAT into stored form; unknown values pass through lowercased. */
function normalizePartStat(value: string | undefined): string | null {
  if (!value) return null
  return value.toLowerCase()
}

/** Map an RFC 5545 STATUS onto the stored event status; unknown values stay confirmed. */
function normalizeStatus(value: string | undefined): 'confirmed' | 'tentative' | 'cancelled' {
  const lowered = value?.toLowerCase()
  if (lowered === 'tentative') return 'tentative'
  if (lowered === 'cancelled') return 'cancelled'
  return 'confirmed'
}

/** One parsed DTSTART/DTEND value, before any zone is applied. */
interface Boundary {
  wall: WallTime
  allDay: boolean
  tz: string | null
  utc: boolean
}

/** Resolve a parsed DTSTART/DTEND to epoch ms — see the DTSTART case for the four value shapes. */
function boundaryToMs(boundary: Boundary): number {
  if (boundary.allDay) return localTimeToMs(boundary.wall)
  if (boundary.utc) {
    return Date.UTC(
      boundary.wall.year,
      boundary.wall.month - 1,
      boundary.wall.day,
      boundary.wall.hour,
      boundary.wall.minute,
      boundary.wall.second
    )
  }
  if (boundary.tz) return zonedTimeToMs(boundary.wall, boundary.tz)
  return localTimeToMs(boundary.wall)
}

/**
 * Parse an invitation's text and return its method plus first usable event.
 *
 * Never throws: an unparseable file yields `{ method: null, event: null }`, which
 * the importer reports as "not a readable invitation" — the attachment stays
 * downloadable, so nothing is lost by refusing to guess.
 */
export function parseIcal(text: string): IcalInvite {
  let method: string | null = null
  let event: IcalEvent | null = null
  let current: {
    uid: string | null
    sequence: number
    title: string | null
    description: string | null
    location: string | null
    start: { wall: WallTime; allDay: boolean; tz: string | null; utc: boolean } | null
    end: { wall: WallTime; allDay: boolean; tz: string | null; utc: boolean } | null
    status: 'confirmed' | 'tentative' | 'cancelled'
    organizer: IcalOrganizer | null
    attendees: IcalAttendee[]
  } | null = null

  for (const rawLine of unfold(text)) {
    const line = parseLine(rawLine)
    if (!line) continue

    if (line.name === 'BEGIN' && line.value.trim().toUpperCase() === 'VEVENT') {
      current = {
        uid: null,
        sequence: 0,
        title: null,
        description: null,
        location: null,
        start: null,
        end: null,
        status: 'confirmed',
        organizer: null,
        attendees: []
      }
      continue
    }
    if (line.name === 'END' && line.value.trim().toUpperCase() === 'VEVENT') {
      if (current && current.start && !event) {
        const startMs = boundaryToMs(current.start)
        // A missing or backwards DTEND means an instant, not a negative event — clamp to start.
        let endMs = startMs
        if (current.end) endMs = Math.max(boundaryToMs(current.end), startMs)
        event = {
          uid: current.uid,
          sequence: current.sequence,
          title: current.title,
          description: current.description,
          location: current.location,
          start: startMs,
          end: endMs,
          allDay: current.start.allDay,
          status: current.status,
          organizer: current.organizer,
          attendees: current.attendees
        }
      }
      current = null
      continue
    }

    if (current) {
      switch (line.name) {
        case 'UID':
          current.uid = line.value.trim() || null
          break
        case 'SEQUENCE': {
          const seq = Number(line.value.trim())
          current.sequence = Number.isFinite(seq) && seq >= 0 ? Math.floor(seq) : 0
          break
        }
        case 'SUMMARY':
          current.title = line.value.trim() || null
          break
        case 'DESCRIPTION':
          current.description = line.value.trim() || null
          break
        case 'LOCATION':
          current.location = line.value.trim() || null
          break
        case 'STATUS':
          current.status = normalizeStatus(line.value.trim())
          break
        case 'ORGANIZER': {
          const who = parseCalAddress(line.value)
          if (who) current.organizer = { ...who, name: line.params.get('CN') ?? null }
          break
        }
        case 'ATTENDEE': {
          const who = parseCalAddress(line.value)
          if (who) {
            current.attendees.push({
              email: who.email,
              name: line.params.get('CN') ?? null,
              partStat: normalizePartStat(line.params.get('PARTSTAT') ?? undefined)
            })
          }
          break
        }
        case 'DTSTART': {
          // Four shapes, per RFC 5545: `VALUE=DATE` (all-day, local midnight), a UTC
          // form (`Z` suffix), a zoned form (`TZID=` parameter), and a floating local
          // time (no zone at all — interpreted as the user's local time, which is the
          // only guess that doesn't move someone else's meeting onto the wrong wall).
          const isDate = line.params.get('VALUE')?.toLowerCase() === 'date'
          const wall = parseDigits(line.value.trim(), isDate ? DATE_RE : DATETIME_RE)
          if (wall) {
            current.start = {
              wall,
              allDay: isDate,
              tz: isDate ? null : (line.params.get('TZID') ?? null),
              utc: !isDate && line.value.trim().endsWith('Z')
            }
          }
          break
        }
        case 'DTEND': {
          const isDate = line.params.get('VALUE')?.toLowerCase() === 'date'
          const wall = parseDigits(line.value.trim(), isDate ? DATE_RE : DATETIME_RE)
          if (wall) {
            current.end = {
              wall,
              allDay: isDate,
              tz: isDate ? null : (line.params.get('TZID') ?? null),
              utc: !isDate && line.value.trim().endsWith('Z')
            }
          }
          break
        }
        default:
          break // RRULE, VALARM, EXDATE, … — consciously not understood
      }
      continue
    }

    // VCALENDAR-level properties.
    if (line.name === 'METHOD') method = line.value.trim().toUpperCase() || null
  }

  return { method, event }
}

/**
 * Build the iTIP REPLY payload for an RSVP (#50).
 *
 * The REPLY goes back to the organizer as an attachment on an ordinary message
 * (the outbox path takes a file-content attachment), carrying the same UID and
 * SEQUENCE the invitation had — that is what lets the organizer's client match
 * our answer to their meeting — plus our PARTSTAT on our own ATTENDEE line.
 * Times are re-serialized in UTC: it is the one form every client agrees on.
 */
export function buildReplyIcs(input: {
  uid: string
  sequence: number
  title: string
  start: number
  end: number
  allDay: boolean
  organizerEmail: string
  organizerName: string | null
  myEmail: string
  myName: string | null
  reply: 'accepted' | 'declined' | 'tentative'
}): string {
  const fmt = (at: number): string => {
    const d = new Date(at)
    const pad = (n: number): string => String(n).padStart(2, '0')
    return (
      `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
      `T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`
    )
  }
  // All-day boundaries are stored as *local* midnight, so they re-serialize through
  // the local components — UTC formatting would shift the date a day west of GMT.
  const fmtDate = (at: number): string => {
    const d = new Date(at)
    const pad = (n: number): string => String(n).padStart(2, '0')
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
  }
  // RFC 5545 folds lines longer than 75 octets; CN values can push a line over,
  // so attendee/organizer names are quoted only when present and the lines stay
  // short in practice. Escaping: a comma or semicolon inside a quoted CN is legal.
  const cn = (name: string | null): string =>
    name ? `;CN=${JSON.stringify(name).slice(1, -1)}` : ''

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Nuvora//Calendar 1.0//EN',
    'METHOD:REPLY',
    'BEGIN:VEVENT',
    `UID:${input.uid}`,
    `SEQUENCE:${input.sequence}`,
    `DTSTAMP:${fmt(Date.now())}`,
    `DTSTART:${input.allDay ? fmtDate(input.start) : fmt(input.start)}`,
    `DTEND:${input.allDay ? fmtDate(input.end) : fmt(input.end)}`,
    `SUMMARY:${escapeIcalText(input.title)}`,
    `ORGANIZER${cn(input.organizerName)}:mailto:${input.organizerEmail}`,
    `ATTENDEE;PARTSTAT=${input.reply.toUpperCase()}${cn(input.myName)}:mailto:${input.myEmail}`,
    'END:VEVENT',
    'END:VCALENDAR'
  ]
  return lines.join('\r\n')
}

/** Escape text per RFC 5545 §3.3.11 for a TEXT value (backslash, semicolon, comma, newline). */
function escapeIcalText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n')
}
