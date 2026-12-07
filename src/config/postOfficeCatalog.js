// 乐笺邮局的静态目录：信纸、邮票、邮戳与匿名笔名词表。
// 这些内容只描述“长什么样、按什么规则解锁”，不保存任何用户数据；
// 用户实际持有的邮票/信纸记录在数据库表里，避免把目录复制进每个用户的行。
const { randomInt } = require('node:crypto')

// 信纸主题：className 对应前端 CSS 变量主题，后端只保存 id。
const STATIONERY = Object.freeze([
  {
    id: 'plain',
    name: '素笺',
    english: 'PLAIN PAPER',
    className: 'stationery-plain',
    rule: { type: 'always' },
  },
  {
    id: 'dusk',
    name: '暮色',
    english: 'DUSK',
    className: 'stationery-dusk',
    rule: { type: 'receive_count', n: 1 },
  },
  {
    id: 'dawn',
    name: '晨光',
    english: 'DAWN',
    className: 'stationery-dawn',
    rule: { type: 'send_count', n: 3 },
  },
  {
    id: 'rain',
    name: '雨信',
    english: 'RAIN LETTER',
    className: 'stationery-rain',
    rule: { type: 'night_delivery' },
  },
  {
    id: 'archive',
    name: '档案纸',
    english: 'ARCHIVE',
    className: 'stationery-archive',
    rule: { type: 'thread_length', n: 3 },
  },
  {
    id: 'starlight',
    name: '星夜',
    english: 'STARLIGHT',
    className: 'stationery-starlight',
    rule: { type: 'send_count', n: 10 },
  },
])

// 邮票：贴用不消耗，只校验“已持有”。rule 是声明式解锁条件。
const STAMPS = Object.freeze([
  {
    id: 'first_post',
    name: '初次投递',
    english: 'FIRST POST',
    glyph: '✦',
    rule: { type: 'send_count', n: 1 },
  },
  {
    id: 'ten_posts',
    name: '十封邮袋',
    english: 'TEN LETTERS',
    glyph: '✉',
    rule: { type: 'send_count', n: 10 },
  },
  {
    id: 'night_postman',
    name: '深夜邮差',
    english: 'NIGHT POSTMAN',
    glyph: '☾',
    rule: { type: 'night_delivery' },
  },
  {
    id: 'month_breaker',
    name: '跨月首封',
    english: 'MONTH BREAKER',
    glyph: '▤',
    rule: { type: 'month_first' },
  },
  {
    id: 'time_capsule',
    name: '时光信使',
    english: 'TIME CAPSULE',
    glyph: '◷',
    rule: { type: 'self_letter' },
  },
  {
    id: 'pen_pal',
    name: '笔友',
    english: 'PEN PAL',
    glyph: '✧',
    rule: { type: 'distinct_pen_pals', n: 3 },
  },
  {
    id: 'long_scroll',
    name: '长卷缔结',
    english: 'LONG SCROLL',
    glyph: '▥',
    rule: { type: 'thread_length', n: 5 },
  },
  {
    id: 'reply_echo',
    name: '回音',
    english: 'ECHO',
    glyph: '↩',
    rule: { type: 'reply_count', n: 1 },
  },
])

// 邮戳完全派生、不建表：读取时按投递时间和信件关系即时计算。
const POSTMARKS = Object.freeze([
  {
    id: 'night',
    name: '深夜邮戳',
    english: 'MIDNIGHT',
    glyph: '☾',
    rule: { type: 'night_delivery' },
  },
  {
    id: 'first',
    name: '首日封',
    english: 'FIRST DAY',
    glyph: '①',
    rule: { type: 'first_delivery' },
  },
  {
    id: 'scroll',
    name: '长卷',
    english: 'LONG SCROLL',
    glyph: '▥',
    rule: { type: 'thread_length', n: 3 },
  },
  {
    id: 'capsule',
    name: '时光',
    english: 'TIME CAPSULE',
    glyph: '◷',
    rule: { type: 'self_letter' },
  },
])

// 匿名笔名：形容词 + 名词 + 两位序号，无需存储词表以外的状态。
const ANONYMOUS_ADJECTIVES = Object.freeze([
  '安静的',
  '迷路的',
  '午夜的',
  '褪色的',
  '潮湿的',
  '逆光的',
  '缓慢的',
  '生锈的',
  '透明的',
  '远航的',
])

const ANONYMOUS_NOUNS = Object.freeze([
  '留声机',
  '邮差',
  '磁带',
  '灯塔',
  '夜莺',
  '信封',
  '唱片',
  '旅人',
  '月亮',
  '收音机',
])

function pick(list) {
  return list[randomInt(0, list.length)]
}

function randomAnonymousName() {
  const serial = String(randomInt(1, 100)).padStart(2, '0')
  return `${pick(ANONYMOUS_ADJECTIVES)}${pick(ANONYMOUS_NOUNS)} · ${serial}`
}

function findStamp(id) {
  return STAMPS.find((stamp) => stamp.id === id) || null
}

function findStationery(id) {
  return STATIONERY.find((item) => item.id === id) || null
}

function findPostmark(id) {
  return POSTMARKS.find((item) => item.id === id) || null
}

module.exports = {
  ANONYMOUS_ADJECTIVES,
  ANONYMOUS_NOUNS,
  POSTMARKS,
  STAMPS,
  STATIONERY,
  findPostmark,
  findStamp,
  findStationery,
  randomAnonymousName,
}
