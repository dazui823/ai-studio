import { create } from 'zustand'

export type ViewKey =
  | '工作台'
  | '录入'
  | '账本'
  | '供货商'
  | '供货商档案'
  | '消耗成本'
  | '薪酬'
  | '贷款'
  | '菜单/菜品库'
  | '套餐'
  | '食材报价表'
  | '单据识别'
  | '库存报表'
  | '销售看板'
  | '项目'
  | '素材库'
  | '录制'
  | '剪辑'
  | '知识库'
  | '对话'
  | '模型设置'

interface UiState {
  view: ViewKey
  setView: (view: ViewKey) => void
  /** 手机刚传上来的单据图，切到单据识别页时自动加载 */
  pendingBill: string
  setPendingBill: (path: string) => void
}

export const useUiStore = create<UiState>((set) => ({
  view: '工作台',
  setView: (view) => set({ view }),
  pendingBill: '',
  setPendingBill: (pendingBill) => set({ pendingBill })
}))

const COMMAND_RULES: { match: RegExp; view: ViewKey; label: string }[] = [
  { match: /打开项目|去项目|项目页/, view: '项目', label: '项目' },
  { match: /看素材|素材库|素材/, view: '素材库', label: '素材库' },
  { match: /知识库|资料库|文档库/, view: '知识库', label: '知识库' },
  { match: /录制|录屏|屏幕录制/, view: '录制', label: '录制' },
  { match: /剪辑|剪切|剪视频|裁剪/, view: '剪辑', label: '剪辑' },
  { match: /生成方案|策划方案|方案/, view: '项目', label: '项目' },
  { match: /模型设置|设置|密钥/, view: '模型设置', label: '模型设置' }
]

/** 识别跳转指令；未命中返回 null，按普通对话处理。 */
export function matchCommand(text: string): { view: ViewKey; label: string } | null {
  const t = text.trim()
  for (const rule of COMMAND_RULES) {
    if (rule.match.test(t)) return { view: rule.view, label: rule.label }
  }
  return null
}

