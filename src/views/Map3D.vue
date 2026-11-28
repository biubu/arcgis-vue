<template>
  <div class="map-container">
    <div ref="mapdiv" class="mapdiv"></div>
    <div class="controls">
      <button class="btn-flight" :disabled="isFlying" @click="flyToShanghai">
        {{ isFlying ? '飞行中...' : '北京 → 上海 飞行动画' }}
      </button>
      <button class="btn-reset" :disabled="isFlying" @click="flyToBeijing">返回北京</button>
    </div>
    <div class="controls controls-bottom">
      <button class="btn-highlight" :disabled="isHighlighting" @click="highlightBeijing">
        {{ isHighlighting ? '加载中...' : '🔦 高亮北京' }}
      </button>
      <button v-if="isHighlighted" class="btn-reset" @click="clearHighlight">清除高亮</button>
    </div>
  </div>
</template>

<script lang="ts" setup>
import SceneView from '@arcgis/core/views/SceneView'
import GraphicsLayer from '@arcgis/core/layers/GraphicsLayer'
import Graphic from '@arcgis/core/Graphic'
import Polygon from '@arcgis/core/geometry/Polygon'
import SimpleFillSymbol from '@arcgis/core/symbols/SimpleFillSymbol'
import SimpleLineSymbol from '@arcgis/core/symbols/SimpleLineSymbol'
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useSceneView } from '@/composables/useEsriView'
import { createTiandituLayers, type TiandituLayerOptions } from '@/map/tianditu'
import {
  flattenPolygonRings,
  parseFeatureCollection,
  GEOJSON_LIMITS,
  type GeoJSONFeatureCollection,
} from '@/map/geojson'

const mapdiv = ref<HTMLDivElement | null>(null)
const isFlying = ref(false)
const isHighlighting = ref(false)
const isHighlighted = ref(false)

const HIGHLIGHT_LAYER_ID = 'region-highlight'
/** 行政区划代码只允许 6 位数字，避免任意字符串被拼进外部请求 URL */
const ADCODE_PATTERN = /^\d{6}$/
const FETCH_TIMEOUT_MS = 10_000

let pulseHandle: number | null = null
let highlightGraphic: Graphic | null = null
/** 高亮请求序号：用于丢弃过期响应（快速连点 / 组件卸载后到达的数据） */
let highlightRequestId = 0
let highlightAbort: AbortController | null = null

// 北京 / 上海 坐标
const BEIJING: [number, number] = [116.4, 39.9]
const SHANGHAI: [number, number] = [121.5, 31.2]

// 天地图图层（无 Key 时为空数组，回退到 ArcGIS 卫星底图）
const TIANDITU_OPTIONS: TiandituLayerOptions = { base: 'img', annotation: 'cva' }
const tiandituLayers = createTiandituLayers(TIANDITU_OPTIONS)

const { getView, getMap } = useSceneView(mapdiv, {
  basemap: tiandituLayers.length ? null : 'satellite',
  camera: {
    position: {
      longitude: BEIJING[0],
      latitude: BEIJING[1],
      z: 80000, // 海拔 80 公里
    },
    heading: 0,
    tilt: 30,
  } as SceneView['camera'],
  environment: {
    atmosphereEnabled: true,
    starsEnabled: true,
  } as SceneView['environment'],
})

onMounted(() => {
  const map = getMap()
  if (!map || !tiandituLayers.length) return
  // 影像底图在底层，中文地名注记在后（上层）
  tiandituLayers.forEach((layer) => map.add(layer))
})

/**
 * 平滑飞行到目标坐标
 */
async function flyTo(target: [number, number], label: string) {
  const view = getView()
  if (!view) return
  isFlying.value = true
  try {
    await view.goTo(
      {
        target,
        zoom: 8,
        tilt: 45,
        heading: 0,
      },
      {
        duration: 4000,
        easing: 'ease-in-out',
      },
    )
  } catch (error) {
    console.error(`Fly to ${label} failed:`, error)
  } finally {
    isFlying.value = false
  }
}

function flyToShanghai() {
  flyTo(SHANGHAI, '上海')
}

function flyToBeijing() {
  flyTo(BEIJING, '北京')
}

// ── 区域高亮 ────────────────────────────────────────────────

/** 创建区域高亮 symbol（每帧重新创建，确保图层重绘） */
function createHighlightSymbol(outlineOpacity: number): SimpleFillSymbol {
  return new SimpleFillSymbol({
    color: [255, 80, 80, 0.08],
    outline: new SimpleLineSymbol({
      color: [255, 60, 60, outlineOpacity],
      width: 3,
      style: 'solid',
    }),
  })
}

/**
 * 读取响应体并强制大小上限。
 * 直接用 res.json() 无法防御超大响应，第三方接口异常时可能耗尽内存 / 卡死主线程。
 */
async function readTextWithLimit(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const text = await res.text()
    if (text.length > maxBytes) throw new Error('响应体超过大小限制')
    return text
  }

  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new Error('响应体超过大小限制')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(merged)
}

/** 拉取并校验行政区划 GeoJSON（超时、大小上限、结构校验） */
async function fetchRegionGeoJSON(
  adcode: string,
  signal: AbortSignal,
): Promise<GeoJSONFeatureCollection> {
  const res = await fetch(`https://geo.datav.aliyun.com/areas_v3/bound/${adcode}_full.json`, {
    signal,
    // 不携带任何凭据，也不把当前页面地址泄露给第三方
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'force-cache',
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)

  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.includes('json')) {
    throw new Error(`意外的响应类型: ${contentType || '未知'}`)
  }

  const declared = Number(res.headers.get('content-length') ?? 0)
  if (Number.isFinite(declared) && declared > GEOJSON_LIMITS.maxBytes) {
    throw new Error('响应体超过大小限制')
  }

  const text = await readTextWithLimit(res, GEOJSON_LIMITS.maxBytes)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('响应不是合法 JSON')
  }

  const collection = parseFeatureCollection(parsed)
  if (!collection) throw new Error('GeoJSON 数据结构非法')
  return collection
}

