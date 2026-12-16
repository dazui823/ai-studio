import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ProjectRecord } from '../main/services/db.service'
import type { ChatEvent } from '../main/services/chat.service'
import type { PlanRecord } from '../main/services/plan.service'
import type { AppConfig } from '../main/services/config.service'
import type { ImageRecord } from '../main/services/image.service'
import type { UpdateEvent } from '../main/services/updater.service'
import type { KbChunk, KbDoc, KbHit } from '../main/services/knowledge.service'
import type { RecordItem, RecordSource } from '../main/services/record.service'
import type { AssetItem } from '../main/services/asset.service'
import type {
  DashboardData,
  EntryDraft,
  LedgerData,
  LedgerSummary,
  PayableRow,
  LoanInput,
  LoanItem,
  Money3,
  PurchaseAppend,
  PurchaseInput,
  PurchaseItem,
  SalesInput
} from '../main/services/ledger.service'
import type {
  ImportKind,
  ImportPreview,
  ImportReport
} from '../main/services/ledger-import.service'
import type {
  ExpenseDecision,
  ExpensePreview,
  ExpenseCommitResult
} from '../main/services/expense-writeback.service'
import type {
  WritebackConfig,
  WritebackPreview,
  WritebackResult
} from '../main/services/ledger-writeback.service'
import type { EmployeeInput, SalaryData } from '../main/services/salary.service'
import type { SalaryParams } from '../main/services/salary.calc'
import type { QuoteData, QuoteDraftState, QuoteInput } from '../main/services/quote.service'
import type { ComboData, ComboInput } from '../main/services/combo.service'
import type { DishData, DishInput } from '../main/services/dish.service'
import type { StockViewPayload, StockCountInput, StockInInput } from '../main/services/stock.service'
import type { BillDraft } from '../main/services/bill-recognize.service'
import type { BillCommitInput, BillCommitResult } from '../main/services/bill-commit.service'
import type { NameSuggest } from '../main/services/bill-name.service'
import type { MobileGatewayInfo } from '../main/services/mobile-gateway.service'
import type { SupplierOption } from '../main/services/bill-supplier.service'
import type { SalesView } from '../main/services/sales.service'

contextBridge.exposeInMainWorld('appInfo', {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }
})

contextBridge.exposeInMainWorld('dbApi', {
  list: () => ipcRenderer.invoke('db:list') as Promise<ProjectRecord[]>,
  create: (project: ProjectRecord) => ipcRenderer.invoke('db:create', project),
  remove: (ids: string[]) => ipcRenderer.invoke('db:delete', ids) as Promise<ProjectRecord[]>,
  backup: () => ipcRenderer.invoke('db:backup') as Promise<string>,
  pickFolder: () => ipcRenderer.invoke('db:pickFolder') as Promise<string | null>,
  setFolder: (id: string, folder: string) =>
    ipcRenderer.invoke('db:setFolder', id, folder) as Promise<ProjectRecord[]>,
  openFolder: (folder: string) =>
    ipcRenderer.invoke('db:openFolder', folder) as Promise<{ ok: boolean; error?: string }>,
  setActive: (id: string | null) => ipcRenderer.invoke('db:setActive', id) as Promise<void>
})

contextBridge.exposeInMainWorld('chatApi', {
  start: (projectId: string, text: string, images?: string[], scope?: string) =>
    ipcRenderer.invoke('chat:start', projectId, text, images, scope),
  cancel: (projectId: string) => ipcRenderer.invoke('chat:cancel', projectId),
  history: (projectId: string) =>
    ipcRenderer.invoke('chat:history', projectId) as Promise<import('../main/services/chat.service').ChatRecord[]>,
  remove: (recordId: string) =>
    ipcRenderer.invoke('chat:remove', recordId) as Promise<{ status: string }>,
  regen: (projectId: string, scope?: string) =>
    ipcRenderer.invoke('chat:regen', projectId, scope) as Promise<{ status: string }>,
  exportMd: (payload: { name: string; content: string }) =>
    ipcRenderer.invoke('chat:export', payload) as Promise<{ status: string; path?: string }>,
  star: (recordId: string, starred: boolean) =>
    ipcRenderer.invoke('chat:star', recordId, starred) as Promise<{ status: string }>,
  onEvent: (cb: (payload: ChatEvent) => void) => {
    const handler = (_e: unknown, payload: ChatEvent) => cb(payload)
    ipcRenderer.on('chat:event', handler)
    return () => ipcRenderer.removeListener('chat:event', handler)
  }
})

