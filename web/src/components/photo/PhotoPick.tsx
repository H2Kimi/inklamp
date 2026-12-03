/**
 * 照片缩略图（点开看大图）。照片只从本机的后端读。
 */
import type { PhotoGrade } from '../../api/photo'
import { photoImageUrl } from '../../api/photo'

/** 照片缩略图（点开看大图） */
export function PhotoThumbs({ courseId, grade, size = 64 }: { courseId: string; grade: PhotoGrade; size?: number }) {
  if (!grade.photos.length) return null
  return (
    <div className="flex flex-wrap gap-2">
      {grade.photos.map((p) => {
        const url = photoImageUrl(courseId, grade.id, p.n)
        return (
          <a
            key={p.n}
            href={url}
            target="_blank"
            rel="noreferrer"
            className="block overflow-hidden rounded-lg border border-border bg-muted outline-none focus-visible:ring-2 focus-visible:ring-foreground/30"
            style={{ width: size, height: Math.round((size * 4) / 3) }}
            aria-label={`第 ${p.n + 1} 张照片`}
          >
            <img src={url} alt="" className="size-full object-cover" loading="lazy" />
          </a>
        )
      })}
    </div>
  )
}
