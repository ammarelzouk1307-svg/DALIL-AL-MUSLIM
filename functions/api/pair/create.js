import { apiJson, randomHex, sha256Hex, sameOrigin } from "../../_shared/auth.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية غير متاحة بعد." }, 503);
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);
  try {
    const token = randomHex(32);
    const tokenHash = await sha256Hex(token);
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + 300;
    await env.DB.prepare("DELETE FROM device_pairings WHERE expires_at <= ?").bind(now).run();
    await env.DB.prepare(
      "INSERT INTO device_pairings (token_hash, user_id, expires_at, created_at, claimed_at) VALUES (?, NULL, ?, ?, NULL)"
    ).bind(tokenHash, expiresAt, now).run();
    return apiJson({ token, expiresAt, expiresIn: 300 });
  } catch (_) {
    return apiJson({ error: "تعذر إنشاء رمز الربط الآن." }, 500);
  }
}