contextBridge.exposeInMainWorld('planApi', {
  list: (projectId: string) => ipcRenderer.invoke('plan:list', projectId) as Promise<PlanRecord[]>,
  create: (projectId: string, sourceText: string) =>
    ipcRenderer.invoke('plan:create', projectId, sourceText) as Promise<PlanRecord>
})

contextBridge.exposeInMainWorld('configApi', {
  get: () => ipcRenderer.invoke('config:get') as Promise<AppConfig>,
  set: (patch: Partial<AppConfig>) => ipcRenderer.invoke('config:set', patch) as Promise<AppConfig>,
  models: () => ipcRenderer.invoke('config:models') as Promise<string[]>
})

contextBridge.exposeInMainWorld('appApi', {
  reportError: (scope: string, err: unknown) =>
    ipcRenderer.invoke('app:reportError', scope, err),
  version: () => ipcRenderer.invoke('app:version') as Promise<string>
})

contextBridge.exposeInMainWorld('updaterApi', {
  check: () => ipcRenderer.invoke('updater:check'),
  download: () => ipcRenderer.invoke('updater:download'),
  install: () => ipcRenderer.invoke('updater:install'),
  onEvent: (cb: (payload: UpdateEvent) => void) => {
    const handler = (_e: unknown, payload: UpdateEvent) => cb(payload)
    ipcRenderer.on('updater:event', handler)
    return () => ipcRenderer.removeListener('updater:event', handler)
  }
})

contextBridge.exposeInMainWorld('imageApi', {
  list: (planId: string) => ipcRenderer.invoke('image:list', planId) as Promise<ImageRecord[]>,
  listAll: () => ipcRenderer.invoke('image:listAll') as Promise<ImageRecord[]>,
  generate: (args: {
    requestId: string
    planId: string
    projectId: string
    prompt: string
  }) => ipcRenderer.invoke('image:generate', args),
  cancel: (requestId: string) => ipcRenderer.invoke('image:cancel', requestId),
  dataUrl: (file: string) => ipcRenderer.invoke('image:dataUrl', file) as Promise<string>
})

contextBridge.exposeInMainWorld('kbApi', {
  list: () => ipcRenderer.invoke('kb:list') as Promise<KbDoc[]>,
  chunks: (docId: string) => ipcRenderer.invoke('kb:chunks', docId) as Promise<KbChunk[]>,
  add: (input: { title?: string; fileName: string; text: string }) =>
    ipcRenderer.invoke('kb:add', input) as Promise<KbDoc>,
  remove: (docId: string) => ipcRenderer.invoke('kb:remove', docId) as Promise<KbDoc[]>,
  addFile: (input: { fileName: string; data: Uint8Array }) =>
    ipcRenderer.invoke('kb:addFile', input) as Promise<KbDoc>,
  extractFile: (input: { fileName: string; data: Uint8Array }) =>
    ipcRenderer.invoke('kb:extractFile', input) as Promise<{ fileName: string; text: string }>,
  search: (query: string, topK?: number) =>
    ipcRenderer.invoke('kb:search', query, topK) as Promise<KbHit[]>
})

contextBridge.exposeInMainWorld('recordApi', {
  sources: () => ipcRenderer.invoke('record:sources') as Promise<RecordSource[]>,
  select: (sourceId: string) => ipcRenderer.invoke('record:select', sourceId),
  save: (input: { data: Uint8Array; durationMs: number; mime: string }) =>
    ipcRenderer.invoke('record:save', input) as Promise<RecordItem>,
  list: () => ipcRenderer.invoke('record:list') as Promise<RecordItem[]>,
  openInSystem: (file: string) => ipcRenderer.invoke('record:open', file),
  remove: (id: string) => ipcRenderer.invoke('record:remove', id) as Promise<RecordItem[]>,
  trim: (input: { id: string; startSec: number; endSec: number }) =>
    ipcRenderer.invoke('record:trim', input) as Promise<RecordItem>,
  fix: (id: string) => ipcRenderer.invoke('record:fix', id) as Promise<RecordItem[]>,
  concat: (ids: string[]) => ipcRenderer.invoke('record:concat', ids) as Promise<RecordItem>
})

