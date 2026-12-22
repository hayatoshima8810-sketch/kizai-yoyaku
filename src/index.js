import { getConfig, appTitle } from "./config.js";
import { nowJst, isValidDate, addDays, diffDays } from "./time.js";
import { UserError, createReservation, cancelReservation, setActual, rangeStmt, myLists, userStats, describe } from "./reservations.js";
import { equipmentStmt } from "./equipment.js";
import { verifyDiscordRequest, handleInteraction, notifyBumped, morningReminder, registerCommands, COMMANDS_HASH } from "./discord.js";
import { getSessionUser, startLogin, finishLogin, clearSessionCookie, makeSessionCookie, htmlMessage } from "./auth.js";
import { ensureSchema, withSchema, setMeta } from "./db.js";
import PAGE_HTML from "./page.html";

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    throw new UserError("送信内容が正しくありません。");
  }
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// 予約ページ：ログイン済みなら、機材と14日分の予約を最初のHTMLに埋め込む（追加の通信なしで表示できる）
async function page(request, env, ctx) {
  const cfg = getConfig(env);
  const user = await getSessionUser(request, env);
  const now = nowJst();
  const data = { cfg, today: now.date, nowMin: now.min, user, equipment: [], rows: [], from: now.date, to: addDays(now.date, cfg.advanceDays) };
  if (user) {
    const db = env.DB;
    const [eq, rows, meta] = await withSchema(env, () =>
      db.batch([equipmentStmt(db), rangeStmt(db, data.from, data.to), db.prepare("SELECT key, value FROM meta WHERE key IN ('commands_hash', 'public_url')")])
    );
    data.equipment = eq.results;
    data.rows = rows.results;
    ctx.waitUntil(maintenance(env, meta.results, new URL(request.url).origin));
  }
  // 置換文字列中の $ が特殊な意味を持たないよう、関数で置き換える
  const title = esc(appTitle(cfg));
  const payload = JSON.stringify(data).replace(/</g, "\\u003c");
  const html = PAGE_HTML.replace("{{TITLE}}", () => title).replace("{{DATA}}", () => payload);
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } });
}

// コマンド定義が変わっていたらDiscordに登録し直す・ページのURLを覚えておく（Cronの通知用）
async function maintenance(env, metaRows, origin) {
  const meta = Object.fromEntries((metaRows ?? []).map((r) => [r.key, r.value]));
  try {
    if (meta.commands_hash !== COMMANDS_HASH && env.DISCORD_BOT_TOKEN && env.DISCORD_APP_ID && env.DISCORD_GUILD_ID) {
      const r = await registerCommands(env);
      if (r.ok) await setMeta(env.DB, "commands_hash", COMMANDS_HASH);
    }
    if (origin && !env.PUBLIC_URL && meta.public_url !== origin && !/localhost|127\.0\.0\.1/.test(origin)) {
      await setMeta(env.DB, "public_url", origin);
    }
  } catch (e) {
    console.error("maintenance failed", e);
  }
}

async function api(request, env, ctx, url) {
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: "ログインしてください。" }, 401);
  // 状態を変える操作は独自ヘッダー必須（他サイトからの不正送信を防ぐ）
  if (request.method !== "GET" && request.headers.get("X-Requested-With") !== "kizai") {
    return json({ error: "不正なリクエストです。" }, 403);
  }
  const path = url.pathname;
  const now = nowJst();
  const cfg = getConfig(env);
  const db = env.DB;

  if (path === "/api/range" && request.method === "GET") {
    const from = url.searchParams.get("from") || now.date;
    const to = url.searchParams.get("to") || addDays(now.date, cfg.advanceDays);
    if (!isValidDate(from) || !isValidDate(to) || diffDays(from, to) < 0 || diffDays(from, to) > 62) throw new UserError("日付が正しくありません。");
    const [eq, rows] = await db.batch([equipmentStmt(db), rangeStmt(db, from, to)]);
    return json({ from, to, today: now.date, nowMin: now.min, equipment: eq.results, rows: rows.results });
  }
  if (path === "/api/reservations" && request.method === "POST") {
    const b = await readJson(request);
    const slot = { equipment: String(b.equipment ?? ""), date: b.date, start: Number(b.start), end: Number(b.end) };
    const { reservation, bumped } = await createReservation(db, slot, user, cfg, { override: !!b.override, source: "web", now });
    if (bumped.length) ctx.waitUntil(notifyBumped(env, bumped, user));
    return json({ reservation, bumped: bumped.length, message: `予約しました：${describe(reservation)}` });
  }
  let m;
  if ((m = path.match(/^\/api\/reservations\/(\d+)$/))) {
    const id = Number(m[1]);
    if (request.method === "DELETE") {
      const r = await cancelReservation(db, id, user, now);
      return json({ ok: true, message: `キャンセルしました：${describe(r)}` });
    }
    if (request.method === "PATCH") {
      const b = await readJson(request);
      await setActual(db, id, user, Number(b.actual_min), now);
      return json({ ok: true });
    }
  }
  if (path === "/api/my" && request.method === "GET") return json(await myLists(db, user.id, now));
  if (path === "/api/stats" && request.method === "GET") return json(await userStats(db, user.id, now));
  return json({ error: "Not found" }, 404);
}

