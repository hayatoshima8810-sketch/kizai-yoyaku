// Discordのロールからパイロット・管理者を判定する
function idList(s) {
  return String(s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
}

export function judgeRoles(roleIds, env) {
  const roles = new Set(roleIds ?? []);
  return {
    pilot: idList(env.PILOT_ROLE_IDS).some((r) => roles.has(r)),
    admin: idList(env.ADMIN_ROLE_IDS).some((r) => roles.has(r)),
  };
}

export function displayName(member) {
  const u = member?.user ?? {};
  return member?.nick || u.global_name || u.username || "不明";
}

export function userFromMember(member, env) {
  const { pilot, admin } = judgeRoles(member?.roles, env);
  return { id: member?.user?.id, name: displayName(member), pilot, admin };
}
