import type { Course, ForecastPayload } from '../../api/types.ts'

export function usesMaterialBasis(course: Course | undefined): course is Course & { basis: 'materials'; materialsSparse?: boolean } {
  return !!course && 'basis' in course && course.basis === 'materials'
}

export function masteryCopy(points: ForecastPayload['points']): string {
  const active = points.filter((p) => p.w > 0)
  const mastered = active.filter((p) => 'memory' in p ? p.memory === 'solid' : p.phase === 'review').length
  return `${active.length} 个知识点里，掌握了 ${mastered} 个`
}
