import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./d1-shim.mjs";
import { ensureSchema } from "../src/db.js";
import { handleInteraction, COMMANDS, COMMANDS_HASH } from "../src/discord.js";

const member = (id, roles = []) => ({ user: { id, username: "u" + id }, nick: "名" + id, roles });
const ctx = { waitUntil() {} };
async function env() {
  const DB = fakeD1();
  await ensureSchema({ DB, INITIAL_EQUIPMENT: "リカンベント" });
  return { DB, DISCORD_GUILD_ID: "g", PILOT_ROLE_IDS: "rp", PLACE: "アネックス" };
}
const cmd = (name, options, m = member("1")) => ({ type: 2, guild_id: "g", member: m, data: { name, options } });
const body = async (res) => (await res.json()).data;

test("commands definition", () => {
  assert.ok(COMMANDS_HASH.length >= 6);
  const names = COMMANDS.map((c) => c.name_localizations.ja);
  assert.deepEqual(names, ["予約", "予約状況", "自分の予約", "キャンセル", "練習時間", "機材管理"]);
  assert.equal(COMMANDS.find((c) => c.name === "equipment").default_member_permissions, "32");
  assert.doesNotMatch(JSON.stringify(COMMANDS), /ランキング/);
});

test("equipment admin + reserve + training via Discord", async () => {
  const e = await env();
  let d = await body(await handleInteraction(cmd("equipment", [{ type: 1, name: "add", options: [{ name: "name", value: "TCR" }] }]), e, ctx));
  assert.match(d.content, /TCR\*\*」を追加/);
  // オートコンプリート（予約は使用中の機材のみ）
  const ac = await (await handleInteraction({ type: 4, guild_id: "g", member: member("1"), data: { name: "reserve", options: [{ name: "equipment", value: "T", focused: true }] } }, e, ctx)).json();
  assert.deepEqual(ac.data.choices.map((c) => c.name), ["TCR"]);
  // 候補を選ばず名前を打っても予約できる
  d = await body(await handleInteraction(cmd("reserve", [{ name: "equipment", value: "TCR" }, { name: "date", value: "明日" }, { name: "start", value: "18:00" }, { name: "end", value: "1930" }]), e, ctx));
  assert.match(d.content, /✅ 予約しました：.*TCR/);
  assert.match(d.content, /場所：アネックス/);
  // 停止→再開の候補
  await handleInteraction(cmd("equipment", [{ type: 1, name: "disable", options: [{ name: "equipment", value: "TCR" }] }]), e, ctx);
  const ac2 = await (await handleInteraction({ type: 4, guild_id: "g", member: member("1"), data: { name: "equipment", options: [{ type: 1, name: "enable", options: [{ name: "equipment", value: "", focused: true }] }] } }, e, ctx)).json();
  assert.deepEqual(ac2.data.choices.map((c) => c.name), ["TCR（停止中）"]);
  d = await body(await handleInteraction(cmd("equipment", [{ type: 1, name: "list" }]), e, ctx));
  assert.match(d.content, /リカンベント[\s\S]*TCR（停止中）/);
  // 練習時間はランキングなし
  d = await body(await handleInteraction(cmd("training"), e, ctx));
  assert.match(d.content, /まだ練習記録/);
  assert.doesNotMatch(d.content, /ランキング/);
  // 予約状況
  d = await body(await handleInteraction(cmd("schedule", [{ name: "date", value: "明日" }]), e, ctx));
  assert.match(d.content, /リカンベント[\s\S]*予約なし/);
  assert.doesNotMatch(d.content, /TCR/, "停止中の機材は表示しない");
  // 他サーバーからは使えない
  d = await body(await handleInteraction({ ...cmd("training"), guild_id: "other" }, e, ctx));
  assert.match(d.content, /サーバー内でのみ/);
});
