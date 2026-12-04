/** 史实日期按年月日比较，避免把日期中的连字符当成减号。 */
export function calendarDate(text: string) {
  const m = /^(\d{4})(?:年(?:(\d{1,2})月(?:(\d{1,2})日)?)?|([./-])(\d{1,2})(?:\4(\d{1,2}))?)?$/.exec(text.normalize('NFKC').replace(/\s/g, ''))
  if (!m) return
  const year = Number(m[1]), month = Number(m[2] ?? m[5] ?? 1), day = Number(m[3] ?? m[6] ?? 1)
  const date = new Date(Date.UTC(year, month - 1, day))
  if (year < 1000 || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return
  return [m[1], ...(m[2] || m[5] ? [month] : []), ...(m[3] || m[6] ? [day] : [])].join('-')
}

/** 时间长度可以是四位数，只有问日历时间才把数字当作年份。 */
export function asksCalendarDate(stem: string, answers: string[]) {
  if (/相隔|间隔|持续|耗时|用时|时长|多久|多少(?:秒|分钟|小时|天|年)|周年/.test(stem)) return false
  return /哪一?[年月天日]|何年|年份|日期|年月日|几月几日/.test(stem) ||
    /(?:发生|爆发|成立|召开|签订|开幕|闭幕)(?:的)?时间/.test(stem) ||
    answers.some(a => /^\d{4}(?:年|[./-]\d{1,2}[./-]\d{1,2}$)/.test(a))
}

/** 同一事件、同一动作的讲解须给出唯一日期。较细的日期也可支撑只问年份的题。 */
export function datedFact(stem: string, answers: string[], evidence: string) {
  const question = stem.normalize('NFKC').replace(/\s/g, '')
  const event = /^([^，,。？?]{2,40}?)(?:的)?(发生|爆发|成立|召开|签订|通过|颁布|开始|结束|开幕|闭幕)/.exec(question)
  if (!event) return false
  const dates = new Set<string>()
  for (const sentence of evidence.split(/[。！？；\n]/).map(s => s.replace(/\s/g, ''))) {
    const clauses = sentence.split(/[，,]/)
    for (const [i, clause] of clauses.entries()) {
      const start = clause.indexOf(event[1])
      if (start < 0) continue
      const end = start + event[1].length
      const action = clause.indexOf(event[2], end)
      if (action < 0) continue
      const date = /\d{4}年(?:\d{1,2}月(?:\d{1,2}日)?)?/g
      const matches = [...clause.matchAll(date)]
      let raw: string | undefined
      if (matches.length === 1) {
        const { 0: token, index } = matches[0]
        const gap = index < start ? clause.slice(index + token.length, start)
          : index < action ? clause.slice(end, index) + clause.slice(index + token.length, action)
          : clause.slice(action + event[2].length, index)
        if (/^(?:于|在|的时间是|当天|正式|是)*$/.test(gap)) raw = token
      } else if (!matches.length && i > 0 && calendarDate(clauses[i - 1])) raw = clauses[i - 1]
      const value = raw && calendarDate(raw)
      if (value) dates.add(value)
    }
  }
  const key = calendarDate(answers[0])
  const precision = /日期|哪一?[天日]|月.+日|年月日/.test(question) ? 3 : /哪一?月|年.+月/.test(question) ? 2 : 1
  return !!key && key.split('-').length >= precision && answers.every(a => calendarDate(a) === key) && dates.size === 1 &&
    [...dates].some(date => date === key || date.startsWith(key + '-'))
}
