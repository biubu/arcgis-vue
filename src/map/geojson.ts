/** 最小化的行政区划 GeoJSON 类型定义（DataV areas_v3 格式） */

export type GeoJSONPosition = [number, number] | [number, number, number]

export interface GeoJSONPolygon {
  type: 'Polygon'
  coordinates: GeoJSONPosition[][]
}

export interface GeoJSONMultiPolygon {
  type: 'MultiPolygon'
  coordinates: GeoJSONPosition[][][]
}

export type GeoJSONPolygonGeometry = GeoJSONPolygon | GeoJSONMultiPolygon

export interface GeoJSONFeature {
  type: 'Feature'
  geometry: GeoJSONPolygonGeometry
  properties: Record<string, unknown>
}

export interface GeoJSONFeatureCollection {
  type: 'FeatureCollection'
  features: GeoJSONFeature[]
}

/**
 * 第三方 GeoJSON 的解析上限。
 * 数据来自外部接口（geo.datav.aliyun.com），必须假设其可能被篡改或返回异常数据，
 * 否则超大 / 畸形数据会卡死主线程甚至让 ArcGIS 渲染器崩溃。
 */
export const GEOJSON_LIMITS = {
  /** 响应体最大字节数 */
  maxBytes: 8 * 1024 * 1024,
  /** 最多要素数 */
  maxFeatures: 200,
  /** 最多环数 */
  maxRings: 5000,
  /** 最多坐标点数 */
  maxPositions: 200_000,
} as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 坐标必须是有限数字且落在合法经纬度范围内 */
function isValidPosition(value: unknown): value is GeoJSONPosition {
  if (!Array.isArray(value) || value.length < 2) return false
  const [lng, lat] = value
  return (
    typeof lng === 'number' &&
    Number.isFinite(lng) &&
    lng >= -180 &&
    lng <= 180 &&
    typeof lat === 'number' &&
    Number.isFinite(lat) &&
    lat >= -90 &&
    lat <= 90
  )
}

interface ParseBudget {
  rings: number
  positions: number
}

/** 校验并规范化单个环：坐标非法则整环丢弃，未闭合则自动闭合 */
function normalizeRing(ring: unknown, budget: ParseBudget): GeoJSONPosition[] | null {
  if (!Array.isArray(ring) || ring.length < 3) return null
  if (budget.rings >= GEOJSON_LIMITS.maxRings) return null

  const positions: GeoJSONPosition[] = []
  for (const position of ring) {
    if (!isValidPosition(position)) return null
    if (budget.positions >= GEOJSON_LIMITS.maxPositions) return null
    budget.positions += 1
    positions.push(position)
  }

  if (positions.length < 3) return null
  const first = positions[0]
  const last = positions[positions.length - 1]
  if (first[0] !== last[0] || first[1] !== last[1]) {
    positions.push([first[0], first[1]])
    budget.positions += 1
  }

  budget.rings += 1
  return positions
}

function normalizeRings(rings: unknown, budget: ParseBudget): GeoJSONPosition[][] | null {
  if (!Array.isArray(rings)) return null
  const normalized: GeoJSONPosition[][] = []
  for (const ring of rings) {
    const result = normalizeRing(ring, budget)
    if (result) normalized.push(result)
  }
  return normalized.length ? normalized : null
}

/** 校验 Polygon / MultiPolygon，其他几何类型返回 null（不支持的类型直接忽略） */
export function normalizePolygonGeometry(
  geometry: unknown,
  budget: ParseBudget = { rings: 0, positions: 0 },
): GeoJSONPolygonGeometry | null {
  if (!isRecord(geometry)) return null

  if (geometry.type === 'Polygon') {
    const coordinates = normalizeRings(geometry.coordinates, budget)
    return coordinates ? { type: 'Polygon', coordinates } : null
  }

  if (geometry.type === 'MultiPolygon') {
    if (!Array.isArray(geometry.coordinates)) return null
    const polygons: GeoJSONPosition[][][] = []
    for (const polygon of geometry.coordinates) {
      const rings = normalizeRings(polygon, budget)
      if (rings) polygons.push(rings)
    }
    return polygons.length ? { type: 'MultiPolygon', coordinates: polygons } : null
  }

  return null
}

/**
 * 把外部接口返回的任意 JSON 校验成可信的 FeatureCollection。
 * 任何不符合预期（含超大、含 NaN、经纬度越界、非多边形）的数据都返回 null，绝不抛异常。
 */
export function parseFeatureCollection(input: unknown): GeoJSONFeatureCollection | null {
  if (!isRecord(input) || input.type !== 'FeatureCollection' || !Array.isArray(input.features)) {
    return null
  }
  if (input.features.length === 0 || input.features.length > GEOJSON_LIMITS.maxFeatures) {
    return null
  }

  const budget: ParseBudget = { rings: 0, positions: 0 }
  const features: GeoJSONFeature[] = []

  for (const feature of input.features) {
    if (!isRecord(feature) || feature.type !== 'Feature') continue
    const geometry = normalizePolygonGeometry(feature.geometry, budget)
    if (!geometry) continue
    const properties = isRecord(feature.properties) ? feature.properties : {}
    features.push({ type: 'Feature', geometry, properties })
  }

  return features.length ? { type: 'FeatureCollection', features } : null
}

/** 将 Polygon / MultiPolygon 的 rings 拉平为 ArcGIS 可用的二维 ring 数组 */
export function flattenPolygonRings(geometry: GeoJSONPolygonGeometry): GeoJSONPosition[][] {
  return geometry.type === 'MultiPolygon' ? geometry.coordinates.flat(1) : geometry.coordinates
}
