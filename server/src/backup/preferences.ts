export const STUDY_COPY_COOKIE = 'inklamp_study_copy'

/** 只携带 Inklamp 已知的学习界面偏好。课堂位置指向学习记录，与登录凭证无关。 */
export function isStudyPreference(key: string) {
  return /^(?:ecw\.(?:sidebar|mock\.length|plan\.(?:budgetMin|bedtime|startTime))|ecw\.(?:points\.(?:names|desc)|lesson\.session)\.[^\s]{1,384})$/u.test(key)
}

export function studyPreferences(value: unknown): Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([key, v]) => isStudyPreference(key) && typeof v === 'string'))
}
