/**
 * 输入法正在组字时按的回车（确认候选词、把英文上屏）不算「发送」。
 * macOS 的 Safari 确认组字时 keydown 的 isComposing 已经是 false，但 keyCode 是 229，两个都要看。
 *
 *   onKeyDown={(e) => { if (e.key === 'Enter' && !imeComposing(e)) send() }}
 */
export function imeComposing(e: { nativeEvent: { isComposing?: boolean; keyCode?: number } }): boolean {
  return !!e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229
}
