import { apiJson, clearedSessionCookie, getSessionUser, sameOrigin } from "../../_shared/auth.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية لم يتم ربطها في Cloudflare بعد." }, 503);
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);

  try {
    const user = await getSessionUser(request, env);
    if (!user) return apiJson({ error: "انتهت جلسة الدخول. سجّل الدخول مرة أخرى قبل حذف الحساب." }, 401);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id)
    ]);
    return apiJson(
      { success: true, deleted: true },
      200,
      { "Set-Cookie": clearedSessionCookie() }
    );
  } catch (_) {
    return apiJson({ error: "لم يتم حذف الحساب من الخادم. لم يتم تسجيل الخروج." }, 500);
  }
}
