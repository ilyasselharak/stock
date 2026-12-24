// Calendar days in Morocco. The offset is read from the time zone database because it
// changes during Ramadan.

export const TIME_ZONE = 'Africa/Casablanca'

const partsFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

function offsetMs(at: Date): number {
  const p = Object.fromEntries(partsFormat.formatToParts(at).map((x) => [x.type, x.value]))
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second)
  return wall - Math.floor(at.getTime() / 1000) * 1000
}

/** YYYY-MM-DD of an instant, in Morocco. */
export function localDate(at: Date = new Date()): string {
  return new Date(at.getTime() + offsetMs(at)).toISOString().slice(0, 10)
}

export function isValidDate(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const d = new Date(`${day}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day
}

/** The instant a Moroccan calendar day starts. */
export function startOfDay(day: string): Date {
  const utc = new Date(`${day}T00:00:00Z`)
  const guess = new Date(utc.getTime() - offsetMs(utc))
  return new Date(utc.getTime() - offsetMs(guess))
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

export type Period = { from: string; to: string; gte: Date; lt: Date }

/** Period covering both days entirely. */
export function period(from: string, to: string): Period {
  return { from, to, gte: startOfDay(from), lt: startOfDay(addDays(to, 1)) }
}

export function dayPeriod(day = localDate()): Period {
  return period(day, day)
}

/** Monday to Sunday week containing `day`. */
export function weekPeriod(day = localDate()): Period {
  const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7
  const monday = addDays(day, -weekday)
  return period(monday, addDays(monday, 6))
}

export function monthPeriod(month = localDate().slice(0, 7)): Period {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
  return period(`${month}-01`, last)
}

/** The last `days` days, today included. */
export function lastDays(days: number): Period {
  const today = localDate()
  return period(addDays(today, -(days - 1)), today)
}
