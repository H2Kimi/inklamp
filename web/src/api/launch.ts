/**
 * 这次服务是怎么启动的（GET /login/launch，不要登录）：
 * portable = 便携版，学生双击「启动」；desktop = 装好的桌面 App；source = 从源码 npm start / npm run dev:server。
 * 「需要登录」页据此决定说「再双击一次『启动』」「重新打开 Inklamp」还是「运行 npm run link」。
 */
import { type LaunchMode, request } from './client'

export type { LaunchMode }

export const getLaunch = (signal?: AbortSignal) => request<{ launch: LaunchMode }>('/login/launch', { signal })
