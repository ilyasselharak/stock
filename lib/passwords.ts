import { createHash } from 'crypto'

export const MIN_PASSWORD_LENGTH = 10

// SHA-256 of passwords that were published in this repository's history. They are never
// accepted again, not even for an account that still has one.
const PUBLISHED = new Set([
  '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9',
  '6b802737debf4cba695b573d89be2dc8b4fd28ab70af7d795f785aabfea35304',
  '10176e7b7b24d317acfcf8d2064cfd2f24e154f7b5a96603077d5ef813d6a6b6',
])

export function isPublishedPassword(password: string): boolean {
  return PUBLISHED.has(createHash('sha256').update(password).digest('hex'))
}

const COMMON = /^(password|motdepasse|azerty|qwerty|admin|electrodarna|123456)[\d\W_]*$/i

/** Why a new password is refused, or null when it is fine. */
export function passwordProblem(password: string, email = ''): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Le mot de passe doit contenir au moins ${MIN_PASSWORD_LENGTH} caractères`
  // bcrypt ignores everything after 72 bytes.
  if (Buffer.byteLength(password) > 72) return 'Le mot de passe est trop long'
  const name = email.split('@')[0].toLowerCase()
  if (isPublishedPassword(password) || COMMON.test(password) || /^(.)\1*$/.test(password) || (name.length >= 4 && password.toLowerCase().startsWith(name))) {
    return 'Ce mot de passe est trop facile à deviner'
  }
  return null
}
