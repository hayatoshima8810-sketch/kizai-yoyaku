import { judgeRoles, displayName } from "./roles.js";

const API = "https://discord.com/api/v10";
const SESSION_DAYS = 7;
const enc = new TextEncoder();

function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(str) {
  const s = atob(str.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
async function hmac(secret, data) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(data))));
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function getCookie(request, name) {
  const c = request.headers.get("Cookie") || "";
  for (const part of c.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return null;
}

function cookie(name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

// SESSION_SECRET が未設定なら Client Secret から作る（配布先での設定項目を減らすため）
function sessionSecret(env) {
  return env.SESSION_SECRET || (env.DISCORD_CLIENT_SECRET ? "kizai-session:" + env.DISCORD_CLIENT_SECRET : "");
}

export async function makeSessionCookie(env, user) {
  const payload = b64url(enc.encode(JSON.stringify({ ...user, exp: Date.now() + SESSION_DAYS * 86400000 })));
  const sig = await hmac(sessionSecret(env), payload);
  return cookie("sid", `${payload}.${sig}`, SESSION_DAYS * 86400);
}

export function clearSessionCookie() {
  return cookie("sid", "", 0);
}

export async function getSessionUser(request, env) {
  const v = getCookie(request, "sid");
  const secret = sessionSecret(env);
  if (!v || !secret) return null;
  const [payload, sig] = v.split(".");
  if (!payload || !sig) return null;
  const expect = await hmac(secret, payload);
  if (!timingSafeEqual(sig, expect)) return null;
  try {
    const u = JSON.parse(new TextDecoder().decode(b64urlDecode(payload)));
    if (!u.exp || u.exp < Date.now()) return null;
    return { id: u.id, name: u.name, pilot: !!u.pilot, admin: !!u.admin };
  } catch {
    return null;
  }
}

function redirectUri(request) {
  return new URL("/callback", request.url).toString();
}

export async function startLogin(request, env) {
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const url = new URL("https://discord.com/oauth2/authorize");
  url.searchParams.set("client_id", env.DISCORD_APP_ID);
  url.searchParams.set("redirect_uri", redirectUri(request));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "identify guilds.members.read");
  url.searchParams.set("state", state);
  url.searchParams.set("prompt", "none");
  return new Response(null, {
    status: 302,
    headers: { Location: url.toString(), "Set-Cookie": cookie("oauth_state", state, 600) },
  });
}

export async function finishLogin(request, env) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state || state !== getCookie(request, "oauth_state")) {
    if (await getSessionUser(request, env)) return new Response(null, { status: 302, headers: { Location: "/" } });
    return htmlMessage("ログインに失敗しました（もう一度お試しください）。", 400);
  }
  const tokenRes = await fetch(`${API}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(request),
      client_id: env.DISCORD_APP_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
    }),
  });
  if (!tokenRes.ok) {
    // 戻るボタン等で同じ画面を再読み込みした場合：既にログイン済みならそのまま予約ページへ
    if (await getSessionUser(request, env)) return new Response(null, { status: 302, headers: { Location: "/" } });
    return htmlMessage("Discordとの連携に失敗しました。もう一度ログインしてください。", 502);
  }
  const { access_token } = await tokenRes.json();
  const memRes = await fetch(`${API}/users/@me/guilds/${env.DISCORD_GUILD_ID}/member`, {
    headers: { Authorization: `Bearer ${access_token}` },
  });
  if (memRes.status === 404) return htmlMessage("このDiscordサーバーのメンバーのみ利用できます。", 403);
  if (!memRes.ok) return htmlMessage("Discordのメンバー情報を取得できませんでした。", 502);
  const member = await memRes.json();
  const { pilot, admin } = judgeRoles(member.roles, env);
  const user = { id: member.user.id, name: displayName(member), pilot, admin };
  const headers = new Headers({ Location: "/" });
  headers.append("Set-Cookie", await makeSessionCookie(env, user));
  headers.append("Set-Cookie", cookie("oauth_state", "", 0));
  return new Response(null, { status: 302, headers });
}

export function htmlMessage(msg, status = 200) {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>機材予約</title><body style="font-family:sans-serif;padding:24px"><p>${msg}</p><p><a href="/">トップへ戻る</a></p></body>`,
    { status, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}
