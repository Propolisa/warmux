export const ENGINE_PO: string
export const WEB_PO: string
export const SRC: string
export const STRING: string
export function sources(dir?: string): [path: string, text: string][]
export function unquote(literal: string): string
export function pageMsgids(files?: [string, string][]): string[]
export function readPo(file: string): { msgid: string; msgstr: string; fuzzy: boolean }[]
export function translations(file: string): Record<string, string>
export function languages(): string[]
export function messages(lang: string): Record<string, string>
export function webMsgids(msgids?: string[]): string[]
