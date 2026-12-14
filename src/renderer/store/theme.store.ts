import { create } from 'zustand'

export type ThemeKey = 'default' | 'moyu' | 'xuanzhi' | 'baici' | 'zhuying' | 'yexun'

export interface ThemeMeta {
  key: ThemeKey
  name: string
  desc: string
  /** 预览色块：底色 + 强调色 */
  swatch: [string, string]
}

export const THEMES: ThemeMeta[] = [
  { key: 'default', name: '默认', desc: '白底蓝调，原来的样子', swatch: ['#ffffff', '#165dff'] },
  { key: 'moyu', name: '墨玉', desc: '深炭黑 + 琥珀金，晚上对账不刺眼', swatch: ['#0d0f13', '#c8a15a'] },
  { key: 'xuanzhi', name: '宣纸', desc: '米白 + 朱砂，账房气质', swatch: ['#f5f1e8', '#a8322d'] },
  { key: 'baici', name: '白瓷', desc: '纯白 + 电光蓝，直角极简', swatch: ['#ffffff', '#0057ff'] },
  { key: 'zhuying', name: '竹影', desc: '绿灰 + 竹青，久看不累', swatch: ['#f2f5f0', '#3f6b4a'] },
  { key: 'yexun', name: '夜巡', desc: '蓝黑 + 青霓虹，监控大屏质感', swatch: ['#0a0d13', '#22d3ee'] }
]

function applyTheme(t: ThemeKey): void {
  document.documentElement.setAttribute('data-theme', t)
}

function normalize(v: unknown): ThemeKey {
  return THEMES.some((x) => x.key === v) ? (v as ThemeKey) : 'default'
}

interface ThemeState {
  theme: ThemeKey
  ready: boolean
  init: () => Promise<void>
  setTheme: (t: ThemeKey) => void
}

export const useThemeStore = create<ThemeState>((set) => ({
  theme: 'default',
  ready: false,
  init: async () => {
    try {
      const p = await window.uiApi.getPrefs()
      const t = normalize(p?.theme)
      applyTheme(t)
      set({ theme: t, ready: true })
    } catch {
      applyTheme('default')
      set({ theme: 'default', ready: true })
    }
  },
  setTheme: (t) => {
    const key = normalize(t)
    applyTheme(key)
    set({ theme: key })
    void window.uiApi.setTheme(key).catch(() => undefined)
  }
}))