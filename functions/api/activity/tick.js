import { apiJson, getSessionUser, sameOrigin } from "../../_shared/auth.js";

const ACTIVITY_TYPES = new Set(["memorize", "recitation", "reading", "listening"]);

function cairoDay(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}

export async function onRequestPost({ request, env }) {
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية غير متاحة." }, 503);
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);

  try {
    const user = await getSessionUser(request, env);
    if (!user) return apiJson({ error: "انتهت جلسة الدخول." }, 401);

    let body;
    try { body = await request.json(); } catch (_) {
      return apiJson({ error: "بيانات النشاط غير صالحة." }, 400);
    }

    const activity = String(body.activity || "");
    if (!ACTIVITY_TYPES.has(activity)) {
      return apiJson({ error: "نوع النشاط غير معروف." }, 400);
    }

    const seconds = Math.max(0, Math.min(60, Math.floor(Number(body.seconds) || 0)));
    if (!seconds) return apiJson({ error: "مدة النشاط غير صالحة." }, 400);

    const day = cairoDay();
    const key = "activity:" + day + ":" + activity;
    const jsonPath = '$."' + key + '"';
    const now = Math.floor(Date.now() / 1000);

    await env.DB.prepare(
      `UPDATE users
          SET claims_json = json_set(
                CASE WHEN json_valid(claims_json) THEN claims_json ELSE '{}' END,
                ?,
                MIN(86400, COALESCE(CAST(json_extract(
                  CASE WHEN json_valid(claims_json) THEN claims_json ELSE '{}' END,
                  ?
                ) AS INTEGER), 0) + ?)
              ),
              updated_at = ?
        WHERE id = ?`
    ).bind(jsonPath, jsonPath, seconds, now, user.id).run();

    const updated = await env.DB.prepare(
      "SELECT claims_json FROM users WHERE id = ?"
    ).bind(user.id).first();

    let claims = {};
    try {
      const parsed = JSON.parse(updated?.claims_json || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) claims = parsed;
    } catch (_) {}

    return apiJson({
      day,
      activity,
      totalSeconds: Math.max(0, Number(claims[key]) || 0)
    });
  } catch (error) {
    console.error("Daily activity update failed:", error);
    return apiJson({ error: "تعذر حفظ مدة النشاط الآن." }, 500);
  }
}
