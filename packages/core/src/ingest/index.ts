// ingest 模块的对外导出：资料解析（docx / pptx / pdf / txt / md / 图片 / 老格式）
export { parseFile, detectKind } from './parse.ts'
export { sha256Hex, normalizeLatex, extractFormulas, listFormulas } from './util.ts'
export { ommlToLatex, unicodeMathToLatex } from './omml.ts'
export { detectGarbled, analyzeGarbled } from './garbled.ts'
export { readExamHeader } from './header.ts'
export { convertLegacyOffice, findSoffice } from './legacy.ts'
export { eqFieldToLatex } from './eqfield.ts'
export { chapterNumber, materialChapters, materialChunks, type MaterialPart } from './material.ts'
