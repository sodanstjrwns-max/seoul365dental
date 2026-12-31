// ============================================================
// 치료 사례 사진 열람 규칙 (2026-12-28)
//  - 치료 전 사진은 누구나, 치료 후 사진은 로그인한 회원·관리자만 본다(의료광고 규정).
//  - 화면에서 가리는 것과 별개로 사진 파일(/r2/cases/…, 사본 /r2/v/<폭>/cases/…)도 같은 규칙으로 막는다.
//  - 파일 이름으로는 전후를 가릴 수 없어 D1 before_after_cases 로 판별한다.
//    「공개 사례의 치료 전 사진」만 열어 주고 나머지는 막는 방식이라, 교체돼 남은 옛 사진·비공개 사례·
//    아직 저장하지 않은 업로드도 밖에서 열리지 않는다(관리자만 볼 수 있다).
// ============================================================
import { getCurrentUser } from './auth'
import { getAdminFromCookie } from './db'

/** 회원 여부에 따라 내용이 달라지는 응답에 붙이는 Cache-Control */
export const PRIVATE_NO_STORE = 'private, no-store'

/** 치료 후 사진을 볼 수 있는 사람인지 — 로그인한 회원 또는 관리자 */
export async function canSeeAfter(db: D1Database, cookie?: string | null): Promise<boolean> {
  const [user, admin] = await Promise.all([getCurrentUser(db, cookie), getAdminFromCookie(db, cookie)])
  return !!(user || admin)
}

type CaseKeys = { at: number; before: Set<string>; after: Set<string> }
const KEYS_TTL = 60_000 // 치료 전 사진 요청마다 D1 을 읽지 않도록 1분만 기억한다
let remembered: CaseKeys | null = null

const caseKey = (url: unknown) => String(url || '').match(/\/r2\/(cases\/[^?#]+)/)?.[1] || ''

async function loadCaseKeys(db: D1Database): Promise<CaseKeys> {
  const { results } = await db
    .prepare('SELECT before_image, after_image, is_published FROM before_after_cases')
    .all<{ before_image: string | null; after_image: string | null; is_published: number }>()
  const keys: CaseKeys = { at: Date.now(), before: new Set(), after: new Set() }
  for (const r of results || []) {
    if (!r.is_published) continue
    if (caseKey(r.before_image)) keys.before.add(caseKey(r.before_image))
    if (caseKey(r.after_image)) keys.after.add(caseKey(r.after_image))
  }
  // 어느 사례에서든 치료 후로 쓰인 파일은 치료 전으로 열어 주지 않는다
  for (const r of results || []) keys.before.delete(caseKey(r.after_image))
  remembered = keys
  return keys
}

/**
 * R2 키를 이 요청에 내줘도 되는지.
 *  other   = 사례 사진이 아님(칼럼·공지 등) — 기존대로
 *  before  = 공개 사례의 치료 전 사진 — 누구나
 *  private = 볼 수 있는 사람의 요청 — 저장 금지로 내준다
 *  deny    = 볼 수 없음
 */
export async function casePhotoAccess(
  db: D1Database,
  key: string,
  cookie?: string | null
): Promise<'other' | 'before' | 'private' | 'deny'> {
  const k = key.match(/^(?:v\/[^/]+\/)?(cases\/.*)$/)?.[1]
  if (!k) return 'other'

  let keys = remembered && Date.now() - remembered.at < KEYS_TTL ? remembered : null
  if (!keys || (!keys.before.has(k) && !keys.after.has(k))) keys = await loadCaseKeys(db)
  if (keys.before.has(k)) return 'before'

  if (await getAdminFromCookie(db, cookie)) return 'private'
  if (keys.after.has(k) && (await getCurrentUser(db, cookie))) return 'private'
  return 'deny'
}
