/** 启动报错写日志前打码：Key、登录码、Bearer 令牌；只留最后 40 行 */
export function redactStartupError(text: string): string {
  return text
    .replace(/\b(sk|ak|key)-[A-Za-z0-9_-]{6,}/gi, '$1-…')
    .replace(/(code=|token=|Bearer\s+)[\w.-]+/gi, '$1…')
    .split('\n').filter((line) => line.trim()).slice(-40).join('\n')
}
