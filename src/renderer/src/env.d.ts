/// <reference types="vite/client" />
import type { ProjectRecord } from '../../main/services/db.service'
import type { ChatEvent, ChatRecord } from '../../main/services/chat.service'
import type { PlanRecord } from '../../main/services/plan.service'
import type { AppConfig } from '../../main/services/config.service'
import type { ImageRecord } from '../../main/services/image.service'
import type { UpdateEvent } from '../../main/services/updater.service'
import type { KbChunk, KbDoc, KbHit } from '../../main/services/knowledge.service'
import type { RecordItem, RecordSource } from '../../main/services/record.service'
import type { AssetItem } from '../../main/services/asset.service'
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
} from '../../main/services/ledger.service'
import type {
  ImportKind,
  ImportPreview,
  ImportReport
} from '../../main/services/ledger-import.service'
import type {
  WritebackConfig,
  WritebackPreview,
  WritebackResult
} from '../../main/services/ledger-writeback.service'
import type {
  ExpenseCommitResult,
  ExpenseDecision,
  ExpensePreview
} from '../../main/services/expense-writeback.service'
import type { EmployeeInput, SalaryData } from '../../main/services/salary.service'
import type { SupplierOption } from '../../main/services/bill-supplier.service'
import type { QuoteData, QuoteDraftState, QuoteInput } from '../../main/services/quote.service'
import type { ComboData, ComboInput } from '../../main/services/combo.service'
import type { DishData, DishInput } from '../../main/services/dish.service'
import type { StockViewPayload, StockCountInput, StockInInput } from '../../main/services/stock.service'
import type { BillDraft } from '../../main/services/bill-recognize.service'
import type { BillCommitInput, BillCommitResult } from '../../main/services/bill-commit.service'
import type { NameSuggest } from '../../main/services/bill-name.service'
import type { SalesView } from '../../main/services/sales.service'
import type { SalaryParams } from '../../main/services/salary.calc'

