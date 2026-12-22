import { getConfig } from "./config.js";
import { nowJst, parseDate, parseTime, addDays, fmtDate, fmtMin, fmtDuration } from "./time.js";
import { UserError, createReservation, cancelReservation, dayStmt, listUserUpcoming, userStats, describe } from "./reservations.js";
import { equipmentStmt, listEquipment, findEquipment, addEquipment, renameEquipment, setEquipmentActive } from "./equipment.js";
import { userFromMember } from "./roles.js";

const API = "https://discord.com/api/v10";
const EPHEMERAL = 64;

// ---------- 署名検証（Discordが必須としている） ----------
function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

export async function verifyDiscordRequest(request, publicKeyHex) {
  const sig = request.headers.get("X-Signature-Ed25519");
  const ts = request.headers.get("X-Signature-Timestamp");
  const body = await request.text();
  if (!sig || !ts || !publicKeyHex) return { ok: false };
  try {
    const key = await crypto.subtle.importKey("raw", hexToBytes(publicKeyHex), { name: "Ed25519" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("Ed25519", key, hexToBytes(sig), new TextEncoder().encode(ts + body));
    return { ok, body };
  } catch {
    return { ok: false };
  }
}

// ---------- コマンド定義（Webページを開いたときなどに自動で登録・更新されます） ----------
const EQUIP_OPT = (desc) => ({
  type: 3, name: "equipment", name_localizations: { ja: "機材" },
  description: "Equipment", description_localizations: { ja: desc },
  required: true, autocomplete: true,
});
const sub = (name, ja, desc, options = []) => ({
  type: 1, name, name_localizations: { ja }, description: name, description_localizations: { ja: desc }, options,
});

export const COMMANDS = [
  {
    name: "reserve",
    name_localizations: { ja: "予約" },
    description: "Reserve training equipment",
    description_localizations: { ja: "トレーニング機材を予約します" },
    contexts: [0],
    options: [
      EQUIP_OPT("予約する機材（候補から選択）"),
      {
        type: 3, name: "date", name_localizations: { ja: "日付" },
        description: "Date", description_localizations: { ja: "例: 今日 / 明日 / 12/20" },
        required: true, autocomplete: true,
      },
      {
        type: 3, name: "start", name_localizations: { ja: "開始" },
        description: "Start time", description_localizations: { ja: "例: 18:00 / 1800 / 18" },
        required: true, autocomplete: true,
      },
      {
        type: 3, name: "end", name_localizations: { ja: "終了" },
        description: "End time", description_localizations: { ja: "例: 19:30 / 1930" },
        required: true, autocomplete: true,
      },
      {
        type: 5, name: "override", name_localizations: { ja: "上書き" },
        description: "Pilots only: override a non-pilot reservation",
        description_localizations: { ja: "パイロット専用：パイロット以外の予約を上書きする" },
        required: false,
      },
    ],
  },
  {
    name: "schedule",
    name_localizations: { ja: "予約状況" },
    description: "Show reservations for a day",
    description_localizations: { ja: "その日の予約状況を表示します" },
    contexts: [0],
    options: [
      {
        type: 3, name: "date", name_localizations: { ja: "日付" },
        description: "Date (default: today)", description_localizations: { ja: "省略すると今日" },
        required: false, autocomplete: true,
      },
    ],
  },
  {
    name: "myreservations",
    name_localizations: { ja: "自分の予約" },
    description: "Show your upcoming reservations",
    description_localizations: { ja: "自分のこれからの予約を表示します" },
    contexts: [0],
  },
  {
    name: "cancel",
    name_localizations: { ja: "キャンセル" },
    description: "Cancel a reservation",
    description_localizations: { ja: "予約をキャンセルします" },
    contexts: [0],
    options: [
      {
        type: 4, name: "id", name_localizations: { ja: "予約番号" },
        description: "Reservation number", description_localizations: { ja: "キャンセルする予約（候補から選択）" },
        required: true, autocomplete: true,
      },
    ],
  },
  {
    name: "training",
    name_localizations: { ja: "練習時間" },
    description: "Show your training time",
    description_localizations: { ja: "自分の練習時間の合計を表示します" },
    contexts: [0],
  },
  {
    // 既定では「サーバー管理」権限を持つ人だけが使える。
    // 他の人にも使わせたい場合は、Discordの サーバー設定 → 連携サービス → このアプリ で許可するロールを追加する。
    name: "equipment",
    name_localizations: { ja: "機材管理" },
    description: "Manage equipment (admins)",
    description_localizations: { ja: "機材の追加・名前変更・停止・再開（管理者用）" },
    contexts: [0],
    default_member_permissions: "32",
    options: [
      sub("add", "追加", "機材を追加します", [
        { type: 3, name: "name", name_localizations: { ja: "名前" }, description: "Name", description_localizations: { ja: "機材の名前（20文字まで）" }, required: true, max_length: 20 },
      ]),
      sub("rename", "名前変更", "機材の名前を変えます", [
        EQUIP_OPT("名前を変える機材"),
        { type: 3, name: "name", name_localizations: { ja: "新しい名前" }, description: "New name", description_localizations: { ja: "新しい名前（20文字まで）" }, required: true, max_length: 20 },
      ]),
      sub("disable", "停止", "予約できないようにします（記録は残ります）", [EQUIP_OPT("停止する機材")]),
      sub("enable", "再開", "停止した機材を予約できるように戻します", [EQUIP_OPT("再開する機材")]),
      sub("list", "一覧", "登録されている機材を表示します"),
    ],
  },
];

// コマンド定義が変わったか判定するための短いハッシュ（FNV-1a）
export const COMMANDS_HASH = (() => {
  const s = JSON.stringify(COMMANDS);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
})();

export async function registerCommands(env) {
  if (!env.DISCORD_BOT_TOKEN || !env.DISCORD_APP_ID || !env.DISCORD_GUILD_ID) return { ok: false, status: 0, text: "設定値が足りません" };
  const r = await fetch(`${API}/applications/${env.DISCORD_APP_ID}/guilds/${env.DISCORD_GUILD_ID}/commands`, {
    method: "PUT",
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(COMMANDS),
  });
  const text = r.ok ? "" : (await r.text()).slice(0, 300);
  console.log(JSON.stringify({ register_commands: r.status, hash: COMMANDS_HASH, text }));
  return { ok: r.ok, status: r.status, text };
}

// ---------- 応答ヘルパー ----------
function json(obj) {
  return new Response(JSON.stringify(obj), { headers: { "Content-Type": "application/json" } });
}
function reply(content, { ephemeral = false, allowedUsers = [] } = {}) {
  if (content.length > 1990) content = content.slice(0, 1980) + "\n…";
  return json({
    type: 4,
    data: { content, flags: ephemeral ? EPHEMERAL : 0, allowed_mentions: { users: allowedUsers } },
  });
}
// サブコマンドがあれば中身を取り出す
function parseOptions(interaction) {
  let list = interaction.data?.options ?? [];
  let subName = null;
  if (list[0]?.type === 1) {
    subName = list[0].name;
    list = list[0].options ?? [];
  }
  const o = {};
  for (const x of list) o[x.name] = x;
  const focused = list.find((x) => x.focused);
  return { o, subName, focused };
}

// ---------- オートコンプリート候補 ----------
function dateChoices(typed, today, cfg) {
  const list = [];
  for (let i = 0; i <= cfg.advanceDays; i++) {
    const d = addDays(today, i);
    const label = `${fmtDate(d)}${i === 0 ? " 今日" : i === 1 ? " 明日" : ""}`;
    list.push({ name: label, value: d });
  }
  const t = (typed ?? "").trim();
  if (!t) return list.slice(0, 25);
  const parsed = parseDate(t, today);
  const filtered = list.filter((c) => c.name.includes(t) || c.value === parsed);
  return (filtered.length ? filtered : list).slice(0, 25);
}

function timeChoices(typed, minFrom, maxTo, step) {
  const all = [];
  for (let m = minFrom; m <= maxTo; m += step) all.push({ name: fmtMin(m), value: fmtMin(m) });
  const t = (typed ?? "").trim().replace(/：/g, ":");
  if (!t) return all.filter((c) => c.value.endsWith(":00") || c.value.endsWith(":30")).slice(0, 25);
  const p = parseTime(t);
  let f = all.filter((c) => c.value.startsWith(t) || c.value.replace(":", "").startsWith(t));
  if (p != null && !f.length) f = all.filter((c) => Math.abs(parseTime(c.value) - p) <= 60);
  return (f.length ? f : all).slice(0, 25);
}

async function autocomplete(interaction, env, cfg) {
  const now = nowJst();
  const { o, subName, focused } = parseOptions(interaction);
  const cmd = interaction.data.name;
  let choices = [];
  if (focused?.name === "date") choices = dateChoices(focused.value, now.date, cfg);
  else if (focused?.name === "start") choices = timeChoices(focused.value, cfg.open, cfg.close - cfg.step, cfg.step);
  else if (focused?.name === "end") {
    const s = o.start ? parseTime(o.start.value) : null;
    choices = timeChoices(focused.value, s != null ? s + cfg.step : cfg.open + cfg.step, cfg.close, cfg.step);
  } else if (focused?.name === "equipment") {
    const all = await listEquipment(env.DB, { includeInactive: cmd === "equipment" });
    const want = cmd !== "equipment" || subName === "disable" ? 1 : subName === "enable" ? 0 : null;
    const t = String(focused.value ?? "").trim();
    choices = all
      .filter((e) => want == null || e.active === want)
      .filter((e) => !t || e.name.includes(t))
      .slice(0, 25)
      .map((e) => ({ name: e.name + (e.active ? "" : "（停止中）"), value: e.id }));
  } else if (cmd === "cancel" && focused?.name === "id") {
    const user = userFromMember(interaction.member, env);
    const ups = await listUserUpcoming(env.DB, user.id, now);
    choices = ups.slice(0, 25).map((r) => ({ name: describe(r).slice(0, 100), value: r.id }));
  }
  return json({ type: 8, data: { choices } });
}

// ---------- コマンド処理 ----------
export async function handleInteraction(interaction, env, ctx) {
  if (interaction.type === 1) return json({ type: 1 }); // PING
  if (env.DISCORD_GUILD_ID && interaction.guild_id !== env.DISCORD_GUILD_ID) {
    return reply("このコマンドは班のサーバー内でのみ使えます。", { ephemeral: true });
  }
  const cfg = getConfig(env);
  try {
    if (interaction.type === 4) return await autocomplete(interaction, env, cfg);
    if (interaction.type !== 2) return reply("未対応の操作です。", { ephemeral: true });

    const user = userFromMember(interaction.member, env);
    const { o, subName } = parseOptions(interaction);
    const now = nowJst();
    switch (interaction.data.name) {
      case "reserve": {
        const date = parseDate(o.date?.value ?? "", now.date);
        if (!date) throw new UserError("日付が読み取れません。例: 今日 / 明日 / 12/20");
        const start = parseTime(o.start?.value ?? "");
        const end = parseTime(o.end?.value ?? "");
        if (start == null || end == null) throw new UserError("時刻が読み取れません。例: 18:00 / 1800 / 18");
        const eq = await findEquipment(env.DB, o.equipment?.value);
        if (!eq) throw new UserError("機材が見つかりません。候補から選んでください。");
        const slot = { equipment: eq.id, date, start, end };
        try {
          const { reservation, bumped } = await createReservation(env.DB, slot, user, cfg, {
            override: !!o.override?.value, source: "discord", now,
          });
          if (bumped.length) ctx.waitUntil(notifyBumped(env, bumped, user));
          let msg = `✅ 予約しました：**${describe(reservation)}**（${user.name}）${cfg.place ? `\n場所：${cfg.place}` : ""}`;
          if (bumped.length) msg += `\n⚠️ パイロット優先により上書きしました：${bumped.map((b) => `<@${b.user_id}>`).join(" ")}`;
          return reply(msg, { allowedUsers: bumped.map((b) => b.user_id) });
        } catch (e) {
          if (e instanceof UserError && e.extra?.canOverride && !o.override?.value) {
            throw new UserError(`${e.message}\nパイロットは \`上書き: True\` を付けると、この予約を上書きできます（相手に通知されます）。`);
          }
          throw e;
        }
      }
      case "schedule": {
        const date = o.date ? parseDate(o.date.value, now.date) : now.date;
        if (!date) throw new UserError("日付が読み取れません。例: 今日 / 明日 / 12/20");
        const [eqs, day] = await env.DB.batch([equipmentStmt(env.DB), dayStmt(env.DB, date)]);
        const rows = day.results;
        const lines = [`📅 **${fmtDate(date)} の予約状況**（${fmtMin(cfg.open)}〜${fmtMin(cfg.close)}）`];
        if (!eqs.results.length) lines.push("\n機材がまだ登録されていません。");
        for (const e of eqs.results) {
          const rs = rows.filter((r) => r.equipment === e.id);
          lines.push(`\n**${e.name}**`);
          if (!rs.length) lines.push("　予約なし（終日空き）");
          for (const r of rs) lines.push(`　${fmtMin(r.start_min)}〜${fmtMin(r.end_min)} ${r.user_name}${r.is_pilot ? " ✈️" : ""}`);
        }
        const url = await publicUrl(env);
        if (url) lines.push(`\n🔗 ${url}`);
        return reply(lines.join("\n"), { ephemeral: true });
      }
      case "myreservations": {
        const ups = await listUserUpcoming(env.DB, user.id, now);
        if (!ups.length) return reply("これからの予約はありません。", { ephemeral: true });
        return reply(["📋 **あなたの予約**", ...ups.map((r) => "・" + describe(r))].join("\n"), { ephemeral: true });
      }
      case "cancel": {
        const r = await cancelReservation(env.DB, o.id.value, user, now);
        const note = r.user_id !== user.id ? `（管理者 ${user.name} が取り消し）` : "";
        return reply(`🗑️ キャンセルしました：${describe(r)} ${r.user_name}${note}`);
      }
      case "training": {
        const s = await userStats(env.DB, user.id, now);
        if (!s.sessions) return reply("⏱️ まだ練習記録がありません。", { ephemeral: true });
        const lines = [
          "⏱️ **あなたの練習時間**",
          `今月 ${fmtDuration(s.month_min)} ／ 今年度 ${fmtDuration(s.fy_min)} ／ 累計 ${fmtDuration(s.total_min)}（${s.sessions}回）`,
        ];
        if (s.byEquip.length) lines.push("今年度の内訳：" + s.byEquip.map((x) => `${x.equipment_name ?? x.equipment} ${fmtDuration(x.fy_min)}`).join("、"));
        return reply(lines.join("\n"), { ephemeral: true });
      }
      case "equipment":
        return reply(await equipmentCommand(env, subName, o, now), { ephemeral: subName === "list" });
      default:
        return reply("不明なコマンドです。", { ephemeral: true });
    }
  } catch (e) {
    if (e instanceof UserError) return reply("❌ " + e.message, { ephemeral: true });
    console.error(e);
    return reply("❌ エラーが発生しました。時間をおいて再度お試しください。", { ephemeral: true });
  }
}

// /機材管理（Discord側で「サーバー管理」権限のある人だけに表示される）
async function equipmentCommand(env, subName, o, now) {
  const db = env.DB;
  switch (subName) {
    case "add": {
      const e = await addEquipment(db, o.name?.value);
      return `🆕 機材「**${e.name}**」を追加しました。WebとDiscordの /予約 で選べます。`;
    }
    case "rename": {
      const e = await renameEquipment(db, o.equipment?.value, o.name?.value);
      return `✏️ 「${e.old}」の名前を「**${e.name}**」に変えました。`;
    }
    case "disable": {
      const e = await setEquipmentActive(db, o.equipment?.value, false, now.date);
      return `⏸️ 「**${e.name}**」を停止しました。新しい予約はできません（過去の練習記録は残ります）。${e.future ? `\n今日以降の予約が ${e.future} 件残っています。必要なら予約した人に連絡してください。` : ""}`;
    }
    case "enable": {
      const e = await setEquipmentActive(db, o.equipment?.value, true, now.date);
      return `▶️ 「**${e.name}**」を再開しました。`;
    }
    case "list": {
      const all = await listEquipment(db, { includeInactive: true });
      if (!all.length) return "機材はまだ登録されていません。`/機材管理 追加` で登録してください。";
      return ["🧰 **機材一覧**", ...all.map((e) => `・${e.name}${e.active ? "" : "（停止中）"}`)].join("\n");
    }
    default:
      throw new UserError("不明な操作です。");
  }
}

// 予約ページのURL（PUBLIC_URL が未設定なら、最後に開かれたページのURLを使う）
export async function publicUrl(env) {
  if (env.PUBLIC_URL) return env.PUBLIC_URL;
  try {
    const r = await env.DB.prepare("SELECT value FROM meta WHERE key = 'public_url'").first();
    return r?.value ?? "";
  } catch {
    return "";
  }
}

// ---------- 通知 ----------
export async function postToChannel(env, content, allowedUsers = [], channelId = env.NOTIFY_CHANNEL_ID) {
  if (!env.DISCORD_BOT_TOKEN || !channelId) return false;
  try {
    const r = await fetch(`${API}/channels/${channelId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content, allowed_mentions: { users: allowedUsers } }),
    });
    if (!r.ok) console.error(JSON.stringify({ post_failed: r.status, channel: channelId, body: (await r.text()).slice(0, 300) }));
    return r.ok;
  } catch (e) {
    console.error("notify failed", e);
    return false;
  }
}

async function sendDM(env, userId, content) {
  if (!env.DISCORD_BOT_TOKEN) return false;
  try {
    const ch = await fetch(`${API}/users/@me/channels`, {
      method: "POST",
      headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ recipient_id: userId }),
    });
    if (!ch.ok) return false;
    const { id } = await ch.json();
    const r = await fetch(`${API}/channels/${id}/messages`, {
      method: "POST",
      headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ content }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

export async function notifyBumped(env, bumped, pilot) {
  const url = await publicUrl(env);
  for (const b of bumped) {
    const msg = `⚠️ あなたの予約 **${describe(b)}** は、パイロット ${pilot.name} さんの優先予約により取り消されました。別の時間で予約し直してください。${url ? "\n" + url : ""}`;
    const ok = await sendDM(env, b.user_id, msg);
    if (!ok) await postToChannel(env, `<@${b.user_id}> ${msg}`, [b.user_id]);
  }
}


// ---------- 毎朝のリマインド（Cron Trigger から呼ばれる） ----------
export function buildMorningMessage(rows, date, url, equipment = []) {
  if (!rows.length) return null;
  const lines = [`⏰ **今日（${fmtDate(date)}）の機材予約**`];
  // 機材の並び順で表示（停止中の機材の予約も残っていれば表示する）
  const order = [...equipment.map((e) => e.id), ...rows.map((r) => r.equipment)].filter((v, i, a) => a.indexOf(v) === i);
  for (const id of order) {
    const rs = rows.filter((r) => r.equipment === id);
    if (!rs.length) continue;
    lines.push("", `**${rs[0].equipment_name ?? equipment.find((e) => e.id === id)?.name ?? id}**`);
    for (const r of rs) lines.push(`　${fmtMin(r.start_min)}〜${fmtMin(r.end_min)} <@${r.user_id}>${r.is_pilot ? " ✈️" : ""}`);
  }
  lines.push("", `使わない場合は早めにキャンセルしてください。${url ? "\n" + url : ""}`);
  return lines.join("\n");
}

export async function morningReminder(env, now = nowJst()) {
  const [eqs, day] = await env.DB.batch([equipmentStmt(env.DB, { includeInactive: true }), dayStmt(env.DB, now.date)]);
  const rows = day.results;
  const msg = buildMorningMessage(rows, now.date, await publicUrl(env), eqs.results);
  // 投稿先：REMINDER_CHANNEL_ID（アナウンスチャンネル）。未設定なら NOTIFY_CHANNEL_ID
  const channel = env.REMINDER_CHANNEL_ID || env.NOTIFY_CHANNEL_ID;
  const ok = msg ? await postToChannel(env, msg, [...new Set(rows.map((r) => r.user_id))], channel) : null;
  console.log(JSON.stringify({ reminder_date: now.date, count: rows.length, channel, sent: ok }));
}
