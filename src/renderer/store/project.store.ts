import { create } from 'zustand'
import { Project, ProjectSchema } from '../shared/types/project'

let counter = 0
const nextId = () => `proj-${Date.now()}-${counter++}`

interface ProjectState {
  projects: Project[]
  activeId: string | null
  loaded: boolean
  init: () => Promise<void>
  select: (id: string) => void
  create: (input: { name: string; description: string; folder?: string }) => Promise<void>
  removeByIds: (ids: string[]) => Promise<void>
  setFolder: (id: string, folder: string) => Promise<void>
  openFolder: (folder: string) => Promise<{ ok: boolean; error?: string }>
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  projects: [],
  activeId: null,
  loaded: false,
  init: async () => {
    const list = await window.dbApi.list()
    const first = list[0]?.id ?? null
    set({ projects: list, loaded: true, activeId: first })
    // 主进程靠 workspace.json 决定导出/导入的默认目录，选中就得同步过去
    await window.dbApi.setActive(first)
  },
  select: (id) => {
    set({ activeId: id })
    void window.dbApi.setActive(id)
  },
  create: async (input) => {
    const now = Date.now()
    const project = ProjectSchema.parse({
      id: nextId(),
      name: input.name.trim(),
      description: input.description.trim(),
      folder: input.folder,
      createdAt: now,
      updatedAt: now
    })
    await window.dbApi.create(project)
    set((s) => ({ projects: [...s.projects, project], activeId: project.id }))
    void window.dbApi.setActive(project.id)
  },
  removeByIds: async (ids) => {
    const remaining = await window.dbApi.remove(ids)
    const s = get()
    const nextActive = remaining.some((p) => p.id === s.activeId)
      ? s.activeId
      : (remaining[0]?.id ?? null)
    set({ projects: remaining, activeId: nextActive })
    void window.dbApi.setActive(nextActive)
  },
  setFolder: async (id, folder) => {
    const next = await window.dbApi.setFolder(id, folder)
    set({ projects: next })
  },
  openFolder: (folder) => window.dbApi.openFolder(folder)
}))