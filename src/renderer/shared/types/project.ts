import { z } from 'zod'

export const ProjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1, '项目名不能为空'),
  description: z.string().default(''),
  folder: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number()
})

export type Project = z.infer<typeof ProjectSchema>

export const NewProjectInputSchema = ProjectSchema.pick({
  name: true,
  description: true
}).extend({
  folder: z.string().optional()
})

export type NewProjectInput = z.infer<typeof NewProjectInputSchema>
