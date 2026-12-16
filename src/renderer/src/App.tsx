import { useEffect, useState } from 'react'
import ProjectPage from '../components/ProjectPage'
import ChatPanel from '../components/ChatPanel'
import HomePage from '../components/HomePage'
import MaterialLibrary from '../components/MaterialLibrary'
import KnowledgePanel from '../components/KnowledgePanel'
import RecordPanel from '../components/RecordPanel'
import ClipPanel from '../components/ClipPanel'
import SettingsPanel from '../components/SettingsPanel'
import EntryPanel from '../components/EntryPanel'
import PurchasePanel from '../components/PurchasePanel'
import EntryWorkspace from '../components/EntryWorkspace'
import KindBook from '../components/KindBook'
import SalaryBook from '../components/SalaryBook'
import LoanPanel from '../components/LoanPanel'
import QuotePanel from '../components/QuotePanel'
import RecipeBook from '../components/RecipeBook'
import ComboPanel from '../components/ComboPanel'
import StockPanel from '../components/StockPanel'
import BillPanel from '../components/BillPanel'
import SalesPanel from '../components/SalesPanel'
import FloatAssistant from '../components/FloatAssistant'
import ModuleChat from '../components/ModuleChat'
import ThemeSwitcher from '../components/ThemeSwitcher'
import SidebarNav, { NAV } from '../components/SidebarNav'
import { TopSearch, TopAvatar } from '../components/TopBarTools'
import DateBadge from '../components/DateBadge'
import DecorLayer from '../components/DecorLayer'
import { useProjectStore } from '../store/project.store'
import { useUiStore, type ViewKey } from '../store/ui.store'
import { useThemeStore } from '../store/theme.store'
import type { PayKind } from '../../main/services/ledger.service'

const SUPPLIER_KINDS: PayKind[] = ['食材', '酒水', '餐具']
const COST_KINDS: PayKind[] = ['消耗']
/** 消耗成本页不认的科目名：工资改在薪酬页「发放记录」里记，免得同一笔钱记两遍 */
const COST_HIDDEN_NAMES: string[] = ['工资']

/** 上侧「对话」= 主对话，不绑项目，任何问题都在这儿问。 */
const MAIN_SCOPE =
  '这是软件的主对话，不绑定任何具体页面。用户可能问经营、账本、内容创作、软件用法各种事。' +
  '需要具体账目数字时，让他到对应页面点右上角「问 AI」，那里的子对话能读到实时数据。'

function MainChat() {
  return <ChatPanel projectId="main" scope={MAIN_SCOPE} />
}

/** 上侧：内容创作这一摊 */
const TOP_NAV: ViewKey[] = ['项目', '素材库', '录制', '剪辑', '知识库', '对话', '模型设置']

export default function App() {
  const view = useUiStore((s) => s.view)
  const setView = useUiStore((s) => s.setView)
  const setPendingBill = useUiStore((s) => s.setPendingBill)
  const init = useProjectStore((s) => s.init)
  const initTheme = useThemeStore((s) => s.init)
  const [ask, setAsk] = useState(false)

  // 手机传上来一张单子：切到单据识别页，剩下的交给这页自己加载
  useEffect(() => {
    const off = window.billApi.onMobileShot((path) => {
      setPendingBill(path)
      setView('单据识别')
    })
    // 页面起来之前传的图，事件没人接，这里补一次
    void window.billApi
      .takePending()
      .then((p) => {
        if (!p) return
        setPendingBill(p)
        setView('单据识别')
      })
      .catch(() => {
        /* 补不上就算了，不影响正常使用 */
      })
    return off
  }, [setPendingBill, setView])

  useEffect(() => {
    void init()
  }, [init])

  useEffect(() => {
    void initTheme()
  }, [initTheme])

  return (
    <div className="layout">
      <DecorLayer />
      <SidebarNav view={view} onSelect={setView} />
      <main className="main">
        <header className="topbar">
          <nav className="topnav">
            {TOP_NAV.map((item) => (
              <div
                key={item}
                className={`topnav-item${item === view ? ' active' : ''}`}
                onClick={() => setView(item)}
              >
                {item}
              </div>
            ))}
          </nav>
          <div className="topbar-spacer" />
          <TopSearch pages={[...TOP_NAV, ...NAV]} />
          {view !== '对话' && (
            <button
              className={`ask-btn${ask ? ' active' : ''}`}
              onClick={() => setAsk((v) => !v)}
              title="打开当前页面的专用子对话，AI 能看到这一页的数据"
            >
              问 AI · {view}
            </button>
          )}
          <ThemeSwitcher />
          <DateBadge />
          <TopAvatar />
        </header>
        <div className="main-body">
          {view === '工作台' ? (
            <HomePage />
          ) : view === '录入' ? (
            <EntryWorkspace />
          ) : view === '账本' ? (
            <EntryPanel />
          ) : view === '供货商' ? (
            <PurchasePanel
              kinds={SUPPLIER_KINDS}
              title="供货商"
              hint="这里看账、对账、改错。记进货和结算统一走右上角「＋ 记一笔」，录完这里自动更新。"
              word="进货"
              nameLabel="供货商"
              showExpenseSync
            />
          ) : view === '供货商档案' ? (
            <KindBook
              title="供货商档案"
              hint="只放进货类供货商（食材 / 酒水 / 餐具），消耗成本和工资已经分出去了。"
              kinds={SUPPLIER_KINDS}
              owe
            />
          ) : view === '消耗成本' ? (
            <PurchasePanel
              kinds={COST_KINDS}
              title="消耗成本"
              hint="电费、水费、房租、日杂这些，跟供货商进货分开算。记一笔、改错、看流水都在这页。"
              word="费用"
              nameLabel="科目"
              hiddenNames={COST_HIDDEN_NAMES}
            />
          ) : view === '薪酬' ? (
            <SalaryBook />
          ) : view === '贷款' ? (
            <LoanPanel />
          ) : view === '菜单/菜品库' ? (
            <RecipeBook />
          ) : view === '套餐' ? (
            <ComboPanel />
          ) : view === '食材报价表' ? (
            <QuotePanel />
          ) : view === '单据识别' ? (
            <BillPanel />
          ) : view === '库存报表' ? (
            <StockPanel />
          ) : view === '销售看板' ? (
            <SalesPanel />
          ) : view === '项目' ? (
            <ProjectPage />
          ) : view === '素材库' ? (
            <MaterialLibrary />
          ) : view === '录制' ? (
            <RecordPanel />
          ) : view === '剪辑' ? (
            <ClipPanel />
          ) : view === '知识库' ? (
            <KnowledgePanel />
          ) : view === '对话' ? (
            <MainChat />
          ) : view === '模型设置' ? (
            <SettingsPanel />
          ) : (
            <div className="placeholder">「{view}」模块在后续阶段接入。</div>
          )}
        </div>
      </main>
      <ModuleChat view={view} open={ask} onClose={() => setAsk(false)} />
      <FloatAssistant />
    </div>
  )
}