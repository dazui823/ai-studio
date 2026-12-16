import { useEffect, useState } from 'react'
import ChatPanel from './ChatPanel'
import type { ViewKey } from '../store/ui.store'
import type { LedgerData } from '../../main/services/ledger.service'

/** 每个页面对应一个固定会话 key，必须避开 : / 这类路径非法字符（图片要落盘在这里）。 */
const SESSION: Record<string, string> = {
  工作台: 'nav-dashboard',
  录入: 'nav-entry',
  账本: 'nav-book',
  供货商: 'nav-supplier',
  供货商档案: 'nav-supplier-file',
  消耗成本: 'nav-cost',
  薪酬: 'nav-wage',
  贷款: 'nav-loan',
  '菜单/菜品库': 'nav-recipe',
  食材报价表: 'nav-quote',
  单据识别: 'nav-bill',
  库存报表: 'nav-stock',
  项目: 'nav-project',
  素材库: 'nav-material',
  录制: 'nav-record',
  剪辑: 'nav-clip',
  知识库: 'nav-kb',
  对话: 'nav-chat',
  模型设置: 'nav-settings'
}

/** 只给经营类页面带账本数据；创作类页面拿这些数没意义，白白占上下文。 */
const LEDGER_VIEWS = new Set<string>([
  '工作台',
  '录入',
  '账本',
  '供货商',
  '供货商档案',
  '消耗成本',
  '薪酬',
  '贷款',
  '菜单/菜品库',
  '食材报价表',
  '单据识别',
  '库存报表'
])

const ROLE: Record<string, string> = {
  工作台: '这一页是「工作台」，看本月经营总览：营收、毛利率、账户余额、应付、预警。',
  录入: '这一页是「录入」，按天记营收和资金流水。支出格可以直接写「李强100元」，会按项目名同步到供货商或消耗成本。',
  账本: '这一页是「账本」，整月 31 天的明细表，15 列和 9 列两种视图。保存会写回 Excel 原件，写前自动备份。',
  供货商: '这一页是「供货商」，看本月进货和结算明细。下方有两块榜单：本月进货总额榜、本月结算总额榜。明细表里每个供货商第一行带当月进货、当月结算、应付未付三个合计。',
  供货商档案: '这一页是「供货商档案」，一户一行看全量对账：上月余欠、累计进货、累计已结、应付未付。',
  消耗成本: '这一页是「消耗成本」，管电费、水费、房租、日杂这类不走供货商的费用。',
  薪酬: '这一页是「薪酬」，管员工工资发放和欠薪，按人对账。',
  贷款: '这一页是「贷款」，记借入和还款，按出借方汇总。',
  '菜单/菜品库': '这一页是「菜单/菜品库」，放菜谱：菜名、售价、配料用量和调料折算率。目前还没有一条菜谱。',
  食材报价表: '这一页是「食材报价表」，报价单原件导入的只读价库，按品类分组，可搜索。',
  库存报表: '这一页是「库存报表」，还没接数据，怎么做还没定。',
  单据识别:
    '这一页是「单据识别」，把进货单照片拖进来或点右上角选图，机器认出货商、日期、金额和每行明细，认完可以手动改。',
  项目: '这一页是「项目」，管理创作项目和挂在项目下面的对话。',
  素材库: '这一页是「素材库」，汇总已生成的封面图和素材。',
  录制: '这一页是「录制」，做屏幕录制、字幕识别、封面截帧。',
  剪辑: '这一页是「剪辑」，做裁剪和竖屏导出。',
  知识库: '这一页是「知识库」，导入本地资料做检索，回答会标出处。',
  对话: '这一页是主对话，不绑项目，任何问题都能在这里问。',
  模型设置: '这一页是「模型设置」，配对话和出图的接口地址、模型名、密钥。'
}

const DIGEST_RULE =
  '回答要求：涉及数字只用下面这些实测数据，不要自己估、不要四舍五入编造；数据里没有的就直说没有。'

function money(n: number): string {
  return n.toFixed(2)
}

