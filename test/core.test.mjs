import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./d1-shim.mjs";
import { ensureSchema, withSchema } from "../src/db.js";
import { getConfig } from "../src/config.js";
import { listEquipment, addEquipment, renameEquipment, setEquipmentActive, findEquipment } from "../src/equipment.js";
import { createReservation, cancelReservation, setActual, userStats, myLists, rangeStmt, UserError } from "../src/reservations.js";

const cfg = getConfig({});
const now = { date: "2026-12-22", min: 9 * 60, year: 2026, month: 12, day: 22 };
const A = { id: "a", name: "Aさん", pilot: false, admin: false };
const B = { id: "b", name: "Bさん", pilot: false, admin: false };
const P = { id: "p", name: "パイロット", pilot: true, admin: false };
const ADM = { id: "z", name: "管理", pilot: false, admin: true };

async function setup(initial = "リカンベント,スマートローラー") {
  const DB = fakeD1();
  await ensureSchema({ DB, INITIAL_EQUIPMENT: initial });
  return DB;
}

test("config defaults and overrides", () => {
  assert.deepEqual([cfg.open, cfg.close, cfg.step, cfg.advanceDays, cfg.team], [450, 1350, 15, 14, ""]);
  const c = getConfig({ OPEN_TIME: "6:00", CLOSE_TIME: "21:00", ADVANCE_DAYS: "7", TEAM_NAME: "X班", PLACE: "工房" });
  assert.deepEqual([c.open, c.close, c.advanceDays, c.team, c.place], [360, 1260, 7, "X班", "工房"]);
  assert.equal(getConfig({ OPEN_TIME: "6:10" }).open, 450, "15分単位でない値は既定値");
});

test("ensureSchema seeds once and is idempotent", async () => {
  const DB = await setup("リカンベント、TCR");
  assert.deepEqual((await listEquipment(DB)).map((e) => e.name), ["リカンベント", "TCR"]);
  await ensureSchema({ DB, INITIAL_EQUIPMENT: "別の機材" });
  assert.deepEqual((await listEquipment(DB)).map((e) => e.name), ["リカンベント", "TCR"], "2回目は追加しない");
  const empty = await setup("");
  assert.equal((await listEquipment(empty)).length, 0);
});

test("withSchema creates tables on first use", async () => {
  const DB = fakeD1();
  const r = await withSchema({ DB }, () => listEquipment(DB));
  assert.deepEqual(r, []);
});

test("equipment add / rename / disable / enable", async () => {
  const DB = await setup();
  const e = await addEquipment(DB, "  リムロード用ローラー ");
  assert.equal(e.name, "リムロード用ローラー");
  await assert.rejects(addEquipment(DB, "リカンベント"), /既に登録/);
  await assert.rejects(addEquipment(DB, ""), /名前を入力/);
  await assert.rejects(addEquipment(DB, "あ".repeat(21)), /20文字/);
  const r = await renameEquipment(DB, e.id, "ローラー台");
  assert.equal(r.old, "リムロード用ローラー");
  assert.equal((await findEquipment(DB, "ローラー台")).id, e.id, "名前でも探せる");
  await createReservation(DB, { equipment: e.id, date: "2026-12-23", start: 600, end: 660 }, A, cfg, { now });
  const d = await setEquipmentActive(DB, e.id, false, now.date);
  assert.equal(d.future, 1);
  assert.deepEqual((await listEquipment(DB)).map((x) => x.name), ["リカンベント", "スマートローラー"]);
  await assert.rejects(addEquipment(DB, "ローラー台"), /停止中/);
  await assert.rejects(
    createReservation(DB, { equipment: e.id, date: "2026-12-24", start: 600, end: 660 }, A, cfg, { now }),
    /受け付けていません/
  );
  await setEquipmentActive(DB, "ローラー台", true, now.date);
  assert.equal((await listEquipment(DB)).length, 3);
});