declare global {
  interface Window {
    dbApi: {
      list: () => Promise<ProjectRecord[]>
      create: (project: ProjectRecord) => Promise<ProjectRecord>
      remove: (ids: string[]) => Promise<ProjectRecord[]>
      backup: () => Promise<string>
      pickFolder: () => Promise<string | null>
      setFolder: (id: string, folder: string) => Promise<ProjectRecord[]>
      openFolder: (folder: string) => Promise<{ ok: boolean; error?: string }>
      setActive: (id: string | null) => Promise<void>
    }
    chatApi: {
      start: (projectId: string, text: string, images?: string[], scope?: string) => Promise<unknown>
      cancel: (projectId: string) => Promise<unknown>
      history: (projectId: string) => Promise<ChatRecord[]>
      remove: (recordId: string) => Promise<{ status: string }>
      regen: (projectId: string, scope?: string) => Promise<{ status: string }>
      exportMd: (payload: { name: string; content: string }) => Promise<{ status: string; path?: string }>
      star: (recordId: string, starred: boolean) => Promise<{ status: string }>
      onEvent: (cb: (payload: ChatEvent) => void) => () => void
    }
    planApi: {
      list: (projectId: string) => Promise<PlanRecord[]>
      create: (projectId: string, sourceText: string) => Promise<PlanRecord>
    }
    configApi: {
      get: () => Promise<AppConfig>
      set: (patch: Partial<AppConfig>) => Promise<AppConfig>
      models: () => Promise<string[]>
    }
    appApi: {
      reportError: (scope: string, err: unknown) => Promise<unknown>
      version: () => Promise<string>
    }
    updaterApi: {
      check: () => Promise<unknown>
      download: () => Promise<unknown>
      install: () => Promise<unknown>
      onEvent: (cb: (payload: UpdateEvent) => void) => () => void
    }
    imageApi: {
      list: (planId: string) => Promise<ImageRecord[]>
      listAll: () => Promise<ImageRecord[]>
      generate: (args: {
        requestId: string
        planId: string
        projectId: string
        prompt: string
      }) => Promise<{ record: ImageRecord; dataUrl: string }>
      cancel: (requestId: string) => Promise<unknown>
      dataUrl: (file: string) => Promise<string>
    }
    kbApi: {
      list: () => Promise<KbDoc[]>
      chunks: (docId: string) => Promise<KbChunk[]>
      add: (input: { title?: string; fileName: string; text: string }) => Promise<KbDoc>
      remove: (docId: string) => Promise<KbDoc[]>
      addFile: (input: { fileName: string; data: Uint8Array }) => Promise<KbDoc>
      extractFile: (input: { fileName: string; data: Uint8Array }) => Promise<{ fileName: string; text: string }>
      search: (query: string, topK?: number) => Promise<KbHit[]>
    }
    assetApi: {
      list: () => Promise<AssetItem[]>
      remove: (id: string) => Promise<AssetItem[]>
      open: (id: string) => Promise<boolean>
    }
    recordApi: {
      sources: () => Promise<RecordSource[]>
      select: (sourceId: string) => Promise<unknown>
      save: (input: { data: Uint8Array; durationMs: number; mime: string }) => Promise<RecordItem>
      list: () => Promise<RecordItem[]>
      openInSystem: (file: string) => Promise<unknown>
      remove: (id: string) => Promise<RecordItem[]>
      trim: (input: { id: string; startSec: number; endSec: number }) => Promise<RecordItem>
      fix: (id: string) => Promise<RecordItem[]>
      concat: (ids: string[]) => Promise<RecordItem>
    }
    subtitleApi: {
      generate: (recordId: string) => Promise<{
        srt: string
        text: string
        cueCount: number
        charCount: number
        durationSec: number
        audioBytes: number
      }>
      saveSrt: (suggestedName: string, srt: string) => Promise<string>
    }
    coverApi: {
      grab: (recordId: string, timeSec: number) => Promise<string>
      save: (dataUrl: string, suggestedName: string) => Promise<string>
    }
    exportApi: {
      vertical: (recordId: string, mode: 'blur' | 'pad' | 'crop') => Promise<string>
    }
    workbookApi: {
      export: () => Promise<{
        ok: boolean
        canceled?: boolean
        file?: string
        sheets?: number
        rows?: number
        error?: string
      }>
      previewImport: () => Promise<{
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
      }>
      runImport: (file: string) => Promise<{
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
    }
    dishImportApi: {
      preview: () => Promise<{
        ok: boolean
        canceled?: boolean
        file?: string
        sheet?: string
        total: number
        lines: number
        warnings: string[]
        error?: string
      }>
      run: (file: string) => Promise<{
        ok: boolean
        file?: string
        sheet?: string
        total: number
        lines: number
        warnings: string[]
        error?: string
      }>
    }
    ledgerApi: {
      get: () => Promise<LedgerData>
      summary: () => Promise<LedgerSummary>
      payable: () => Promise<PayableRow[]>
      reset: () => Promise<void>
      dashboard: () => Promise<DashboardData>
      import: (kind: ImportKind) => Promise<ImportReport | { canceled: true }>
      previewImport: (kind: ImportKind) => Promise<ImportPreview | { canceled: true }>
      commitImport: (token: string) => Promise<ImportReport | { error: string }>
      saveSales: (items: SalesInput[]) => Promise<{ saved: number; dates: string[] }>
      writebackConfig: () => Promise<WritebackConfig>
      pickWritebackFile: () => Promise<WritebackConfig | { canceled: true }>
      setWriteback: (patch: Partial<WritebackConfig>) => Promise<WritebackConfig>
      runWriteback: (dates?: string[]) => Promise<WritebackResult>
      previewWriteback: (dates?: string[]) => Promise<WritebackPreview>
      saveDraft: (draft: EntryDraft) => Promise<void>
      loadDraft: () => Promise<EntryDraft | null>
      clearDraft: () => Promise<void>
      savePurchase: (input: PurchaseInput) => Promise<PurchaseItem>
      savePurchaseBatch: (inputs: PurchaseInput[]) => Promise<PurchaseItem[]>
      deletePurchase: (id: string) => Promise<boolean>
      appendPurchases: (inputs: PurchaseAppend[]) => Promise<PurchaseItem[]>
      saveLoan: (input: LoanInput) => Promise<LoanItem>
      deleteLoan: (id: string) => Promise<boolean>
      saveBankOpening: (month: string, money: Money3) => Promise<Record<string, Money3>>
      suppliers: () => Promise<string[]>
    }
    expenseApi: {
      preview: (month: string) => Promise<ExpensePreview>
      commit: (decisions: ExpenseDecision[]) => Promise<ExpenseCommitResult>
      pick: () => Promise<{ file: string } | { canceled: true }>
      config: () => Promise<WritebackConfig>
    }
    uiApi: {
      getPrefs: () => Promise<{ theme: string }>
      setTheme: (theme: string) => Promise<{ theme: string }>
    }
    salaryApi: {
      get: () => Promise<SalaryData>
      saveEmployee: (input: EmployeeInput) => Promise<SalaryData>
      deleteEmployee: (id: string) => Promise<SalaryData>
      setDuty: (id: string, monthIndex: number, duty: number | null) => Promise<SalaryData>
      saveParams: (patch: Partial<SalaryParams>) => Promise<SalaryData>
      reset: () => Promise<SalaryData>
    }
    quoteApi: {
      get: () => Promise<QuoteData>
      save: (input: QuoteInput) => Promise<QuoteData>
      remove: (id: string) => Promise<QuoteData>
      reset: () => Promise<QuoteData>
      pin: (name: string, unit: string, supplier: string) => Promise<QuoteData>
      saveDraft: (d: QuoteDraftState) => Promise<void>
      loadDraft: () => Promise<QuoteDraftState | null>
      clearDraft: () => Promise<void>
    }
    dishApi: {
      get: () => Promise<DishData>
      save: (input: DishInput) => Promise<DishData>
      remove: (id: string) => Promise<DishData>
      reset: () => Promise<DishData>
    }
    comboApi: {
      get: () => Promise<ComboData>
      save: (input: ComboInput) => Promise<ComboData>
      remove: (id: string) => Promise<ComboData>
      reset: () => Promise<ComboData>
    }
    stockApi: {
      view: () => Promise<StockViewPayload>
      save: (input: StockCountInput) => Promise<StockViewPayload>
      remove: (id: string) => Promise<StockViewPayload>
      safety: (product: string, unit: string, qty: number) => Promise<StockViewPayload>
      reset: () => Promise<StockViewPayload>
      saveIn: (input: StockInInput) => Promise<StockViewPayload>
      removeIn: (id: string) => Promise<StockViewPayload>
    }
    billApi: {
      pick: () => Promise<string | null>
      preview: (imagePath: string) => Promise<string>
      recognize: (imagePath: string) => Promise<BillDraft>
      pathOfFile: (file: File) => string
      commit: (input: BillCommitInput) => Promise<BillCommitResult>
      suggest: (names: string[]) => Promise<NameSuggest[]>
      onMobileShot: (cb: (path: string) => void) => () => void
      takePending: () => Promise<string | null>
      supplierOptions: () => Promise<SupplierOption[]>
    }
    mobileApi: {
      info: () => Promise<{
        running: boolean
        ip: string
        port: number
        url: string
        inbox: string
        error: string
      }>
    }
    salesApi: {
      view: () => Promise<SalesView>
      import: () => Promise<SalesView | null>
      remove: (date: string) => Promise<SalesView>
    }
  }
}

export {}