contextBridge.exposeInMainWorld('assetApi', {
  list: () => ipcRenderer.invoke('asset:list') as Promise<AssetItem[]>,
  remove: (id: string) => ipcRenderer.invoke('asset:remove', id) as Promise<AssetItem[]>,
  open: (id: string) => ipcRenderer.invoke('asset:open', id) as Promise<boolean>
})

contextBridge.exposeInMainWorld('subtitleApi', {
  generate: (recordId: string) =>
    ipcRenderer.invoke('subtitle:generate', recordId) as Promise<{
      srt: string
      text: string
      cueCount: number
      charCount: number
      durationSec: number
      audioBytes: number
    }>,
  saveSrt: (suggestedName: string, srt: string) =>
    ipcRenderer.invoke('subtitle:save', suggestedName, srt) as Promise<string>
})

contextBridge.exposeInMainWorld('coverApi', {
  grab: (recordId: string, timeSec: number) =>
    ipcRenderer.invoke('cover:grab', recordId, timeSec) as Promise<string>,
  save: (dataUrl: string, suggestedName: string) =>
    ipcRenderer.invoke('cover:save', dataUrl, suggestedName) as Promise<string>
})

contextBridge.exposeInMainWorld('exportApi', {
  vertical: (recordId: string, mode: 'blur' | 'pad' | 'crop') =>
    ipcRenderer.invoke('export:vertical', recordId, mode) as Promise<string>
})

contextBridge.exposeInMainWorld('ledgerApi', {
  get: () => ipcRenderer.invoke('ledger:get') as Promise<LedgerData>,
  summary: () => ipcRenderer.invoke('ledger:summary') as Promise<LedgerSummary>,
  payable: () => ipcRenderer.invoke('ledger:payable') as Promise<PayableRow[]>,
  reset: () => ipcRenderer.invoke('ledger:reset') as Promise<void>,
  dashboard: () => ipcRenderer.invoke('ledger:dashboard') as Promise<DashboardData>,
  import: (kind: ImportKind) =>
    ipcRenderer.invoke('ledger:import', kind) as Promise<ImportReport | { canceled: true }>,
  previewImport: (kind: ImportKind) =>
    ipcRenderer.invoke('ledger:import:preview', kind) as Promise<
      ImportPreview | { canceled: true }
    >,
  commitImport: (token: string) =>
    ipcRenderer.invoke('ledger:import:commit', token) as Promise<ImportReport | { error: string }>,
  saveSales: (items: SalesInput[]) =>
    ipcRenderer.invoke('ledger:saveSales', items) as Promise<{ saved: number; dates: string[] }>,
  writebackConfig: () => ipcRenderer.invoke('ledger:writeback:config') as Promise<WritebackConfig>,
  pickWritebackFile: () =>
    ipcRenderer.invoke('ledger:writeback:pick') as Promise<WritebackConfig | { canceled: true }>,
  setWriteback: (patch: Partial<WritebackConfig>) =>
    ipcRenderer.invoke('ledger:writeback:set', patch) as Promise<WritebackConfig>,
  runWriteback: (dates?: string[]) =>
    ipcRenderer.invoke('ledger:writeback:run', dates) as Promise<WritebackResult>,
  previewWriteback: (dates?: string[]) =>
    ipcRenderer.invoke('ledger:writeback:preview', dates) as Promise<WritebackPreview>,
  saveDraft: (draft: EntryDraft) =>
    ipcRenderer.invoke('ledger:draft:save', draft) as Promise<void>,
  loadDraft: () => ipcRenderer.invoke('ledger:draft:load') as Promise<EntryDraft | null>,
  clearDraft: () => ipcRenderer.invoke('ledger:draft:clear') as Promise<void>,
  savePurchase: (input: PurchaseInput) =>
    ipcRenderer.invoke('ledger:purchase:save', input) as Promise<PurchaseItem>,
  savePurchaseBatch: (inputs: PurchaseInput[]) =>
    ipcRenderer.invoke('ledger:purchase:saveBatch', inputs) as Promise<PurchaseItem[]>,
  deletePurchase: (id: string) =>
    ipcRenderer.invoke('ledger:purchase:delete', id) as Promise<boolean>,
  appendPurchases: (inputs: PurchaseAppend[]) =>
    ipcRenderer.invoke('ledger:purchase:append', inputs) as Promise<PurchaseItem[]>,
  saveLoan: (input: LoanInput) => ipcRenderer.invoke('ledger:loan:save', input) as Promise<LoanItem>,
  deleteLoan: (id: string) => ipcRenderer.invoke('ledger:loan:delete', id) as Promise<boolean>,
  saveBankOpening: (month: string, money: Money3) =>
    ipcRenderer.invoke('ledger:opening:save', month, money) as Promise<Record<string, Money3>>,
  suppliers: () => ipcRenderer.invoke('ledger:suppliers') as Promise<string[]>
})