/** 把账本数据压成一段给模型看的摘要。 */
function buildDigest(d: LedgerData): string {
  const dates = d.sales.map((s) => s.date).sort()
  const lastDate = dates[dates.length - 1] ?? ''
  const month = lastDate.slice(0, 7)
  const monthSales = d.sales.filter((s) => s.date.startsWith(month))
  const monthBuy = d.purchases.filter((p) => p.date.startsWith(month))

  const sum = (arr: number[]): number => arr.reduce((a, b) => a + b, 0)
  const revenue = sum(monthSales.map((s) => s.dining + s.lodging + s.banquet))
  const dining = sum(monthSales.map((s) => s.dining))
  const lodging = sum(monthSales.map((s) => s.lodging))
  const banquet = sum(monthSales.map((s) => s.banquet))
  const discount = sum(monthSales.map((s) => s.discount))
  const hospitality = sum(monthSales.map((s) => s.hospitality))
  const buy = sum(monthBuy.map((p) => p.amount))
  const paid = sum(monthBuy.map((p) => p.settle))
  const opening = sum(d.openings.map((o) => o.amount))
  const payable = opening + sum(d.purchases.map((p) => p.amount)) - sum(d.purchases.map((p) => p.settle))
  const last = d.sales.find((s) => s.date === lastDate)
  const balance = last ? last.inflow.wechat + last.inflow.alipay + last.inflow.cash : 0
  const balanceOut = last ? last.outflow.wechat + last.outflow.alipay + last.outflow.cash : 0
  const priced = d.quotes.filter((q) => q.price !== null).length

  const lines = [
    '【当前数据（程序实时取的只读数据）】',
    `数据月份 ${month || '（还没有数据）'}，已录 ${monthSales.length} 天，最后一天 ${lastDate || '—'}`,
    `本月营收 ${money(revenue)}（餐饮 ${money(dining)} / 住宿 ${money(lodging)} / 婚宴 ${money(banquet)}）`,
    `本月优惠 ${money(discount)}，招待 ${money(hospitality)}`,
    `本月进货 ${money(buy)}，本月已结算 ${money(paid)}，
上月余欠合计 ${money(opening)}，应付未付合计 ${money(payable)}`,
    `最新账户余额 ${money(balance)}，当天资金流出 ${money(balanceOut)}`,
    `菜品 ${d.recipes.length} 道；报价 ${d.quotes.length} 条（${priced} 条有价，${
      d.quotes.length - priced
    } 条待定）；贷款记录 ${d.loans?.length ?? 0} 条`,
    DIGEST_RULE
  ]
  return lines.join('\n')
}

interface Props {
  view: ViewKey
  open: boolean
  onClose: () => void
}

export default function ModuleChat({ view, open, onClose }: Props) {
  const [scope, setScope] = useState('')
  const [loading, setLoading] = useState(true)
  const key = SESSION[view] ?? 'nav-misc'
  const needLedger = LEDGER_VIEWS.has(view)

  useEffect(() => {
    let alive = true
    setLoading(true)
    const head = `你现在在这个软件的「${view}」页面里帮用户处理这一页的事。${ROLE[view] ?? ''}`
    if (!needLedger) {
      setScope(head)
      setLoading(false)
      return
    }
    void window.ledgerApi
      .get()
      .then((d) => {
        if (!alive) return
        setScope(`${head}\n\n${buildDigest(d)}`)
      })
      .catch(() => {
        if (!alive) return
        setScope(`${head}\n\n【当前数据读不出来，回答里不要报具体数字】`)
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [view, needLedger])

  return (
    <aside className={`mod-chat${open ? ' open' : ''}`} aria-hidden={!open}>
      <div className="mod-chat-head">
        <div className="mod-chat-title">
          <b>{view}</b>
          <span>子对话 · 只聊这一页</span>
        </div>
        <button className="mod-chat-x" onClick={onClose} title="收起">
          ✕
        </button>
      </div>
      <div className="mod-chat-body">
        {loading ? (
          <div className="mod-chat-loading">正在读取当前页面的数据…</div>
        ) : (
          <ChatPanel key={key} projectId={key} scope={scope} />
        )}
      </div>
    </aside>
  )
}