// 導入確認ページ（値そのものは表示しない）
const SETTINGS = [
  ["DISCORD_APP_ID", "アプリID（Application ID）", true],
  ["DISCORD_PUBLIC_KEY", "公開鍵（Public Key）", true],
  ["DISCORD_GUILD_ID", "DiscordサーバーID", true],
  ["DISCORD_CLIENT_SECRET", "Client Secret（シークレット）", true],
  ["DISCORD_BOT_TOKEN", "Botトークン（シークレット）", true],
  ["REMINDER_CHANNEL_ID", "毎朝の予約通知を流すチャンネルID", false],
  ["NOTIFY_CHANNEL_ID", "上書き通知の予備チャンネルID", false],
  ["PILOT_ROLE_IDS", "パイロットのロールID", false],
  ["ADMIN_ROLE_IDS", "管理者のロールID", false],
  ["TEAM_NAME", "チーム名", false],
  ["PLACE", "機材の場所", false],
];

async function setupPage(request, env) {
  const origin = new URL(request.url).origin;
  const row = ([k, label, req]) => `<tr><td>${env[k] ? "✅" : req ? "❌" : "―"}</td><td>${label}<br><small>${k}${req ? "（必須）" : "（任意）"}</small></td></tr>`;
  const missing = SETTINGS.filter(([k, , req]) => req && !env[k]);
  let dbLine = "",
    cmdLine = "";
  try {
    await ensureSchema(env);
    const res = await equipmentStmt(env.DB).all();
    const eqs = res.results;
    // データベースの置き場所（APAC＝アジア太平洋なら日本から近い）。ローカル実行では取れない
    const region = res.meta?.served_by_region;
    const far = region && !/^(APAC|OC)$/i.test(region);
    dbLine = `✅ 準備できています（使用中の機材 ${eqs.length} 台）${eqs.length ? "" : "<br><small>Discordで <code>/機材管理 追加</code> から機材を登録してください。</small>"}`;
    if (region) dbLine += `<br><small>データベースの場所：${esc(region)}${far ? "（日本から遠いため、画面の表示が少し遅くなります。導入手順書の「データベースを日本の近くに移す」を参照）" : "（日本から近い場所です）"}</small>`;
    if (!missing.length) {
      const meta = await env.DB.prepare("SELECT value FROM meta WHERE key = 'commands_hash'").first();
      if (meta?.value === COMMANDS_HASH) cmdLine = "✅ 登録済み";
      else {
        const r = await registerCommands(env);
        if (r.ok) await setMeta(env.DB, "commands_hash", COMMANDS_HASH);
        cmdLine = r.ok ? "✅ 登録しました（Discordアプリを再起動すると表示されます）" : `❌ 登録できませんでした（${r.status}）。Botをサーバーに招待したか確認してください。<br><small>${esc(r.text)}</small>`;
      }
    } else cmdLine = "― 必須の設定がそろうと自動で登録します";
  } catch (e) {
    dbLine = `❌ データベースに接続できません：${esc(e.message)}`;
  }
  const invite = env.DISCORD_APP_ID
    ? `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(env.DISCORD_APP_ID)}&scope=bot%20applications.commands&permissions=3072&integration_type=0`
    : "";
  const body = `<h1>${esc(appTitle(getConfig(env)))}：導入の確認</h1>
<h2>1. 設定値</h2><table>${SETTINGS.map(row).join("")}</table>
<p><small>値はCloudflareの管理画面（Workers &amp; Pages → このWorker → 設定 → 変数とシークレット）で変更できます。</small></p>
<h2>2. Discord Developer Portal に貼るURL</h2>
<p>General Information → <b>Interactions Endpoint URL</b><br><code>${origin}/interactions</code></p>
<p>OAuth2 → <b>Redirects</b><br><code>${origin}/callback</code></p>
<h2>3. Botをサーバーに招待</h2>
<p>${invite ? `<a href="${esc(invite)}">招待リンクを開く</a>（メッセージ送信の権限だけを求めます）` : "アプリIDを設定すると招待リンクが表示されます。"}</p>
<h2>4. データベース</h2><p>${dbLine}</p>
<h2>5. Discordのコマンド</h2><p>${cmdLine}</p>
<p><a href="/">予約ページへ</a></p>`;
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>導入の確認</title><style>body{font-family:system-ui,sans-serif;max-width:680px;margin:0 auto;padding:16px;line-height:1.6}table{border-collapse:collapse;width:100%}td{border-bottom:1px solid #ddd;padding:6px;vertical-align:top}code{background:#f1f3f5;padding:2px 4px;border-radius:4px;word-break:break-all}h2{font-size:17px;margin-top:22px}small{color:#666}</style>${body}`,
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } }
  );
}

