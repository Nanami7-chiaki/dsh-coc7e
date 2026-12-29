// attributes.js — CoC 7e 属性/幸运名称的共享别名与读取工具（供 chargen / chase / 核心检定复用）
// 不依赖其它模块，避免循环依赖。SAN 是衍生值，不属于 attributes，故意不在此映射。

/** 角色卡 attributes 对象的 8 项核心属性顺序。 */
export const ATTRIBUTE_ORDER = Object.freeze(['STR', 'CON', 'SIZ', 'DEX', 'APP', 'INT', 'POW', 'EDU'])

/** 可被检定的规范属性键（含角色卡 derived.luck 对应的 LUCK）。 */
export const ATTRIBUTE_KEYS = Object.freeze([...ATTRIBUTE_ORDER, 'LUCK'])

/** 规范键 → 中文名。 */
export const ATTRIBUTE_LABELS = Object.freeze({
  STR: '力量',
  CON: '体质',
  SIZ: '体型',
  DEX: '敏捷',
  APP: '外貌',
  INT: '智力',
  POW: '意志',
  EDU: '教育',
  LUCK: '幸运',
})

/** 中文名 → 规范键（ATTR_CN 为兼容 chase.js 的历史名字）。 */
export const ATTR_CN = Object.freeze({
  力量: 'STR',
  体质: 'CON',
  体型: 'SIZ',
  敏捷: 'DEX',
  外貌: 'APP',
  智力: 'INT',
  意志: 'POW',
  教育: 'EDU',
  幸运: 'LUCK',
})

/** 别名表的语义化名字；ATTR_ALIAS / ATTR_CN 是同一份只读表的别名。 */
export const ATTRIBUTE_ALIASES = ATTR_CN
export const ATTR_ALIAS = ATTR_CN

/**
 * 把用户输入（中文名、英文规范键，大小写不敏感）归一化为规范键。
 * 例如 '智力' / 'INT' / 'int' / ' int ' → 'INT'；'幸运' / 'luck' → 'LUCK'。
 * 未知名称（包括 SAN/理智 等项目，它们不是 attributes 键）返回 null。
 */
export function normalizeAttributeName(input) {
  if (typeof input !== 'string' && typeof input !== 'number') return null
  let key = String(input).normalize('NFKC').trim()
  if (!key) return null
  key = key.toUpperCase()
  if (ATTRIBUTE_KEYS.includes(key)) return key
  return ATTR_CN[key] ?? null
}

function numericValue(v) {
  if (v === undefined || v === null || v === '') return null
  if (typeof v === 'boolean') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * 从属性对象读取属性值，名称可为中文别名或英文键（大小写不敏感）。
 * 读取顺序：规范键 → 任意可归一化到该键的自有键 → LUCK 的 luck / derived.luck。
 * 返回有限数字；缺失或非数字返回 null（0 是有效值）。
 */
export function attributeValue(attrs, name) {
  if (!attrs || typeof attrs !== 'object') return null
  const key = normalizeAttributeName(name)
  if (!key) return null
  if (Object.prototype.hasOwnProperty.call(attrs, key)) {
    const v = numericValue(attrs[key])
    if (v !== null) return v
  }
  for (const [k, raw] of Object.entries(attrs)) {
    if (normalizeAttributeName(k) !== key) continue
    const v = numericValue(raw)
    if (v !== null) return v
  }
  if (key === 'LUCK') {
    const direct = numericValue(attrs.luck)
    if (direct !== null) return direct
    if (attrs.derived && typeof attrs.derived === 'object') {
      const derivedLuck = numericValue(attrs.derived.luck)
      if (derivedLuck !== null) return derivedLuck
    }
  }
  return null
}

/** 生成给 KP/错误信息使用的属性清单：力量(STR)、体质(CON)、…、教育(EDU)、幸运(LUCK)。 */
export function attributeLabelList() {
  return ATTRIBUTE_KEYS.map((k) => `${ATTRIBUTE_LABELS[k]}(${k})`).join('、')
}
