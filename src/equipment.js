import { UserError } from "./errors.js";

// 機材はDBの equipment テーブルに保存（停止した機材も記録のため残す）
export function equipmentStmt(db, { includeInactive = false } = {}) {
  return db.prepare(`SELECT id, name, active FROM equipment ${includeInactive ? "" : "WHERE active = 1"} ORDER BY sort, created_at`);
}

export async function listEquipment(db, opt) {
  return (await equipmentStmt(db, opt).all()).results;
}

// IDまたは名前で探す（Discordで候補を選ばずに名前を打った場合にも対応）
export async function findEquipment(db, key) {
  const k = String(key ?? "").trim();
  if (!k) return null;
  return db.prepare("SELECT id, name, active FROM equipment WHERE id = ? OR name = ? ORDER BY active DESC LIMIT 1").bind(k, k).first();
}

function cleanName(name) {
  const n = String(name ?? "").replace(/\s+/g, " ").trim();
  if (!n) throw new UserError("機材の名前を入力してください。");
  if (n.length > 20) throw new UserError("機材の名前は20文字以内にしてください。");
  return n;
}

export async function addEquipment(db, name) {
  const n = cleanName(name);
  const dup = await db.prepare("SELECT name, active FROM equipment WHERE lower(name) = lower(?)").bind(n).first();
  if (dup) throw new UserError(dup.active ? `「${dup.name}」は既に登録されています。` : `「${dup.name}」は停止中です。\`/機材管理 再開\` で使えるようにできます。`);
  const count = await db.prepare("SELECT COUNT(*) AS n FROM equipment WHERE active = 1").first();
  if (count.n >= 20) throw new UserError("使用中の機材は20台までです。使わない機材を停止してください。");
  const id = "e" + crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  return db
    .prepare("INSERT INTO equipment (id, name, sort) VALUES (?, ?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM equipment)) RETURNING id, name, active")
    .bind(id, n)
    .first();
}

export async function renameEquipment(db, key, name) {
  const eq = await findEquipment(db, key);
  if (!eq) throw new UserError("その機材は見つかりません。候補から選んでください。");
  const n = cleanName(name);
  const dup = await db.prepare("SELECT 1 FROM equipment WHERE lower(name) = lower(?) AND id <> ?").bind(n, eq.id).first();
  if (dup) throw new UserError(`「${n}」という機材は既にあります。`);
  await db.prepare("UPDATE equipment SET name = ? WHERE id = ?").bind(n, eq.id).run();
  return { ...eq, old: eq.name, name: n };
}

// 停止：予約できなくする（過去の練習記録・これからの予約は残る）
export async function setEquipmentActive(db, key, active, today) {
  const eq = await findEquipment(db, key);
  if (!eq) throw new UserError("その機材は見つかりません。候補から選んでください。");
  if (!!eq.active === !!active) throw new UserError(`「${eq.name}」は既に${active ? "使用中" : "停止中"}です。`);
  if (active) {
    const count = await db.prepare("SELECT COUNT(*) AS n FROM equipment WHERE active = 1").first();
    if (count.n >= 20) throw new UserError("使用中の機材は20台までです。");
  }
  const [, future] = await db.batch([
    db.prepare("UPDATE equipment SET active = ? WHERE id = ?").bind(active ? 1 : 0, eq.id),
    db.prepare("SELECT COUNT(*) AS n FROM reservations WHERE equipment = ? AND status = 'active' AND date >= ?").bind(eq.id, today),
  ]);
  return { ...eq, future: future.results[0]?.n ?? 0 };
}