test("reservation create / conflict / override / cancel / actual / stats", async () => {
  const DB = await setup();
  const slot = { equipment: "e1", date: "2026-12-22", start: 600, end: 690 };
  const { reservation } = await createReservation(DB, slot, A, cfg, { now });
  assert.equal(reservation.equipment_name, "リカンベント");
  // 重なり
  await assert.rejects(createReservation(DB, { ...slot, start: 660, end: 720 }, B, cfg, { now }), (e) => e instanceof UserError && /既に予約/.test(e.message) && e.extra.canOverride === false);
  // 隣接はOK
  await createReservation(DB, { ...slot, start: 690, end: 720 }, B, cfg, { now });
  // 入力チェック
  await assert.rejects(createReservation(DB, { ...slot, start: 605, end: 700 }, B, cfg, { now }), /15分単位/);
  await assert.rejects(createReservation(DB, { ...slot, start: 420, end: 480 }, B, cfg, { now }), /利用できる時間/);
  await assert.rejects(createReservation(DB, { ...slot, date: "2026-12-21" }, B, cfg, { now }), /過去/);
  await assert.rejects(createReservation(DB, { ...slot, date: "2027-01-06" }, B, cfg, { now }), /14 日先/);
  await assert.rejects(createReservation(DB, { ...slot, equipment: "nope" }, B, cfg, { now }), /機材の指定/);
  // パイロットの上書き（上書き指定なし→canOverride）
  await assert.rejects(createReservation(DB, { ...slot, start: 630, end: 705 }, P, cfg, { now }), (e) => e.extra.canOverride === true);
  const ov = await createReservation(DB, { ...slot, start: 630, end: 705 }, P, cfg, { now, override: true });
  assert.equal(ov.bumped.length, 2);
  assert.equal(ov.bumped[0].equipment_name, "リカンベント");
  // パイロット同士は上書き不可
  await assert.rejects(createReservation(DB, { ...slot, start: 630, end: 645 }, { ...P, id: "p2" }, cfg, { now, override: true }), /既に予約/);
  // キャンセル：他人は不可、管理者は可
  await assert.rejects(cancelReservation(DB, ov.reservation.id, A, now), /他の人/);
  const c = await cancelReservation(DB, ov.reservation.id, ADM, now);
  assert.equal(c.equipment_name, "リカンベント");
  await assert.rejects(cancelReservation(DB, ov.reservation.id, ADM, now), /見つかりません/);
  // 範囲取得
  const range = (await rangeStmt(DB, "2026-12-22", "2027-01-05").all()).results;
  assert.equal(range.length, 0, "上書きされた予約とキャンセルは含まない");
  // 過去の記録と練習時間
  const DB2 = await setup();
  const past = { date: "2026-12-20", min: 0, year: 2026, month: 12 };
  const r1 = (await createReservation(DB2, { equipment: "e1", date: "2026-12-20", start: 600, end: 660 }, A, cfg, { now: past })).reservation;
  await createReservation(DB2, { equipment: "e2", date: "2026-12-21", start: 600, end: 690 }, A, cfg, { now: past });
  await createReservation(DB2, { equipment: "e2", date: "2026-12-22", start: 1200, end: 1260 }, A, cfg, { now: past }); // まだ未来
  await assert.rejects(setActual(DB2, r1.id, B, 30, now), /他の人/);
  await setActual(DB2, r1.id, A, 30, now);
  await assert.rejects(cancelReservation(DB2, r1.id, A, now), /終わった予約/);
  const s = await userStats(DB2, "a", now);
  assert.deepEqual([s.total_min, s.month_min, s.fy_min, s.sessions], [120, 120, 120, 2]);
  assert.deepEqual(s.byEquip.map((x) => [x.equipment_name, x.fy_min]), [["スマートローラー", 90], ["リカンベント", 30]]);
  const empty = await userStats(DB2, "nobody", now);
  assert.deepEqual([empty.total_min, empty.sessions], [0, 0]);
  const my = await myLists(DB2, "a", now);
  assert.equal(my.upcoming.length, 1);
  assert.equal(my.past.length, 2);
  assert.equal(my.past[0].equipment_name, "スマートローラー");
});
