// 笔友航线图：把两个人所在城市投影到离线世界地图上，画出他们之间的信件航线。
// 纯 SVG 字符串，不依赖任何地图库或网络瓦片；坐标来自等距圆柱投影（见 world-path-data.ts）。
import { escapeHtml } from '../../shared/html.ts'
import type { PenPalRoute } from '../../services/post-office.ts'
import { WORLD_LAND_PATHS, WORLD_MAP_SIZE } from './world-path-data.ts'

const WIDTH = WORLD_MAP_SIZE.width
const HEIGHT = WORLD_MAP_SIZE.height
const LAT_TOP = WORLD_MAP_SIZE.latTop
const LAT_BOTTOM = WORLD_MAP_SIZE.latBottom

function project(lon: number, lat: number): [number, number] {
  const x = ((lon + 180) / 360) * WIDTH
  const y = ((LAT_TOP - lat) / (LAT_TOP - LAT_BOTTOM)) * HEIGHT
  return [x, Math.max(0, Math.min(HEIGHT, y))]
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

// 网格线：每 30 度一条经纬线，纯粹用于营造“地图感”，不参与任何计算。
function gridMarkup(viewBox: { x: number; y: number; width: number; height: number }): string {
  const lines: string[] = []
  for (let lon = -180; lon <= 180; lon += 30) {
    const [x] = project(lon, 0)
    if (x < viewBox.x - 4 || x > viewBox.x + viewBox.width + 4) continue
    lines.push(`<line x1="${x.toFixed(1)}" y1="${viewBox.y.toFixed(1)}" x2="${x.toFixed(1)}" y2="${(viewBox.y + viewBox.height).toFixed(1)}" />`)
  }
  for (let lat = -60; lat <= 80; lat += 20) {
    const [, y] = project(0, lat)
    if (y < viewBox.y - 4 || y > viewBox.y + viewBox.height + 4) continue
    lines.push(`<line x1="${viewBox.x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${(viewBox.x + viewBox.width).toFixed(1)}" y2="${y.toFixed(1)}" />`)
  }
  return `<g class="post-route-grid">${lines.join('')}</g>`
}

function emptyMarkup(route: PenPalRoute): string {
  const hints: string[] = []
  if (route.missingCity.me) hints.push('你还没有设置所在城市')
  if (route.missingCity.penPal) hints.push(`${route.penPal.nickname} 还没有设置所在城市`)
  return `<div class="post-route-empty">
    <p>${hints.length ? '要画出航线，需要先补齐城市：' : '还没有可展示的航线。'}</p>
    <ul>${hints.map((hint) => `<li>${escapeHtml(hint)}</li>`).join('')}</ul>
    <p class="post-route-hint">城市在「设置」里选择；双方都设置后，这里会自动出现连接图。</p>
  </div>`
}

/**
 * 生成航线图的 SVG。视野会根据两座城市的距离自动缩放：
 * 同城时放大到街道级视野，跨国时自动拉远到洲际视野。
 */
export function createRouteMapMarkup(route: PenPalRoute): string {
  const mine = route.me.city
  const theirs = route.penPalCity
  if (!mine || !theirs) return emptyMarkup(route)

  const [x1, y1] = project(mine.lon, mine.lat)
  const [x2, y2] = project(theirs.lon, theirs.lat)
  const midX = (x1 + x2) / 2
  const midY = (y1 + y2) / 2
  const spanX = clamp(Math.abs(x2 - x1) * 2.6, WIDTH * 0.14, WIDTH)
  const spanY = clamp(Math.abs(y2 - y1) * 3.4, HEIGHT * 0.32, HEIGHT)
  const viewBox = {
    x: clamp(midX - spanX / 2, 0, WIDTH - spanX),
    y: clamp(midY - spanY / 2, 0, HEIGHT - spanY),
    width: spanX,
    height: spanY,
  }

  // 每封信一条弧线；最多画 12 条，避免同城大量信件把画面糊满。
  const arcs = route.letters.slice(0, 12).map((letter, index) => {
    const offset = (index % 5 - 2) * 0.045
    const cx = midX + (y2 - y1) * offset
    const cy = midY - (x2 - x1) * offset
    const latest = index === 0 && route.letters.length > 0
    // 最新一条用 SVG 原生 SMIL 动画流动，避免在样式表里新增 @keyframes（会破坏样式基线）
    const flow = latest
      ? '<animate attributeName="stroke-dashoffset" from="0" to="-28" dur="2.2s" repeatCount="indefinite" />'
      : ''
    return `<path class="post-route-arc${latest ? ' is-latest' : ''}" data-direction="${letter.direction}" d="M${x1.toFixed(1)} ${y1.toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}">${flow}</path>`
  })

  const labelOffset = 12
  return `<svg class="post-route-map" viewBox="${viewBox.x.toFixed(1)} ${viewBox.y.toFixed(1)} ${viewBox.width.toFixed(1)} ${viewBox.height.toFixed(1)}" role="img" aria-label="${escapeHtml(mine.name)} 到 ${escapeHtml(theirs.name)} 的信件航线">
    <rect class="post-route-ocean" x="${viewBox.x}" y="${viewBox.y}" width="${viewBox.width}" height="${viewBox.height}" rx="6" />
    <g class="post-route-land">${WORLD_LAND_PATHS.map((path) => `<path d="${path}" />`).join('')}</g>
    ${gridMarkup(viewBox)}
    <g class="post-route-arcs">${arcs.join('')}</g>
    <g class="post-route-points">
      <circle class="post-route-halo" cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="9" />
      <circle class="post-route-core" cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="3.2" />
      <text class="post-route-label" x="${(x1 + labelOffset).toFixed(1)}" y="${(y1 - labelOffset).toFixed(1)}">${escapeHtml(mine.name)}</text>
      <circle class="post-route-halo" cx="${x2.toFixed(1)}" cy="${y2.toFixed(1)}" r="9" />
      <circle class="post-route-core" cx="${x2.toFixed(1)}" cy="${y2.toFixed(1)}" r="3.2" />
      <text class="post-route-label" x="${(x2 + labelOffset).toFixed(1)}" y="${(y2 - labelOffset).toFixed(1)}">${escapeHtml(theirs.name)}</text>
    </g>
  </svg>`
}
