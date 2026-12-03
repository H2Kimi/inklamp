import { createRng } from '../math/random.ts'
import { clean, singleValue } from './input.ts'
import { stepVariant } from './variant.ts'

type Side = '借' | '贷'
interface Entry { side: Side; account: string; cents: number }
const money = (cents: number) => (cents / 100).toFixed(2)
const inputVat = '应交税费—应交增值税（进项税额）', outputVat = '应交税费—应交增值税（销项税额）'

export function variantJournalEntry(seed: number) {
  const rng = createRng(`journal_entry:${seed}`)
  const amount = rng.int(120, 960) * 1000, part = rng.int(20, 80) * 1000, tax = amount * 13 / 100
  const scenario = rng.int(0, 5), entries: Entry[] = []
  const line = (side: Side, account: string, cents: number) => entries.push({ side, account, cents })
  let business: string, analysis: string
  switch (scenario) {
    case 0:
      business = `一般纳税人购入原材料并验收入库，按实际成本核算，价款 ${money(amount)} 元，可抵扣的增值税 ${money(tax)} 元。通过银行支付 ${money(part)} 元，其余货款暂欠。`
      line('借', '原材料', amount); line('借', inputVat, tax)
      line('贷', '银行存款', part); line('贷', '应付账款', amount + tax - part)
      analysis = '材料成本和可抵扣进项税分别记借方。已支付部分减少银行存款，未支付部分形成应付账款。'
      break
    case 1:
      business = `一般纳税人销售主营商品，已满足收入确认条件。不含税售价 ${money(amount)} 元，销项税 ${money(tax)} 元。收到 ${money(part)} 元存入银行，其余暂未收。只编确认收入的分录。`
      line('借', '银行存款', part); line('借', '应收账款', amount + tax - part)
      line('贷', '主营业务收入', amount); line('贷', outputVat, tax)
      analysis = '已收和应收款项都是资产增加，记借方。收入和代收的销项税分别记贷方。'
      break
    case 2:
      business = `向银行借入期限六个月的借款 ${money(amount)} 元，款项已存入企业银行账户。只记录收到本金的业务。`
      line('借', '银行存款', amount); line('贷', '短期借款', amount)
      analysis = '收到本金使银行存款增加，同时短期负债增加。'
      break
    case 3:
      business = `客户偿还以前赊销形成的应收账款 ${money(amount)} 元，全部存入银行。`
      line('借', '银行存款', amount); line('贷', '应收账款', amount)
      analysis = '收到款项使银行存款增加，原有的应收账款减少。'
      break
    case 4:
      business = `本月确认职工工资，生产工人工资 ${money(amount)} 元，行政管理人员工资 ${money(part)} 元，尚未发放。`
      line('借', '生产成本', amount); line('借', '管理费用', part); line('贷', '应付职工薪酬', amount + part)
      analysis = '生产工人的工资进入生产成本，行政人员的工资计入管理费用，尚未支付的合计数形成应付职工薪酬。'
      break
    default:
      business = `用银行存款偿还供应商前期货款 ${money(amount)} 元，并用库存现金偿还 ${money(part)} 元，均冲减应付账款。`
      line('借', '应付账款', amount + part); line('贷', '银行存款', amount); line('贷', '库存现金', part)
      analysis = '应付账款减少记借方。银行存款和库存现金按各自支出的金额记贷方。'
  }
  const total = entries.filter(e => e.side === '借').reduce((s, e) => s + e.cents, 0)
  const lines = entries.map(e => `${e.side}：${e.account} ${money(e.cents)}`)
  return stepVariant('journal_entry', seed, { scenario, amount, part, tax }, {
    stem: `编制会计分录。${business}每行写借或贷、科目和金额（元），也可用分号隔开；涉及增值税时写明进项或销项。`,
    rule: '借贷分录', solution: lines.join('；'),
    facts: [['借方科目', entries.filter(e => e.side === '借').map(e => e.account).join('、')], ['借贷各方合计', money(total) + ' 元']],
    steps: [analysis, ...lines.map(s => s + ' 元。'), `借贷双方各为 ${money(total)} 元，两边相等。`],
  })
}

function cents(text: string): number | undefined {
  const s = clean(text).replace(/^[¥￥]\s*/, '').replace(/\s*元$/, '').trim()
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2}0*)?$/.test(s)) return
  const [whole, fraction = ''] = s.replace(/,/g, '').split('.')
  const n = Number(whole) * 100 + Number(fraction.slice(0, 2).padEnd(2, '0'))
  if (Number.isSafeInteger(n)) return n
}

function accountName(raw: string): string {
  const s = clean(raw).replace(/[\s()（）—–－\-:：/]/g, '')
  const vat = /^应交税费(?:应交增值税)?(进项|销项)(?:税额|税)?$/.exec(s)
  if (vat) return '应交税费' + vat[1]
  return s
}

