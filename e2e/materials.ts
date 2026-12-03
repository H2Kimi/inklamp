import JSZip from 'jszip'
import { math } from '@exam/core'

// 自编卷只用程序生成的公开母题。本轮种子固定，卷面和核算结果可复核。
export const pastStem = '计算行列式的代数余子式组合。' + math.exampleSteps('cofactor_combination', 703).stem
export const paperName = '自编期末卷.txt'
export const notesName = '分式笔记.docx'
export function pastPaper() {
  return new Blob([`线性代数 2025-2026学年 期末考试 A卷\n一、计算题（每题10分，共10分）\n1. ${pastStem}\n`])
}
export async function wordNotes() {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body>
    <w:p><w:r><w:t>分式的分子和分母</w:t></w:r></w:p>
    <w:p><m:oMath><m:f><m:num><m:r><m:t>7</m:t></m:r></m:num><m:den><m:r><m:t>13</m:t></m:r></m:den></m:f></m:oMath></w:p>
    </w:body></w:document>`)
  return new Blob([await zip.generateAsync({ type: 'arraybuffer' })], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
}
