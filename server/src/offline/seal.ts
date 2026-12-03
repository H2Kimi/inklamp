import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { AnswerSpec } from '@exam/core'
import { type Db, run } from '../db.ts'
import { getMeta } from '../repo.ts'
import { PROOF_COUNT, type PackRef } from './format.ts'

export const SIGNING_KEY = 'offline:signing:v1'

export function signingKey(db: Db): string {
  const existing = getMeta(db, SIGNING_KEY)
  if (existing) return existing
  run(db, 'INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)', SIGNING_KEY, randomBytes(32).toString('hex'))
  return getMeta(db, SIGNING_KEY)!
}

/** 每道题单独派生密钥，只留在电脑，用于签发每种自评结果、把握和错因。 */
export function questionKey(key: string, pack: PackRef, pointId: string, questionId: string, spec?: AnswerSpec): Buffer {
  const fields = [1, pack.id, pack.courseId, pack.issuedAt, pointId, questionId, spec ?? null]
  return createHmac('sha256', Buffer.from(key, 'hex')).update(JSON.stringify(fields)).digest()
}

export function decisionProof(key: Buffer, index: number): string {
  return createHmac('sha256', key).update(String(index)).digest().subarray(0, 16).toString('base64url')
}

export function issueProofs(key: Buffer): string {
  return Array.from({ length: PROOF_COUNT }, (_, i) => decisionProof(key, i)).join('')
}

/** 所有选法共用同一个作答主键，主键可以回给电脑页面。 */
export function attemptId(key: Buffer): string {
  return 'offline:' + createHash('sha256').update(key).digest('base64url')
}

export function validSeal(expected: string, actual: string): boolean {
  const a = Buffer.from(expected)
  const b = Buffer.from(actual)
  return a.length === b.length && timingSafeEqual(a, b)
}
