import { apiJson, getSessionUser, sha256Hex, sameOrigin } from "../../_shared/auth.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية غير متاحة بعد." }, 503);
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);
  try {
    const user = await getSessionUser(request, env);
    if (!user) return apiJson({ error: "سجّل الدخول على الهاتف أولًا ثم امسح الكود." }, 401);
    let body;
    try { body = await request.json(); } catch (_) {
      return apiJson({ error: "رمز QR غير صالح." }, 400);
    }
    const token = String(body.token || "").trim();
    if (!/^[a-f0-9]{64}$/i.test(token)) return apiJson({ error: "رمز QR غير صالح." }, 400);
    const now = Math.floor(Date.now() / 1000);
    const tokenHash = await sha256Hex(token.toLowerCase());
    const result = await env.DB.prepare(
      "UPDATE device_pairings SET user_id = ?, claimed_at = ? WHERE token_hash = ? AND expires_at > ? AND user_id IS NULL"
    ).bind(user.id, now, tokenHash, now).run();
    const changes = Number(result?.meta?.changes || 0);
    if (!changes) {
      const existing = await env.DB.prepare(
        "SELECT user_id, expires_at FROM device_pairings WHERE token_hash = ? LIMIT 1"
      ).bind(tokenHash).first();
      if (!existing || Number(existing.expires_at) <= now) {
        return apiJson({ error: "انتهت صلاحية الكود. اعرض كودًا جديدًا على الكمبيوتر." }, 410);
      }
      return apiJson({ error: "تم استخدام هذا الكود بالفعل. اعرض كودًا جديدًا على الكمبيوتر." }, 409);
    }
    return apiJson({ success: true, linkedUsername: user.username || user.name });
  } catch (_) {
    return apiJson({ error: "تعذر ربط الجهاز الآن." }, 500);
  }
}
