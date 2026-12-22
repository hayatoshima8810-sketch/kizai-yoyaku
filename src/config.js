// ===== 設定 =====
// チーム名・場所・利用時間などは wrangler.toml の [vars]（またはCloudflareの管理画面の「変数」）で変えられます。
// 機材はデータベースに保存され、Discordの /機材管理 で追加・名前変更・停止できます。

export const STEP_MIN = 15; // 予約の刻み（分）
export const FISCAL_YEAR_START_MONTH = 4; // 年度の開始月（練習時間集計用）

// "7:30" → 450（0時からの分）。読めなければ def を返す
function hm(s, def) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s ?? "").trim());
  if (!m) return def;
  const v = +m[1] * 60 + +m[2];
  return v >= 0 && v <= 24 * 60 && v % STEP_MIN === 0 ? v : def;
}

export function getConfig(env = {}) {
  const open = hm(env.OPEN_TIME, 7 * 60 + 30);
  let close = hm(env.CLOSE_TIME, 22 * 60 + 30);
  if (close <= open) close = Math.min(24 * 60, open + 60);
  const adv = parseInt(env.ADVANCE_DAYS, 10);
  return {
    team: String(env.TEAM_NAME ?? "").trim(), // 例: パイロット班
    place: String(env.PLACE ?? "").trim(), // 例: アネックス
    open,
    close,
    step: STEP_MIN,
    advanceDays: Number.isInteger(adv) && adv >= 0 && adv <= 60 ? adv : 14, // 何日先まで予約できるか（今日=0）
  };
}

export function appTitle(cfg) {
  return cfg.team ? `${cfg.team} 機材予約` : "機材予約";
}
