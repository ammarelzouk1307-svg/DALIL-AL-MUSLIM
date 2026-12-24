import { apiJson, getSessionUser, publicUser, sameOrigin } from "../../_shared/auth.js";

function safeCount(value) {
  const number = Math.floor(Number(value) || 0);
  return Math.max(0, Math.min(number, 1000000000));
}

function safeTimestamp(value) {
  const number = Math.floor(Number(value) || 0);
  return Math.max(0, Math.min(number, 9007199254740991));
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية غير متاحة." }, 503);
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);

  try {
    const user = await getSessionUser(request, env);
    if (!user) return apiJson({ error: "انتهت جلسة الدخول." }, 401);
    let body;
    try { body = await request.json(); } catch (_) {
      return apiJson({ error: "بيانات المزامنة غير صالحة." }, 400);
    }

    let incomingClaims = {};
    if (body.claims && typeof body.claims === "object" && !Array.isArray(body.claims)) {
      incomingClaims = body.claims;
    }
    let existingClaims = {};
    try {
      const parsed = JSON.parse(user.claims_json || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) existingClaims = parsed;
    } catch (_) {}
    const mergedClaims = { ...existingClaims };
    for (const [key, value] of Object.entries(incomingClaims).slice(0, 1500)) {
      if (/^\d{4}-\d{2}-\d{2}:\d+$/.test(key)) {
        const stamp = safeCount(value);
        mergedClaims[key] = Math.max(Number(mergedClaims[key]) || 0, stamp);
      }
    }
    const claimsJson = JSON.stringify(mergedClaims);
    if (claimsJson.length > 180000) return apiJson({ error: "سجل التقدم كبير جدًا للمزامنة." }, 413);

    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(body.lastActiveDay || "")) ? String(body.lastActiveDay) : null;
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      `UPDATE users SET
        points = MAX(points, ?),
        listen_seconds = MAX(listen_seconds, ?),
        total_ayahs_listened = MAX(total_ayahs_listened, ?),
        active_days = MAX(active_days, ?),
        last_active_at = MAX(last_active_at, ?),
        last_active_day = CASE WHEN ? IS NOT NULL AND (? IS NULL OR ? > ?) THEN ? ELSE last_active_day END,
        claims_json = ?,
        updated_at = ?
       WHERE id = ?`
    ).bind(
      safeCount(body.points),
      safeCount(body.listenSeconds),
      safeCount(body.totalAyahsListened),
      safeCount(body.activeDays),
      safeTimestamp(body.lastActiveAt),
      day, day, day, user.last_active_day || null, day,
      claimsJson, now, user.id
    ).run();

    const updated = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(user.id).first();
    return apiJson({ user: publicUser(updated) });
  } catch (_) {
    return apiJson({ error: "تعذرت مزامنة التقدم الآن." }, 500);
  }
}
