import { create } from 'zustand'
import { Project, ProjectSchema } from '../shared/types/project'

let counter = 0
const nextId = () => `proj-${Date.now()}-${counter++}`

interface ProjectState {
  projects: Project[]
  activeId: string | null
  select: (id: string) => void
  create: (input: { name: string; description: string }) => Project
}

export const useProjectStore = create<ProjectState>((set) => ({
  projects: [],
  activeId: null,
  select: (id) => set({ activeId: id }),
  create: (input) => {
    const now = Date.now()
    const project = ProjectSchema.parse({
      id: nextId(),
      name: input.name.trim(),
      description: input.description.trim(),
      createdAt: now,
      updatedAt: now
    })
    set((state) => ({ projects: [...state.projects, project], activeId: project.id }))
    return project
  }
}))
