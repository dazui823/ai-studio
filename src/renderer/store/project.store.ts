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
  create: (input: { name: string; description: string }) => Promise<void>
  removeByIds: (ids: string[]) => Promise<void>
}

export const useProjectStore = create<ProjectState>((set) => ({
  projects: [],
  activeId: null,
  loaded: false,
  init: async () => {
    const list = await window.dbApi.list()
    set({ projects: list, loaded: true, activeId: list[0]?.id ?? null })
  },
  select: (id) => set({ activeId: id }),
  create: async (input) => {
    const now = Date.now()
    const project = ProjectSchema.parse({
      id: nextId(),
      name: input.name.trim(),
      description: input.description.trim(),
      createdAt: now,
      updatedAt: now
    })
    await window.dbApi.create(project)
    set((s) => ({ projects: [...s.projects, project], activeId: project.id }))
  },
  removeByIds: async (ids) => {
    const remaining = await window.dbApi.remove(ids)
    set((s) => ({
      projects: remaining,
      activeId: remaining.some((p) => p.id === s.activeId)
        ? s.activeId
        : (remaining[0]?.id ?? null)
    }))
  }
}))