function journal(s: string): Map<string, number> | undefined {
  // 先识别金额中的千分位，保留各科目之间的分隔符。
  const lines = clean(s).replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\d.])/g, m => m.replace(/,/g, ''))
    .replace(/(?<=[\d元])\s*(?=[借贷])/g, ';').split(/[;,\n、]+/).map(x => x.trim()).filter(Boolean)
  let side: string | undefined
  const ledger = new Map<string, number>()
  for (const line of lines) {
    const heading = /^([借贷])(?:方)?\s*:?\s*/.exec(line)
    if (heading) side = heading[1]
    const body = line.slice(heading?.[0].length ?? 0)
    if (heading && !body) continue
    const entry = /^([^\d=¥￥]+?)\s*[=:]?\s*([¥￥]?\s*\d+(?:\.\d+)?\s*元?)$/.exec(body)
    if (!entry || !side) return
    const amount = cents(entry[2]), name = accountName(entry[1])
    if (!amount || !name) return
    const key = side + name
    ledger.set(key, (ledger.get(key) ?? 0) + amount)
  }
  return ledger
}

export function checkJournal(standard: string, input: string): string | undefined {
  const got = journal(input), want = journal(standard)!
  if (!got) return '每行填写借或贷、会计科目和金额。'
  if (got.size !== want.size) return '请检查是否多写或漏写科目，以及各科目的借贷方向。'
  for (const [key, amount] of want) {
    if (!got.has(key)) return `请检查${key[0]}方的${key.slice(1)}。`
    if (got.get(key) !== amount) return `${key[0]}方的${key.slice(1)}金额有误。`
  }
}

const methods = {
  depreciation_straight_line: '直线法', depreciation_double_declining: '双倍余额递减法', depreciation_years_sum: '年数总和法',
}
function depreciationVariant(family: keyof typeof methods, seed: number) {
  const rng = createRng(`${family}:${seed}`), life = rng.int(4, 8), year = rng.int(1, life)
  const cost = rng.int(20000, 190000) * 100, salvage = rng.int(400, 1400) * 100
  const base = cost - salvage, sumYears = life * (life + 1) / 2
  const declining = family === 'depreciation_double_declining', straight = family === 'depreciation_straight_line'
  let book = cost, charge = 0, opening = cost
  const steps: string[] = []
  for (let t = 1; t <= year; t++) {
    opening = book
    let expression: string
    if (t === life) {
      charge = book - salvage
      expression = `剩余账面价值 ${money(book)} 减净残值 ${money(salvage)}`
    } else if (declining && t >= life - 1) {
      charge = Math.round((book - salvage) / (life - t + 1))
      expression = `（${money(book)}−${money(salvage)}）除以剩余 ${life - t + 1} 年`
    } else if (declining) {
      charge = Math.round(book * 2 / life)
      expression = `年初净值 ${money(book)} 乘以 2/${life}`
    } else if (straight) {
      charge = Math.round(base / life)
      expression = `应计折旧额 ${money(base)} 除以 ${life}`
    } else {
      charge = Math.round(base * (life - t + 1) / sumYears)
      expression = `应计折旧额 ${money(base)} 乘以 ${life - t + 1}/${sumYears}`
    }
    book -= charge
    steps.push(`第 ${t} 年，${expression}，当年折旧 ${money(charge)} 元，年末账面价值 ${money(book)} 元。`)
  }
  const policy = declining ? '前期按年初账面净值乘以 2/使用年限计提，最后两年把剩余净值扣除净残值后平均摊销。'
    : straight ? '每年平均分摊应计折旧额。' : '按尚可使用年数占年数总和的比例计提。'
  return stepVariant(family, seed, { cost, salvage, life, year }, {
    stem: `固定资产按${methods[family]}计提折旧。原价 ${money(cost)} 元，预计净残值 ${money(salvage)} 元，可使用 ${life} 个完整年度。${policy}逐年四舍五入到分，最后一年调整至净残值。求第 ${year} 年的折旧额（元）。`,
    rule: '折旧金额', solution: money(charge),
    facts: [['应计折旧总额', money(base) + ' 元'], [`第 ${year} 年年初账面价值`, money(opening) + ' 元']],
    steps: [policy, ...steps],
  })
}
export const variantDepreciationStraightLine = (seed: number) => depreciationVariant('depreciation_straight_line', seed)
export const variantDepreciationDoubleDeclining = (seed: number) => depreciationVariant('depreciation_double_declining', seed)
export const variantDepreciationYearsSum = (seed: number) => depreciationVariant('depreciation_years_sum', seed)

export function checkMoney(standard: string, input: string): string | undefined {
  if (cents(singleValue(input, '折旧额')) !== cents(standard)) return '请按题目指定的方法算当年折旧，并按元、分填写。'
}