contextBridge.exposeInMainWorld('workbookApi', {
  export: () => ipcRenderer.invoke('workbook:export') as Promise<{
    ok: boolean
    canceled?: boolean
    file?: string
    sheets?: number
    rows?: number
    error?: string
  }>,
  previewImport: () =>
    ipcRenderer.invoke('workbook:import:preview') as Promise<{
      ok: boolean
      canceled?: boolean
      file?: string
      plans: {
        sheet: string
        target: string
        add: number
        update: number
        skip: number
        warnings: string[]
      }[]
      totalAdd: number
      totalUpdate: number
      warnings: string[]
      error?: string
    }>,
  runImport: (file: string) =>
    ipcRenderer.invoke('workbook:import:run', file) as Promise<{
      ok: boolean
      file?: string
      plans: {
        sheet: string
        target: string
        add: number
        update: number
        skip: number
        warnings: string[]
      }[]
      totalAdd: number
      totalUpdate: number
      warnings: string[]
      error?: string
    }>
})

contextBridge.exposeInMainWorld('dishImportApi', {
  preview: () =>
    ipcRenderer.invoke('dish:import:preview') as Promise<{
      ok: boolean
      canceled?: boolean
      file?: string
      sheet?: string
      total: number
      lines: number
      warnings: string[]
      error?: string
    }>,
  run: (file: string) =>
    ipcRenderer.invoke('dish:import:run', file) as Promise<{
      ok: boolean
      file?: string
      sheet?: string
      total: number
      lines: number
      warnings: string[]
      error?: string
    }>
})

contextBridge.exposeInMainWorld('expenseApi', {
  preview: (month: string) => ipcRenderer.invoke('expense:preview', month) as Promise<ExpensePreview>,
  commit: (decisions: ExpenseDecision[]) =>
    ipcRenderer.invoke('expense:commit', decisions) as Promise<ExpenseCommitResult>,
  pick: () =>
    ipcRenderer.invoke('expense:pick') as Promise<{ file: string } | { canceled: true }>,
  config: () => ipcRenderer.invoke('expense:config') as Promise<WritebackConfig>
})

contextBridge.exposeInMainWorld('uiApi', {
  getPrefs: () => ipcRenderer.invoke('ui:prefs:get'),
  setTheme: (theme: string) => ipcRenderer.invoke('ui:prefs:setTheme', theme)
})

contextBridge.exposeInMainWorld('salaryApi', {
  get: () => ipcRenderer.invoke('salary:get') as Promise<SalaryData>,
  saveEmployee: (input: EmployeeInput) =>
    ipcRenderer.invoke('salary:saveEmployee', input) as Promise<SalaryData>,
  deleteEmployee: (id: string) => ipcRenderer.invoke('salary:deleteEmployee', id) as Promise<SalaryData>,
  setDuty: (id: string, monthIndex: number, duty: number | null) =>
    ipcRenderer.invoke('salary:setDuty', id, monthIndex, duty) as Promise<SalaryData>,
  saveParams: (patch: Partial<SalaryParams>) =>
    ipcRenderer.invoke('salary:saveParams', patch) as Promise<SalaryData>,
  reset: () => ipcRenderer.invoke('salary:reset') as Promise<SalaryData>
})

contextBridge.exposeInMainWorld('quoteApi', {
  get: () => ipcRenderer.invoke('quote:get') as Promise<QuoteData>,
  save: (input: QuoteInput) => ipcRenderer.invoke('quote:save', input) as Promise<QuoteData>,
  remove: (id: string) => ipcRenderer.invoke('quote:delete', id) as Promise<QuoteData>,
  reset: () => ipcRenderer.invoke('quote:reset') as Promise<QuoteData>,
  pin: (name: string, unit: string, supplier: string) =>
    ipcRenderer.invoke('quote:pin', name, unit, supplier) as Promise<QuoteData>,
  saveDraft: (d: QuoteDraftState) =>
    ipcRenderer.invoke('quote:draft:save', d) as Promise<void>,
  loadDraft: () => ipcRenderer.invoke('quote:draft:load') as Promise<QuoteDraftState | null>,
  clearDraft: () => ipcRenderer.invoke('quote:draft:clear') as Promise<void>
})

