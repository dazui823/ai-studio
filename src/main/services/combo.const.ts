/**
 * 套餐的两种类型和分组顺序（3.1-M17）
 *
 * 单独放一个文件，因为渲染进程也要用这两个常量。
 * combo.service.ts 里 import 了 electron 的 ipcMain，渲染进程一引整个页面就白屏。
 */

export const COMBO_KINDS = ['散客套餐', '宴席'] as const

/** 套餐里的菜按这个顺序排，看着才像菜单 */
export const COMBO_GROUPS = ['凉菜', '热菜', '素菜', '汤', '主食', '菜品'] as const