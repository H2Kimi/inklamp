import { z } from 'zod'

const num = z.number().min(-1e6).max(1e6)
const xy = z.tuple([num, num])
const range = xy.refine(([a, b]) => b - a >= 1e-7, '坐标范围太小或顺序不对')
const name = z.string().trim().min(1).max(24).regex(/^[\p{L}\p{N}（）()·＋+=^.* /%²³−-]+$/u)
const index = z.number().int().min(0).max(3)
const pair = z.tuple([index, index])
const at = z.union([num, z.strictObject({ x: num, y: num.optional(), name: name.optional() })])
const tangent = z.strictObject({ x: num, slope: num.optional(), showSlope: z.boolean().optional(), mrs: z.boolean().optional() })
const curve = z.strictObject({
  f: z.string().trim().min(1).max(160), level: num.optional(), name: name.optional(),
  at: z.array(at).max(8).optional(), tangent: z.union([num, tangent]).optional(),
  branch: z.enum(['lower', 'upper']).optional(),
})
const cross = z.union([pair, z.strictObject({ curves: pair, x: num.optional(), y: num.optional(), name: name.optional() })])
const guide = z.union([
  z.strictObject({ x: z.union([num, z.literal('cross')]), name: name.optional() }),
  z.strictObject({ y: z.union([num, z.literal('cross')]), name: name.optional() }),
])
const bound = z.union([num, z.literal('crossX')])
const shade = z.strictObject({
  between: z.tuple([index, z.union([index, z.literal('axis'), z.literal('crossY')])]),
  range: z.tuple([bound, bound]), name: name.optional(), area: num.optional(),
})
const distribution = z.union([
  z.strictObject({ n: z.number().int().min(1).max(40), p: z.number().min(0).max(1) }),
  z.strictObject({ values: z.array(z.tuple([num, z.number().min(0).max(1)])).min(1).max(40) }),
])
const vector = z.union([
  z.strictObject({ to: xy, from: xy.optional(), name: name.optional() }),
  z.strictObject({ sum: pair, name: name.optional() }),
])
export const plotSpec = z.strictObject({
  x: range, y: range, axes: z.tuple([name, name]).optional(), equal: z.boolean().optional(),
  curves: z.array(curve).min(1).max(4).optional(), cross: cross.optional(), guides: z.array(guide).max(4).optional(),
  shade: shade.optional(), bars: distribution.optional(), vectors: z.array(vector).min(1).max(4).optional(),
})
export type PlotSpec = z.infer<typeof plotSpec>
export type CurveSpec = z.infer<typeof curve>