/**
 * 从 DataV API 获取行政区划边界 GeoJSON，高亮并飞入
 */
async function highlightRegion(adcode: string, name: string) {
  const view = getView()
  const map = getMap()
  if (!view || !map) return

  if (!ADCODE_PATTERN.test(adcode)) {
    console.error(`高亮 ${name} 失败: adcode 非法`)
    return
  }

  // clearHighlight 会递增请求序号并中止上一次请求，因此旧响应不会覆盖新状态
  clearHighlight()
  const requestId = highlightRequestId

  const controller = new AbortController()
  highlightAbort = controller
  isHighlighting.value = true

  try {
    const data = await fetchRegionGeoJSON(
      adcode,
      AbortSignal.any([controller.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
    )
    if (requestId !== highlightRequestId) return

    const geometry = data.features[0]?.geometry
    if (!geometry) throw new Error('GeoJSON 中没有可用的多边形')

    const polygon = new Polygon({
      rings: flattenPolygonRings(geometry),
      spatialReference: { wkid: 4326 },
    })

    // 高亮图层：淡红色填充 + 红色脉冲边框
    const layer = new GraphicsLayer({ id: HIGHLIGHT_LAYER_ID })
    highlightGraphic = new Graphic({
      geometry: polygon,
      symbol: createHighlightSymbol(0.5),
    })
    layer.add(highlightGraphic)
    map.add(layer)
    isHighlighted.value = true

    // 飞到区域
    await view.goTo(
      { target: polygon, zoom: 9, tilt: 45, heading: 0 },
      { duration: 2000, easing: 'ease-in-out' },
    )

    // 边界脉冲动画（呼吸灯效果）
    if (requestId === highlightRequestId) startPulse()
  } catch (error) {
    // 被新请求或卸载中止时静默退出，不误报错误
    if (requestId !== highlightRequestId) return
    console.error(`高亮 ${name} 失败:`, error)
  } finally {
    if (requestId === highlightRequestId) {
      isHighlighting.value = false
      if (highlightAbort === controller) highlightAbort = null
    }
  }
}

/** 边界轮廓呼吸灯动画（每帧重新赋值 symbol 以触发重绘） */
function startPulse() {
  if (pulseHandle !== null) return

  let opacity = 0.5
  let direction = 1

  const tick = () => {
    // 图层已清除 / 组件已卸载时停止动画，避免 rAF 空转
    if (!highlightGraphic) {
      pulseHandle = null
      return
    }

    opacity += direction * 0.02
    if (opacity >= 1) {
      opacity = 1
      direction = -1
    }
    if (opacity <= 0.25) {
      opacity = 0.25
      direction = 1
    }

    highlightGraphic.symbol = createHighlightSymbol(opacity)
    pulseHandle = requestAnimationFrame(tick)
  }

  pulseHandle = requestAnimationFrame(tick)
}

/** 清除高亮（同时作废进行中的请求） */
function clearHighlight() {
  highlightRequestId += 1
  highlightAbort?.abort()
  highlightAbort = null

  if (pulseHandle !== null) {
    cancelAnimationFrame(pulseHandle)
    pulseHandle = null
  }
  highlightGraphic = null
  const map = getMap()
  if (map) {
    const layer = map.findLayerById(HIGHLIGHT_LAYER_ID)
    if (layer) map.remove(layer)
  }
  isHighlighted.value = false
}

function highlightBeijing() {
  highlightRegion('110000', '北京')
}

// onBeforeUnmount 早于 useSceneView 内部的 onUnmounted，
// 确保先停止动画 / 中止请求，再销毁视图
onBeforeUnmount(clearHighlight)
</script>

<style scoped>
.map-container {
  position: relative;
  width: 100%;
  height: 100vh;
  padding-top: var(--nav-height, 48px);
  box-sizing: border-box;
}

.mapdiv {
  padding: 0;
  margin: 0;
  height: 100%;
  width: 100%;
}

.controls {
  position: absolute;
  top: calc(var(--nav-height, 48px) + 16px);
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  gap: 12px;
  z-index: 10;
}

.controls-bottom {
  top: calc(var(--nav-height, 48px) + 72px);
}

.btn-flight,
.btn-reset {
  padding: 12px 24px;
  border: none;
  border-radius: 8px;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s ease;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
}

.btn-flight {
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  color: white;
}

.btn-flight:hover:not(:disabled) {
  transform: translateY(-2px);
  box-shadow: 0 4px 16px rgba(102, 126, 234, 0.5);
}

.btn-reset {
  background: rgba(255, 255, 255, 0.9);
  color: #333;
}

.btn-reset:hover:not(:disabled) {
  background: white;
  transform: translateY(-2px);
}

.btn-highlight {
  padding: 12px 24px;
  border: 2px solid rgba(255, 80, 80, 0.6);
  border-radius: 8px;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s ease;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
  background: rgba(255, 80, 80, 0.15);
  color: #ff6b6b;
}

.btn-highlight:hover:not(:disabled) {
  background: rgba(255, 80, 80, 0.3);
  transform: translateY(-2px);
  box-shadow: 0 4px 16px rgba(255, 80, 80, 0.4);
}

.btn-flight:disabled,
.btn-reset:disabled,
.btn-highlight:disabled {
  opacity: 0.6;
  cursor: not-allowed;
  transform: none;
}
</style>