contextBridge.exposeInMainWorld('comboApi', {
  get: () => ipcRenderer.invoke('combo:get') as Promise<ComboData>,
  save: (input: ComboInput) => ipcRenderer.invoke('combo:save', input) as Promise<ComboData>,
  remove: (id: string) => ipcRenderer.invoke('combo:delete', id) as Promise<ComboData>,
  reset: () => ipcRenderer.invoke('combo:reset') as Promise<ComboData>
})

contextBridge.exposeInMainWorld('dishApi', {
  get: () => ipcRenderer.invoke('dish:get') as Promise<DishData>,
  save: (input: DishInput) => ipcRenderer.invoke('dish:save', input) as Promise<DishData>,
  remove: (id: string) => ipcRenderer.invoke('dish:delete', id) as Promise<DishData>,
  reset: () => ipcRenderer.invoke('dish:reset') as Promise<DishData>
})

contextBridge.exposeInMainWorld('stockApi', {
  view: () => ipcRenderer.invoke('stock:view') as Promise<StockViewPayload>,
  save: (input: StockCountInput) => ipcRenderer.invoke('stock:save', input) as Promise<StockViewPayload>,
  remove: (id: string) => ipcRenderer.invoke('stock:delete', id) as Promise<StockViewPayload>,
  safety: (product: string, unit: string, qty: number) =>
    ipcRenderer.invoke('stock:safety', product, unit, qty) as Promise<StockViewPayload>,
  reset: () => ipcRenderer.invoke('stock:reset') as Promise<StockViewPayload>,
  saveIn: (input: StockInInput) =>
    ipcRenderer.invoke('stock:in:save', input) as Promise<StockViewPayload>,
  removeIn: (id: string) => ipcRenderer.invoke('stock:in:delete', id) as Promise<StockViewPayload>
})

contextBridge.exposeInMainWorld('billApi', {
  pick: () => ipcRenderer.invoke('bill:pick') as Promise<string | null>,
  preview: (imagePath: string) => ipcRenderer.invoke('bill:preview', imagePath) as Promise<string>,
  recognize: (imagePath: string) =>
    ipcRenderer.invoke('bill:recognize', imagePath) as Promise<BillDraft>,
  /** 拖进来的是 File 对象，Electron 45 只能靠 webUtils 换回真实路径 */
  pathOfFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file)
    } catch {
      return ''
    }
  },
  commit: (input: BillCommitInput) =>
    ipcRenderer.invoke('bill:commit', input) as Promise<BillCommitResult>,
  /** 品名像哪个：只用来提示，不改任何数据 */
  suggest: (names: string[]) =>
    ipcRenderer.invoke('bill:suggest', names) as Promise<NameSuggest[]>,
  /** 手机传上来一张单据图，主进程推过来；返回取消订阅用的函数 */
  onMobileShot: (cb: (path: string) => void) => {
    const fn = (_e: unknown, path: string): void => cb(path)
    ipcRenderer.on('mobile:shot', fn)
    return () => {
      ipcRenderer.off('mobile:shot', fn)
    }
  },
  /** 页面刚起来时补取一次：启动那会儿传上来的图，事件没人接就存这儿了 */
  takePending: () => ipcRenderer.invoke('mobile:take-pending') as Promise<string | null>,
  /** 供货商下拉：历史名字 + 还欠多少 + 最近进货日 */
  supplierOptions: () => ipcRenderer.invoke('bill:supplier-options') as Promise<SupplierOption[]>
})

contextBridge.exposeInMainWorld('mobileApi', {
  /** 手机拍照入库的连接信息：地址、端口、收件目录 */
  info: () => ipcRenderer.invoke('mobile:info') as Promise<MobileGatewayInfo>
})

contextBridge.exposeInMainWorld('salesApi', {
  view: () => ipcRenderer.invoke('sales:view') as Promise<SalesView>,
  import: () => ipcRenderer.invoke('sales:import') as Promise<SalesView | null>,
  remove: (date: string) => ipcRenderer.invoke('sales:delete', date) as Promise<SalesView>
})

