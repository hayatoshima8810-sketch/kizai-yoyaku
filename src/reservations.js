import { FISCAL_YEAR_START_MONTH } from "./config.js";
import { UserError } from "./errors.js";
import { nowJst, diffDays, isValidDate, fmtDate, fmtMin, ymd, fiscalYearStart } from "./time.js";

export { UserError };

// 予約に機材名を付けて返すための式
const EQ_NAME = "(SELECT name FROM equipment e WHERE e.id = reservations.equipment) AS equipment_name";
const OVERLAP = "equipment = ? AND date = ? AND status = 'active' AND start_min < ? AND end_min > ?";
const FUTURE = "(date > ? OR (date = ? AND end_min > ?))"; // まだ終わっていない
const PAST = "(date < ? OR (date = ? AND end_min <= ?))"; // 終わった

export function validateSlot({ equipment, date, start, end }, cfg, now = nowJst()) {
  if (!equipment) throw new UserError("機材を選んでください。");
  if (!isValidDate(date)) throw new UserError("日付が正しくありません。");
  if (!Number.isInteger(start) || !Number.isInteger(end)) throw new UserError("時刻が正しくありません。");
  if (start % cfg.step !== 0 || end % cfg.step !== 0)
    throw new UserError(`時刻は${cfg.step}分単位で指定してください（例: 18:00, 18:15）。`);
  if (start < cfg.open || end > cfg.close)
    throw new UserError(`利用できる時間は ${fmtMin(cfg.open)}〜${fmtMin(cfg.close)} です。`);
  if (end <= start) throw new UserError("終了時刻は開始時刻より後にしてください。");
  const dd = diffDays(now.date, date);
  if (dd < 0 || (dd === 0 && end <= now.min)) throw new UserError("過去の時間は予約できません。");
  if (dd > cfg.advanceDays) throw new UserError(`予約できるのは ${cfg.advanceDays} 日先までです。`);
}

const LIST_COLS = "id, equipment, date, start_min, end_min, user_id, user_name, is_pilot, source";

export function dayStmt(db, date) {
  return db.prepare(`SELECT ${LIST_COLS}, ${EQ_NAME} FROM reservations WHERE date = ? AND status = 'active' ORDER BY start_min`).bind(date);
}

export async function listDay(db, date) {
  return (await dayStmt(db, date).all()).results;
}

// 期間内の予約（Webは14日分をまとめて取得し、日付の切り替えは通信なしで表示する）
export function rangeStmt(db, from, to) {
  return db
    .prepare(`SELECT ${LIST_COLS} FROM reservations WHERE date BETWEEN ? AND ? AND status = 'active' ORDER BY date, start_min`)
    .bind(from, to);
}

function insertStmt(db, { equipment, date, start, end }, user, source) {
  // 「機材が使用中」「重なる予約がない」を確かめながら1文で登録する（二重予約防止）
  return db
    .prepare(
      `INSERT INTO reservations (equipment, date, start_min, end_min, user_id, user_name, is_pilot, source)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM equipment WHERE id = ? AND active = 1)
         AND NOT EXISTS (SELECT 1 FROM reservations WHERE ${OVERLAP})
       RETURNING id, equipment, date, start_min, end_min, user_id, user_name, is_pilot, ${EQ_NAME}`
    )
    .bind(equipment, date, start, end, user.id, user.name, user.pilot ? 1 : 0, source, equipment, equipment, date, end, start);
}

/**
 * 予約を作成する。通常は1回の問い合わせで完了し、失敗したときだけ理由を調べる。
 * user: { id, name, pilot }
 * override: パイロットがパイロット以外の予約を上書きする場合 true
 * 戻り値: { reservation, bumped: [上書きで外された予約] }
 */
export async function createReservation(db, slot, user, cfg, { override = false, source = "web", now = nowJst() } = {}) {
  validateSlot(slot, cfg, now);
  const first = await insertStmt(db, slot, user, source).all();
  if (first.results[0]) return { reservation: first.results[0], bumped: [] };

  // 登録できなかった理由を調べる
  const [eqRes, conRes] = await db.batch([
    db.prepare("SELECT id, name, active FROM equipment WHERE id = ?").bind(slot.equipment),
    db.prepare(`SELECT id, user_id, user_name, is_pilot, start_min, end_min FROM reservations WHERE ${OVERLAP}`).bind(slot.equipment, slot.date, slot.end, slot.start),
  ]);
  const eq = eqRes.results[0];
  if (!eq) throw new UserError("機材の指定が正しくありません。");
  if (!eq.active) throw new UserError(`「${eq.name}」は現在予約を受け付けていません。`);
  const conflicts = conRes.results;
  if (!conflicts.length) throw new UserError("同時に別の操作がありました。もう一度お試しください。");

  const desc = conflicts.map((c) => `${fmtMin(c.start_min)}〜${fmtMin(c.end_min)} ${c.user_name}${c.is_pilot ? "（パイロット）" : ""}`).join("、");
  const canOverride = user.pilot && conflicts.every((c) => !c.is_pilot && c.user_id !== user.id);
  if (!override || !canOverride) throw new UserError(`その時間は既に予約があります：${desc}`, { canOverride });

  // パイロットによる上書き：重なる予約を「bumped」にしてから登録（1トランザクション）
  const ids = conflicts.map((c) => c.id);
  const ph = ids.map(() => "?").join(",");
  const res = await db.batch([
    db
      .prepare(
        `UPDATE reservations SET status = 'bumped', bumped_by = ?, updated_at = datetime('now') WHERE id IN (${ph}) AND status = 'active' AND is_pilot = 0 RETURNING id, equipment, date, start_min, end_min, user_id, user_name`
      )
      .bind(user.name, ...ids),
    insertStmt(db, slot, user, source),
  ]);
  const bumped = res[0].results.map((b) => ({ ...b, equipment_name: eq.name }));
  const inserted = res[1].results[0];
  if (!inserted) {
    // まれな同時操作で別の予約が入った場合は元に戻す
    if (bumped.length) {
      await db
        .prepare(`UPDATE reservations SET status = 'active', bumped_by = NULL WHERE id IN (${bumped.map(() => "?").join(",")})`)
        .bind(...bumped.map((b) => b.id))
        .run();
    }
    throw new UserError("同時に別の予約が入りました。もう一度お試しください。");
  }
  return { reservation: inserted, bumped };
}

