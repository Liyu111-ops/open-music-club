// 邮局模块的兼容层：这个模块是原生 TS 页面，依赖的一些共享工具在 React 重构时改了名字或位置。
// 这里集中适配，避免散落到每个文件里，也方便上游以后调整时只改一处。
import type { SearchItem, SearchKind, SearchSource } from '../../shared/music.ts'
import { toNeteaseSearchItems } from '../../services/music/search.ts'

// 原生 DOM 拼接模板没有自动转义，统一在这里做。
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    if (character === '&') return '&amp;'
    if (character === '<') return '&lt;'
    if (character === '>') return '&gt;'
    if (character === '"') return '&quot;'
    return '&#39;'
  })
}

const icon = (body: string): string =>
  `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`

// 只保留邮局用到的图标；值都是可直接插进模板的 SVG 字符串。
export const uiIcons = Object.freeze({
  left: icon('<path d="M19 12H5m0 0 6-6m-6 6 6 6"/>'),
  mail: icon('<path d="M4 4h16v12H9l-5 4z"/><path d="M8 8h8M8 12h5"/>'),
  play: icon('<path d="m8 4 13 8-13 8z" fill="currentColor" stroke="none"/>'),
  playlistAdd: icon('<rect x="3" y="3" width="18" height="18" rx="4"/><path d="M12 7v10M7 12h10"/>'),
  plus: icon('<path d="M12 5v14M5 12h14"/>'),
  search: icon('<circle cx="10.5" cy="10.5" r="5.8"/><path d="m15 15 5 5"/>'),
})

// 选歌器需要在本地缓存里按关键字过滤；上游把这段逻辑放进了 React 组件里。
export function filterSearchItems(
  items: SearchItem[],
  query: string,
  source: SearchSource,
  kind: SearchKind,
): SearchItem[] {
  const term = query.trim().toLocaleLowerCase()
  return items.filter((item) => {
    if (item.source !== source || item.kind !== kind) return false
    if (!term) return true
    return `${item.title} ${item.artist} ${item.album ?? ''}`.toLocaleLowerCase().includes(term)
  })
}

// 网易云搜索：上游只保留了结果转换函数，这里补一个最小的请求封装。
export async function fetchNeteaseSearchItems(
  keyword: string,
  kind: SearchKind,
  fetcher: typeof fetch = window.fetch.bind(window),
  signal?: AbortSignal,
): Promise<SearchItem[]> {
  const type = kind === 'song' ? '1' : kind === 'album' ? '10' : '100'
  const response = await fetcher(
    `/api/netease/search?keywords=${encodeURIComponent(keyword)}&type=${type}`,
    { credentials: 'same-origin', signal },
  )
  if (!response.ok) throw new Error('网易云搜索暂时不可用')
  return toNeteaseSearchItems(await response.json(), kind)
}
