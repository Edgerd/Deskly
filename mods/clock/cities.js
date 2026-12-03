/**
 * cities.js — 内置城市表（名称 / IANA 时区 / 纬度 / 经度）
 *
 * 纯数据模块，零网络。经纬度用于 NOAA 日出日落计算与世界地图城市投影。
 * 经纬度取城市中心，东经为正、西经为负，北纬为正、南纬为负。
 */
export const CITY_LIST = [
    ["北京", "Asia/Shanghai", 39.9042, 116.4074],
    ["上海", "Asia/Shanghai", 31.2304, 121.4737],
    ["广州", "Asia/Shanghai", 23.1291, 113.2644],
    ["香港", "Asia/Hong_Kong", 22.3193, 114.1694],
    ["台北", "Asia/Taipei", 25.0330, 121.5654],
    ["东京", "Asia/Tokyo", 35.6762, 139.6503],
    ["首尔", "Asia/Seoul", 37.5665, 126.9780],
    ["新加坡", "Asia/Singapore", 1.3521, 103.8198],
    ["曼谷", "Asia/Bangkok", 13.7563, 100.5018],
    ["雅加达", "Asia/Jakarta", -6.2088, 106.8456],
    ["马尼拉", "Asia/Manila", 14.5995, 120.9842],
    ["胡志明市", "Asia/Ho_Chi_Minh", 10.8231, 106.6297],
    ["新德里", "Asia/Kolkata", 28.6139, 77.2090],
    ["迪拜", "Asia/Dubai", 25.2048, 55.2708],
    ["莫斯科", "Europe/Moscow", 55.7558, 37.6173],
    ["伊斯坦布尔", "Europe/Istanbul", 41.0082, 28.9784],
    ["雅典", "Europe/Athens", 37.9838, 23.7275],
    ["赫尔辛基", "Europe/Helsinki", 60.1699, 24.9384],
    ["柏林", "Europe/Berlin", 52.5200, 13.4050],
    ["巴黎", "Europe/Paris", 48.8566, 2.3522],
    ["马德里", "Europe/Madrid", 40.4168, -3.7038],
    ["罗马", "Europe/Rome", 41.9028, 12.4964],
    ["苏黎世", "Europe/Zurich", 47.3769, 8.5417],
    ["维也纳", "Europe/Vienna", 48.2082, 16.3738],
    ["阿姆斯特丹", "Europe/Amsterdam", 52.3676, 4.9041],
    ["哥本哈根", "Europe/Copenhagen", 55.6761, 12.5683],
    ["华沙", "Europe/Warsaw", 52.2297, 21.0122],
    ["伦敦", "Europe/London", 51.5074, -0.1278],
    ["都柏林", "Europe/Dublin", 53.3498, -6.2603],
    ["里斯本", "Europe/Lisbon", 38.7223, -9.1393],
    ["纽约", "America/New_York", 40.7128, -74.0060],
    ["多伦多", "America/Toronto", 43.6532, -79.3832],
    ["芝加哥", "America/Chicago", 41.8781, -87.6298],
    ["丹佛", "America/Denver", 39.7392, -104.9903],
    ["洛杉矶", "America/Los_Angeles", 34.0522, -118.2437],
    ["温哥华", "America/Vancouver", 49.2827, -123.1207],
    ["墨西哥城", "America/Mexico_City", 19.4326, -99.1332],
    ["圣保罗", "America/Sao_Paulo", -23.5505, -46.6333],
    ["布宜诺斯艾利斯", "America/Argentina/Buenos_Aires", -34.6037, -58.3816],
    ["开普敦", "Africa/Johannesburg", -33.9249, 18.4241],
    ["开罗", "Africa/Cairo", 30.0444, 31.2357],
    ["内罗毕", "Africa/Nairobi", -1.2921, 36.8219],
    ["拉各斯", "Africa/Lagos", 6.5244, 3.3792],
    ["悉尼", "Australia/Sydney", -33.8688, 151.2093],
    ["墨尔本", "Australia/Melbourne", -37.8136, 144.9631],
    ["布里斯班", "Australia/Brisbane", -27.4698, 153.0251],
    ["珀斯", "Australia/Perth", -31.9505, 115.8605],
    ["奥克兰", "Pacific/Auckland", -36.8485, 174.7633],
];

/** 按时区名查城市坐标（取该时区第一个城市）。 */
export function coordsForZone(zone) {
    const found = CITY_LIST.find((c) => c[1] === zone);
    return found ? { lat: found[2], lon: found[3] } : null;
}

/** 按城市名或时区名查坐标。 */
export function coordsForCity(city) {
    if (!city) return null;
    if (typeof city.lat === "number" && typeof city.lon === "number") {
        return { lat: city.lat, lon: city.lon };
    }
    const byName = CITY_LIST.find((c) => c[0] === city.name || c[1] === city.zone);
    if (byName) return { lat: byName[2], lon: byName[3] };
    return city.zone ? coordsForZone(city.zone) : null;
}