export async function getReservation(db, id) {
  return db.prepare(`SELECT *, ${EQ_NAME} FROM reservations WHERE id = ?`).bind(id).first();
}

export async function cancelReservation(db, id, user, now = nowJst()) {
  // 通常は1回の更新で完了。できなかったときだけ理由を調べる
  const r = await db
    .prepare(
      `UPDATE reservations SET status = 'canceled', updated_at = datetime('now')
       WHERE id = ? AND status = 'active' AND (user_id = ? OR ? = 1) AND ${FUTURE}
       RETURNING *, ${EQ_NAME}`
    )
    .bind(id, user.id, user.admin ? 1 : 0, now.date, now.date, now.min)
    .first();
  if (r) return r;
  const cur = await getReservation(db, id);
  if (!cur || cur.status !== "active") throw new UserError(`予約番号 ${id} は見つかりません（既にキャンセル済みの可能性があります）。`);
  if (cur.user_id !== user.id && !user.admin) throw new UserError("他の人の予約はキャンセルできません。");
  throw new UserError("終わった予約はキャンセルできません。練習時間を0分に修正してください。");
}

export async function setActual(db, id, user, minutes, now = nowJst()) {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 15 * 60) throw new UserError("練習時間は0〜900分で入力してください。");
  const r = await db
    .prepare(
      `UPDATE reservations SET actual_min = ?, updated_at = datetime('now')
       WHERE id = ? AND status = 'active' AND (user_id = ? OR ? = 1) AND ${PAST} RETURNING id`
    )
    .bind(minutes, id, user.id, user.admin ? 1 : 0, now.date, now.date, now.min)
    .first();
  if (r) return;
  const cur = await getReservation(db, id);
  if (!cur || cur.status !== "active") throw new UserError("予約が見つかりません。");
  if (cur.user_id !== user.id && !user.admin) throw new UserError("他の人の記録は修正できません。");
  throw new UserError("練習時間は予約の終了後に修正できます。");
}

export function isPast(r, now = nowJst()) {
  const dd = diffDays(now.date, r.date);
  return dd < 0 || (dd === 0 && r.end_min <= now.min);
}

export function upcomingStmt(db, userId, now = nowJst(), limit = 50) {
  return db
    .prepare(
      `SELECT id, equipment, date, start_min, end_min, ${EQ_NAME} FROM reservations
       WHERE user_id = ? AND status = 'active' AND ${FUTURE} ORDER BY date, start_min LIMIT ?`
    )
    .bind(userId, now.date, now.date, now.min, limit);
}

export async function listUserUpcoming(db, userId, now = nowJst()) {
  return (await upcomingStmt(db, userId, now).all()).results;
}

// 「自分の予約」タブ用：これからの予約と最近の記録を1回の通信で取得
export async function myLists(db, userId, now = nowJst()) {
  const [up, past] = await db.batch([
    upcomingStmt(db, userId, now),
    db
      .prepare(
        `SELECT id, equipment, date, start_min, end_min, actual_min, ${EQ_NAME} FROM reservations
         WHERE user_id = ? AND status = 'active' AND ${PAST} ORDER BY date DESC, start_min DESC LIMIT 30`
      )
      .bind(userId, now.date, now.date, now.min),
  ]);
  return { upcoming: up.results, past: past.results };
}

// 自分の練習時間（終了した予約のみ。actual_min があればそれを使う）
const MINUTES = "COALESCE(actual_min, end_min - start_min)";

export async function userStats(db, userId, now = nowJst()) {
  const fyStart = fiscalYearStart(now.date, FISCAL_YEAR_START_MONTH);
  const monthStart = ymd(now.year, now.month, 1);
  const where = `user_id = ? AND status = 'active' AND ${PAST}`;
  const [tot, eq] = await db.batch([
    db
      .prepare(
        `SELECT COALESCE(SUM(${MINUTES}), 0) AS total_min,
                COALESCE(SUM(CASE WHEN date >= ? THEN ${MINUTES} ELSE 0 END), 0) AS fy_min,
                COALESCE(SUM(CASE WHEN date >= ? THEN ${MINUTES} ELSE 0 END), 0) AS month_min,
                COUNT(*) AS sessions
         FROM reservations WHERE ${where}`
      )
      .bind(fyStart, monthStart, userId, now.date, now.date, now.min),
    db
      .prepare(
        `SELECT equipment, ${EQ_NAME}, SUM(${MINUTES}) AS fy_min FROM reservations
         WHERE ${where} AND date >= ? GROUP BY equipment HAVING fy_min > 0 ORDER BY fy_min DESC`
      )
      .bind(userId, now.date, now.date, now.min, fyStart),
  ]);
  return { fyStart, monthStart, ...tot.results[0], byEquip: eq.results };
}

export function describe(r) {
  return `#${r.id} ${fmtDate(r.date)} ${fmtMin(r.start_min)}〜${fmtMin(r.end_min)} ${r.equipment_name ?? r.equipment}`;
}
