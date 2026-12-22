// 日本時間(JST, UTC+9, 夏時間なし)の日付・時刻ユーティリティ
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];

export function nowJst(nowMs = Date.now()) {
  const d = new Date(nowMs + JST_OFFSET_MS);
  return {
    date: ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()),
    min: d.getUTCHours() * 60 + d.getUTCMinutes(),
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
  };
}

export function ymd(y, m, d) {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function diffDays(a, b) {
  // b - a（日数）
  const pa = a.split("-").map(Number);
  const pb = b.split("-").map(Number);
  return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
}

export function isValidDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

export function weekday(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return WEEK[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

export function fmtDate(dateStr) {
  const [, m, d] = dateStr.split("-").map(Number);
  return `${m}/${d}(${weekday(dateStr)})`;
}

export function fmtMin(min) {
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")}`;
}

export function fmtDuration(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m}分`;
  return m === 0 ? `${h}時間` : `${h}時間${m}分`;
}

// 全角→半角
function toHalf(s) {
  return String(s)
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[：]/g, ":")
    .replace(/[／]/g, "/")
    .replace(/[－ー−]/g, "-")
    .replace(/\s+/g, "");
}

// "今日" "明日" "あさって" "12/20" "2026/12/20" "2026-12-20" "20"(今月/来月の20日) "1220" → YYYY-MM-DD / null
export function parseDate(input, today) {
  const s = toHalf(input).replace(/\(.\)$/, "").replace(/（.）$/, "");
  if (s === "" ) return null;
  if (/^(今日|きょう|today)$/i.test(s)) return today;
  if (/^(明日|あした|あす|tomorrow)$/i.test(s)) return addDays(today, 1);
  if (/^(明後日|あさって)$/.test(s)) return addDays(today, 2);
  const [ty, tm] = today.split("-").map(Number);
  let m;
  if ((m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/))) {
    const r = ymd(+m[1], +m[2], +m[3]);
    return isValidDate(r) ? r : null;
  }
  let mo, da;
  if ((m = s.match(/^(\d{1,2})[/.月-](\d{1,2})日?$/))) {
    mo = +m[1];
    da = +m[2];
  } else if ((m = s.match(/^(\d{2})(\d{2})$/))) {
    mo = +m[1];
    da = +m[2];
  } else if ((m = s.match(/^(\d{1,2})日?$/))) {
    da = +m[1];
    mo = tm;
    let r = ymd(ty, mo, da);
    if (isValidDate(r) && r < today) {
      // 過去なら来月とみなす
      const nm = tm === 12 ? 1 : tm + 1;
      const ny = tm === 12 ? ty + 1 : ty;
      r = ymd(ny, nm, da);
    }
    return isValidDate(r) ? r : null;
  } else {
    return null;
  }
  // 年をまたぐ場合（12月に1/5と入力など）は来年とみなす
  let r = ymd(ty, mo, da);
  if (isValidDate(r) && diffDays(today, r) < -31) r = ymd(ty + 1, mo, da);
  return isValidDate(r) ? r : null;
}

// "18:00" "18" "1800" "830" "18時" "18時30分" "18時半" → 分 / null
export function parseTime(input) {
  const s = toHalf(input);
  let m;
  let h, mi;
  if ((m = s.match(/^(\d{1,2}):(\d{2})$/))) {
    h = +m[1]; mi = +m[2];
  } else if ((m = s.match(/^(\d{1,2})時(?:(\d{1,2})分?|半)?$/))) {
    h = +m[1]; mi = s.endsWith("半") ? 30 : m[2] ? +m[2] : 0;
  } else if ((m = s.match(/^(\d{1,2})$/))) {
    h = +m[1]; mi = 0;
  } else if ((m = s.match(/^(\d{1,2})(\d{2})$/))) {
    h = +m[1]; mi = +m[2];
  } else {
    return null;
  }
  if (h > 24 || mi > 59) return null;
  return h * 60 + mi;
}

// 年度の開始日（例: 4月始まり）
export function fiscalYearStart(today, startMonth) {
  const [y, m] = today.split("-").map(Number);
  const fy = m >= startMonth ? y : y - 1;
  return ymd(fy, startMonth, 1);
}