export default {
  // 毎朝8:00（日本時間）に当日の予約を流す（wrangler.toml の crons = "0 23 * * *"）
  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      (async () => {
        await withSchema(env, () => morningReminder(env));
        const meta = await env.DB.prepare("SELECT key, value FROM meta WHERE key IN ('commands_hash', 'public_url')").all();
        await maintenance(env, meta.results, null);
      })()
    );
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/interactions" && request.method === "POST") {
        const { ok, body } = await verifyDiscordRequest(request, env.DISCORD_PUBLIC_KEY);
        if (!ok) return new Response("invalid request signature", { status: 401 });
        const ix = JSON.parse(body);
        const res = await handleInteraction(ix, env, ctx);
        // 動作記録（Cloudflareのログで確認できる）
        console.log(JSON.stringify({ ix_type: ix.type, ix_name: ix.data?.name, guild_ok: ix.guild_id === env.DISCORD_GUILD_ID, status: res.status, resp: (await res.clone().text()).slice(0, 400) }));
        return res;
      }
      if (url.pathname.startsWith("/api/")) return await api(request, env, ctx, url);
      if (url.pathname === "/" || url.pathname === "/index.html") return await page(request, env, ctx);
      if (url.pathname === "/setup") return await setupPage(request, env);
      if (url.pathname === "/setup/status") {
        return json(Object.fromEntries([...SETTINGS.map(([k]) => [k, !!env[k]]), ["SESSION_SECRET", !!env.SESSION_SECRET]]));
      }
      if (url.pathname === "/setup/register-commands") {
        const r = await registerCommands(env);
        if (r.ok) await withSchema(env, () => setMeta(env.DB, "commands_hash", COMMANDS_HASH));
        return htmlMessage(r.ok ? "Discordのコマンドを登録しました。Discordアプリを再起動すると表示されます。" : `登録に失敗しました（${r.status}）：${esc(r.text)}`, r.ok ? 200 : 502);
      }
      if (url.pathname === "/login") return startLogin(request, env);
      if (url.pathname === "/callback") return await finishLogin(request, env);
      if (url.pathname === "/logout") {
        return new Response(null, { status: 302, headers: { Location: "/", "Set-Cookie": clearSessionCookie() } });
      }
      // ローカルテスト専用ログイン（DEV_MODE="1" かつ localhost のときだけ有効）
      if (url.pathname === "/dev/login" && env.DEV_MODE === "1" && ["localhost", "127.0.0.1"].includes(url.hostname)) {
        const user = {
          id: url.searchParams.get("id") || "dev-user",
          name: url.searchParams.get("name") || "テスト",
          pilot: url.searchParams.get("pilot") === "1",
          admin: url.searchParams.get("admin") === "1",
        };
        return new Response(null, { status: 302, headers: { Location: "/", "Set-Cookie": await makeSessionCookie(env, user) } });
      }
      if (url.pathname === "/favicon.ico" || url.pathname.startsWith("/apple-touch-icon")) return new Response(null, { status: 204, headers: { "Cache-Control": "public, max-age=604800" } });
      return htmlMessage("ページが見つかりません。", 404);
    } catch (e) {
      if (e instanceof UserError) return json({ error: e.message, ...e.extra }, 400);
      console.error(e);
      return json({ error: "サーバーでエラーが発生しました。" }, 500);
    }
  },
};
