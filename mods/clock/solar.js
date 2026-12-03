/**
 * solar.js — 日出/日落与太阳高度角（NOAA 算法，纯本地零网络）
 *
 * 用美国海洋大气管理局（NOAA）太阳位置公式，按观测点的经纬度与时刻算：
 *  - 当天日出/日落的 UTC 分钟数
 *  - 指定时刻的太阳高度角（用来判断白天/黑夜、给世界地图晨昏线定位）
 *
 * 算法只需经纬度 + Date，不请求任何服务，符合「纯本地」要求。
 * 参考：NOAA Solar Calculator / Solar Position Algorithm (esp. "Approximate Solar Coordinates")。
 */

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

/** 儒略日（含小数）。 */
function julianDay(date) {
    return date.getTime() / 86400000 + 2440587.5;
}

/**
 * 某时刻的太阳几何量。
 * @returns {{declination:number, eqTime:number}} declination=赤纬(弧度)，eqTime=时差(分钟)
 */
function solarGeometry(date) {
    const jd = julianDay(date);
    const T = (jd - 2451545.0) / 36525; // 儒略世纪

    const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360; // 几何平均黄经
    const M = (357.52911 + T * (35999.05029 - 0.0001537 * T)) * RAD;   // 几何平近点角
    const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);      // 轨道偏心率

    const C = Math.sin(M) * (1.914602 - T * (0.004817 + 0.000014 * T))
        + Math.sin(2 * M) * (0.019993 - 0.000101 * T)
        + Math.sin(3 * M) * 0.000289;                                   // 太阳中心差
    const trueLong = L0 + C;
    const omega = (125.04 - 1934.136 * T) * RAD;
    const lambda = (trueLong - 0.00569 - 0.00478 * Math.sin(omega)) * RAD; // 视黄经

    const seconds = 21.448 - T * (46.8150 + T * (0.00059 - T * 0.001813));
    const eps0 = (23 + (26 + seconds / 60) / 60) * RAD;                 // 平均黄赤交角
    const epsilon = eps0 + 0.00256 * Math.cos(omega);                    // 修正黄赤交角

    const declination = Math.asin(Math.sin(epsilon) * Math.sin(lambda));

    // NOAA 时差（equation of time，单位：分钟）。L0/M 用弧度，括号结果乘 4·DEG 换成分钟。
    const y = Math.tan(epsilon / 2) ** 2;
    const L0r = L0 * RAD;
    const eqTime = 4 * DEG * (
        y * Math.sin(2 * L0r)
        - 2 * e * Math.sin(M)
        + 4 * e * y * Math.sin(M) * Math.cos(2 * L0r)
        - 0.5 * y * y * Math.sin(4 * L0r)
        - 1.25 * e * e * Math.sin(2 * M)
    );

    return { declination, eqTime };
}

/**
 * 计算某地的日出/日落（UTC 分钟，从 00:00 UTC 起算）。
 * @param {Date} date 目标日期（本地任意时刻，取其中的年月日）
 * @param {number} lat 纬度（度，北正南负）
 * @param {number} lon 经度（度，东正西负）
 * @returns {{sunrise:number|null, sunset:number|null, noon:number, declination:number}}
 *          极昼/极夜时 sunrise/sunset 为 null
 */
export function sunTimes(date, lat, lon) {
    const geometry = solarGeometry(date);
    const { declination, eqTime } = geometry;

    // 以当天 12:00 UTC 计算时差/赤纬，误差在秒级，足够日历展示。
    const solarNoon = 720 - 4 * lon - eqTime; // UTC 分钟

    // 日出/日落的太阳天顶角取 90.833°（含 0.833° 大气折射 + 太阳半径）
    const cosHa = Math.cos(90.833 * RAD) / (Math.cos(lat * RAD) * Math.cos(declination))
        - Math.tan(lat * RAD) * Math.tan(declination);
    let sunrise = null, sunset = null;
    if (cosHa > -1 && cosHa < 1) {
        const ha = Math.acos(cosHa) * DEG; // 度
        const day = 4 * ha;                // 分钟（4 分钟/度）
        sunrise = solarNoon - day;
        sunset = solarNoon + day;
    }
    return { sunrise, sunset, noon: solarNoon, declination };
}

/**
 * 指定时刻、指定地点的太阳高度角（度）。>0 为白天，<0 为夜晚。
 * @param {Date} date 时刻
 * @param {number} lat 纬度
 * @param {number} lon 经度
 * @returns {number} 高度角（度）
 */
export function solarAltitude(date, lat, lon) {
    const { declination, eqTime } = solarGeometry(date);
    const minutesUTC = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
    const trueSolarTime = (minutesUTC + 4 * lon + eqTime) % 1440; // 真太阳时（分钟）
    const ha = ((trueSolarTime / 4) - 180) * RAD;                 // 时角（弧度）
    const latR = lat * RAD;
    const cosZenith = Math.sin(latR) * Math.sin(declination)
        + Math.cos(latR) * Math.cos(declination) * Math.cos(ha);
    const zenith = Math.acos(Math.max(-1, Math.min(1, cosZenith)));
    return 90 - zenith * DEG;
}

/**
 * 把 UTC 分钟数格式化成「本地时区」的 HH:mm（按时区字符串）。
 * @param {number|null} minutesUTC UTC 分钟
 * @param {Date} date 用于确定日期
 * @param {string} timeZone IANA 时区
 * @returns {string} HH:mm 或 "--:--"
 */
export function formatUtcMinutesInZone(minutesUTC, date, timeZone) {
    if (minutesUTC == null || !Number.isFinite(minutesUTC)) return "--:--";
    const base = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    const utc = new Date(base + minutesUTC * 60000);
    try {
        return new Intl.DateTimeFormat("zh-CN", {
            timeZone, hour: "2-digit", minute: "2-digit", hour12: false,
        }).format(utc);
    } catch {
        return utc.toISOString().slice(11, 16);
    }
}

/**
 * 太阳直射点的经纬度（用于世界地图晨昏线方位）。
 * 直射纬度 = 太阳赤纬；直射经度 = 12:00 UTC 减去时差后对应的经度。
 * @param {Date} date
 * @returns {{lat:number, lon:number, declination:number}}
 */
export function subsolarPoint(date) {
    const { declination, eqTime } = solarGeometry(date);
    // 真太阳时 12:00 处的经度：lon = (720 - minutesUTC - eqTime)/4
    const minutesUTC = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
    const lon = (720 - minutesUTC - eqTime) / 4;
    return { lat: declination * DEG, lon, declination };
}
