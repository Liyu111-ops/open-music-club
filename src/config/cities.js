// 乐笺邮局的城市目录：成员在设置里选一个城市，用来计算两人之间的“航线里程”。
// 只保留经纬度与展示名，不涉及任何定位或追踪；城市列表是静态配置，不建表。
const CITIES = Object.freeze([
  // 中国大陆主要城市
  { id: 'beijing', name: '北京', country: '中国', lat: 39.90, lon: 116.40 },
  { id: 'shanghai', name: '上海', country: '中国', lat: 31.23, lon: 121.47 },
  { id: 'guangzhou', name: '广州', country: '中国', lat: 23.13, lon: 113.26 },
  { id: 'shenzhen', name: '深圳', country: '中国', lat: 22.54, lon: 114.06 },
  { id: 'chengdu', name: '成都', country: '中国', lat: 30.57, lon: 104.07 },
  { id: 'hangzhou', name: '杭州', country: '中国', lat: 30.27, lon: 120.16 },
  { id: 'wuhan', name: '武汉', country: '中国', lat: 30.59, lon: 114.30 },
  { id: 'xian', name: '西安', country: '中国', lat: 34.34, lon: 108.94 },
  { id: 'nanjing', name: '南京', country: '中国', lat: 32.06, lon: 118.80 },
  { id: 'chongqing', name: '重庆', country: '中国', lat: 29.56, lon: 106.55 },
  { id: 'tianjin', name: '天津', country: '中国', lat: 39.08, lon: 117.20 },
  { id: 'suzhou', name: '苏州', country: '中国', lat: 31.30, lon: 120.58 },
  { id: 'changsha', name: '长沙', country: '中国', lat: 28.23, lon: 112.94 },
  { id: 'zhengzhou', name: '郑州', country: '中国', lat: 34.75, lon: 113.63 },
  { id: 'qingdao', name: '青岛', country: '中国', lat: 36.07, lon: 120.38 },
  { id: 'shenyang', name: '沈阳', country: '中国', lat: 41.80, lon: 123.43 },
  { id: 'dalian', name: '大连', country: '中国', lat: 38.91, lon: 121.61 },
  { id: 'xiamen', name: '厦门', country: '中国', lat: 24.48, lon: 118.09 },
  { id: 'fuzhou', name: '福州', country: '中国', lat: 26.07, lon: 119.30 },
  { id: 'kunming', name: '昆明', country: '中国', lat: 25.04, lon: 102.72 },
  { id: 'guiyang', name: '贵阳', country: '中国', lat: 26.65, lon: 106.63 },
  { id: 'nanning', name: '南宁', country: '中国', lat: 22.82, lon: 108.32 },
  { id: 'haikou', name: '海口', country: '中国', lat: 20.04, lon: 110.20 },
  { id: 'harbin', name: '哈尔滨', country: '中国', lat: 45.80, lon: 126.53 },
  { id: 'changchun', name: '长春', country: '中国', lat: 43.82, lon: 125.32 },
  { id: 'jinan', name: '济南', country: '中国', lat: 36.65, lon: 117.12 },
  { id: 'shijiazhuang', name: '石家庄', country: '中国', lat: 38.04, lon: 114.51 },
  { id: 'taiyuan', name: '太原', country: '中国', lat: 37.87, lon: 112.55 },
  { id: 'hefei', name: '合肥', country: '中国', lat: 31.82, lon: 117.23 },
  { id: 'nanchang', name: '南昌', country: '中国', lat: 28.68, lon: 115.86 },
  { id: 'lanzhou', name: '兰州', country: '中国', lat: 36.06, lon: 103.83 },
  { id: 'xining', name: '西宁', country: '中国', lat: 36.62, lon: 101.78 },
  { id: 'yinchuan', name: '银川', country: '中国', lat: 38.49, lon: 106.23 },
  { id: 'urumqi', name: '乌鲁木齐', country: '中国', lat: 43.83, lon: 87.62 },
  { id: 'lhasa', name: '拉萨', country: '中国', lat: 29.65, lon: 91.14 },
  { id: 'hohhot', name: '呼和浩特', country: '中国', lat: 40.84, lon: 111.75 },
  { id: 'ningbo', name: '宁波', country: '中国', lat: 29.87, lon: 121.55 },
  { id: 'wuxi', name: '无锡', country: '中国', lat: 31.49, lon: 120.31 },
  { id: 'wenzhou', name: '温州', country: '中国', lat: 27.99, lon: 120.70 },
  { id: 'dongguan', name: '东莞', country: '中国', lat: 23.02, lon: 113.75 },
  { id: 'foshan', name: '佛山', country: '中国', lat: 23.02, lon: 113.12 },
  { id: 'zhuhai', name: '珠海', country: '中国', lat: 22.27, lon: 113.58 },
  { id: 'sanya', name: '三亚', country: '中国', lat: 18.25, lon: 109.51 },
  { id: 'guilin', name: '桂林', country: '中国', lat: 25.27, lon: 110.29 },
  { id: 'luoyang', name: '洛阳', country: '中国', lat: 34.62, lon: 112.45 },
  { id: 'yantai', name: '烟台', country: '中国', lat: 37.46, lon: 121.45 },
  { id: 'xuzhou', name: '徐州', country: '中国', lat: 34.26, lon: 117.18 },
  { id: 'changzhou', name: '常州', country: '中国', lat: 31.81, lon: 119.97 },
  { id: 'nantong', name: '南通', country: '中国', lat: 31.98, lon: 120.89 },
  { id: 'shaoxing', name: '绍兴', country: '中国', lat: 30.00, lon: 120.58 },
  { id: 'jinhua', name: '金华', country: '中国', lat: 29.08, lon: 119.65 },
  { id: 'quanzhou', name: '泉州', country: '中国', lat: 24.87, lon: 118.68 },
  { id: 'ganzhou', name: '赣州', country: '中国', lat: 25.83, lon: 114.93 },
  { id: 'xiangyang', name: '襄阳', country: '中国', lat: 32.01, lon: 112.12 },
  { id: 'yichang', name: '宜昌', country: '中国', lat: 30.69, lon: 111.29 },
  { id: 'mianyang', name: '绵阳', country: '中国', lat: 31.47, lon: 104.68 },
  { id: 'dali', name: '大理', country: '中国', lat: 25.61, lon: 100.27 },
  { id: 'yangzhou', name: '扬州', country: '中国', lat: 32.39, lon: 119.41 },
  { id: 'huzhou', name: '湖州', country: '中国', lat: 30.89, lon: 120.09 },
  // 港澳台
  { id: 'hongkong', name: '香港', country: '中国', lat: 22.32, lon: 114.17 },
  { id: 'macau', name: '澳门', country: '中国', lat: 22.20, lon: 113.54 },
  { id: 'taipei', name: '台北', country: '中国', lat: 25.03, lon: 121.57 },
  // 海外
  { id: 'tokyo', name: '东京', country: '日本', lat: 35.68, lon: 139.69 },
  { id: 'osaka', name: '大阪', country: '日本', lat: 34.69, lon: 135.50 },
  { id: 'seoul', name: '首尔', country: '韩国', lat: 37.57, lon: 126.98 },
  { id: 'singapore', name: '新加坡', country: '新加坡', lat: 1.35, lon: 103.82 },
  { id: 'bangkok', name: '曼谷', country: '泰国', lat: 13.76, lon: 100.50 },
  { id: 'kualalumpur', name: '吉隆坡', country: '马来西亚', lat: 3.14, lon: 101.69 },
  { id: 'sydney', name: '悉尼', country: '澳大利亚', lat: -33.87, lon: 151.21 },
  { id: 'melbourne', name: '墨尔本', country: '澳大利亚', lat: -37.81, lon: 144.96 },
  { id: 'auckland', name: '奥克兰', country: '新西兰', lat: -36.85, lon: 174.76 },
  { id: 'london', name: '伦敦', country: '英国', lat: 51.51, lon: -0.13 },
  { id: 'paris', name: '巴黎', country: '法国', lat: 48.86, lon: 2.35 },
  { id: 'berlin', name: '柏林', country: '德国', lat: 52.52, lon: 13.40 },
  { id: 'moscow', name: '莫斯科', country: '俄罗斯', lat: 55.76, lon: 37.62 },
  { id: 'newyork', name: '纽约', country: '美国', lat: 40.71, lon: -74.01 },
  { id: 'losangeles', name: '洛杉矶', country: '美国', lat: 34.05, lon: -118.24 },
  { id: 'sanfrancisco', name: '旧金山', country: '美国', lat: 37.77, lon: -122.42 },
  { id: 'toronto', name: '多伦多', country: '加拿大', lat: 43.65, lon: -79.38 },
  { id: 'vancouver', name: '温哥华', country: '加拿大', lat: 49.28, lon: -123.12 },
  { id: 'dubai', name: '迪拜', country: '阿联酋', lat: 25.20, lon: 55.27 },
])

const CITY_INDEX = new Map(CITIES.map((city) => [city.id, city]))

function findCity(id) {
  if (typeof id !== 'string') return null
  return CITY_INDEX.get(id) || null
}

// 两座城市之间的球面距离（公里）。用于把每一封信换算成“航段里程”。
const EARTH_RADIUS_KM = 6371

function haversineKm(from, to) {
  if (!from || !to) return 0
  const toRad = (value) => (value * Math.PI) / 180
  const dLat = toRad(to.lat - from.lat)
  const dLon = toRad(to.lon - from.lon)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(from.lat)) * Math.cos(toRad(to.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)))
}

module.exports = {
  CITIES,
  EARTH_RADIUS_KM,
  findCity,
  haversineKm,
}
