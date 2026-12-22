import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMorningMessage, morningReminder } from "../src/discord.js";
import { ensureSchema } from "../src/db.js";
import { fakeD1 } from "./d1-shim.mjs";

test("buildMorningMessage", () => {
  assert.equal(buildMorningMessage([], "2026-12-17", ""), null);
  const eq = [{ id: "recumbent", name: "リカンベント" }, { id: "smart", name: "スマートローラー" }, { id: "tcr", name: "TCR" }];
  const msg = buildMorningMessage(
    [
      { equipment: "tcr", equipment_name: "TCR", start_min: 1080, end_min: 1170, user_id: "2", is_pilot: 1 },
      { equipment: "recumbent", equipment_name: "リカンベント", start_min: 780, end_min: 840, user_id: "1", is_pilot: 0 },
    ],
    "2026-12-17",
    "https://example.test",
    eq
  );
  assert.match(msg, /今日（12\/17\(木\)）の機材予約/);
  assert.match(msg, /13:00〜14:00 <@1>/);
  assert.match(msg, /18:00〜19:30 <@2> ✈️/);
  assert.ok(msg.indexOf("リカンベント") < msg.indexOf("TCR"), "機材の並び順で表示");
  assert.doesNotMatch(msg, /スマートローラー/);
});

test("morningReminder posts to REMINDER_CHANNEL_ID (fallback NOTIFY_CHANNEL_ID)", async () => {
  const DB = fakeD1();
  await ensureSchema({ DB, INITIAL_EQUIPMENT: "リカンベント" });
  await DB.prepare("INSERT INTO reservations (equipment, date, start_min, end_min, user_id, user_name) VALUES ('e1', '2026-12-17', 780, 840, '1', 'A')").run();
  const calls = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body) }); return new Response("{}", { status: 200 }); };
  try {
    const now = { date: "2026-12-17", min: 480 };
    await morningReminder({ DB, DISCORD_BOT_TOKEN: "x", NOTIFY_CHANNEL_ID: "111", REMINDER_CHANNEL_ID: "222", PUBLIC_URL: "https://x.test" }, now);
    await morningReminder({ DB, DISCORD_BOT_TOKEN: "x", NOTIFY_CHANNEL_ID: "111", REMINDER_CHANNEL_ID: "" }, now);
    await morningReminder({ DB, DISCORD_BOT_TOKEN: "x", NOTIFY_CHANNEL_ID: "111" }, { date: "2026-12-18", min: 480 }); // 予約なし→投稿しない
  } finally {
    globalThis.fetch = orig;
  }
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /\/channels\/222\/messages$/);
  assert.match(calls[1].url, /\/channels\/111\/messages$/);
  assert.match(calls[0].body.content, /リカンベント[\s\S]*13:00〜14:00 <@1>/);
  assert.deepEqual(calls[0].body.allowed_mentions.users, ["1"]);
});
