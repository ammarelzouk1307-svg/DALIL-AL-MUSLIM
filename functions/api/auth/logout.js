import { apiJson, clearedSessionCookie, deleteCurrentSession, getSessionUser, sameOrigin } from "../../_shared/auth.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية لم يتم ربطها في Cloudflare بعد." }, 503);
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);

  try {
    const user = await getSessionUser(request, env);
    if (!user) return apiJson({ error: "انتهت جلسة الدخول بالفعل." }, 401);
    await deleteCurrentSession(request, env);
    return apiJson(
      { success: true, signedOut: true, accountPreserved: true },
      200,
      { "Set-Cookie": clearedSessionCookie() }
    );
  } catch (_) {
    return apiJson({ error: "تعذر تسجيل الخروج الآن؛ الحساب لم يتم حذفه." }, 500);
  }
}
