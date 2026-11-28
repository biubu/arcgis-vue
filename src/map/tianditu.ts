/**
 * 天地图 WMTS 底图工具
 * Key 免费申请：https://console.tianditu.gov.cn（.env 中配置 VITE_TIANDITU_KEY）
 *
 * 注意：VITE_ 前缀的变量会被打进前端产物，天地图 Key 属于「公开的客户端 Key」，
 * 必须在控制台绑定部署域名，不要当成服务端密钥使用。
 */
import WebTileLayer from '@arcgis/core/layers/WebTileLayer'

const SUBDOMAINS = ['0', '1', '2', '3', '4', '5', '6', '7']

/** 天地图图层名固定为 2~6 位小写字母（img/vec/cva/cvw/ter/cta…） */
const LAYER_NAME_PATTERN = /^[a-z]{2,6}$/
/** Key 只允许常见的 Base64URL 字符，防止拼进 URL 时注入额外参数 */
const KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/

export interface TiandituLayerOptions {
  /** 影像(img) / 矢量(vec) 等底图图层 */
  base: string
  /** 中文注记层（cva=影像注记 / cvw=矢量注记），不传则不添加 */
  annotation?: string
}

export function getTiandituKey(): string | undefined {
  const raw = import.meta.env.VITE_TIANDITU_KEY
  if (typeof raw !== 'string') return undefined
  const key = raw.trim()
  if (!key) return undefined
  if (!KEY_PATTERN.test(key)) {
    console.warn('天地图 Key 格式非法，已忽略。请检查 .env 中的 VITE_TIANDITU_KEY')
    return undefined
  }
  return key
}

/** 校验图层名，非法值直接拒绝，避免被拼进 URL 模板 */
function assertLayerName(name: string): string {
  if (!LAYER_NAME_PATTERN.test(name)) {
    throw new Error(`非法的天地图图层名: ${String(name)}`)
  }
  return name
}

function tileUrl(layer: string, key: string): string {
  return `https://t{subDomain}.tianditu.gov.cn/${layer}_w/wmts?tk=${encodeURIComponent(key)}&layer=${layer}&style=default&tilematrixset=w&service=wmts&request=GetTile&version=1.0.0&format=tiles&TileMatrix={level}&TileRow={row}&TileCol={col}`
}

/** 构建天地图图层（底图在前，注记在后），无 Key 时返回 null */
export function createTiandituLayers(options: TiandituLayerOptions): WebTileLayer[] {
  const key = getTiandituKey()
  if (!key) {
    console.warn('天地图 Key 未配置，使用 ArcGIS 默认底图。请在 .env 中设置 VITE_TIANDITU_KEY')
    return []
  }

  const layers: WebTileLayer[] = [
    new WebTileLayer({
      urlTemplate: tileUrl(assertLayerName(options.base), key),
      subDomains: SUBDOMAINS,
      title: '天地图底图',
    }),
  ]

  if (options.annotation) {
    layers.push(
      new WebTileLayer({
        urlTemplate: tileUrl(assertLayerName(options.annotation), key),
        subDomains: SUBDOMAINS,
        title: '天地图中文地名标注',
      }),
    )
  }

  return layers
}
