import { apiJson, createSession, publicUser, sha256Hex } from "../../_shared/auth.js";

export async function onRequestGet({ request, env }) {
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية غير متاحة بعد." }, 503);
  try {
    const token = new URL(request.url).searchParams.get("token") || "";
    if (!/^[a-f0-9]{64}$/i.test(token)) return apiJson({ error: "رمز الربط غير صالح." }, 400);
    const now = Math.floor(Date.now() / 1000);
    const tokenHash = await sha256Hex(token.toLowerCase());

    const pending = await env.DB.prepare(
      "SELECT user_id, expires_at FROM device_pairings WHERE token_hash = ? LIMIT 1"
    ).bind(tokenHash).first();
    if (!pending || Number(pending.expires_at) <= now) {
      if (pending) await env.DB.prepare("DELETE FROM device_pairings WHERE token_hash = ?").bind(tokenHash).run();
      return apiJson({ status: "expired" }, 410);
    }
    if (!pending.user_id) return apiJson({ status: "waiting" });

    const consumed = await env.DB.prepare(
      "DELETE FROM device_pairings WHERE token_hash = ? AND user_id IS NOT NULL AND expires_at > ? RETURNING user_id"
    ).bind(tokenHash, now).first();
    if (!consumed?.user_id) return apiJson({ status: "expired" }, 410);

    const row = await env.DB.prepare("SELECT * FROM users WHERE id = ? LIMIT 1").bind(consumed.user_id).first();
    if (!row) return apiJson({ status: "expired" }, 410);
    const cookie = await createSession(env, row.id);
    return apiJson({ status: "ready", user: publicUser(row) }, 200, { "Set-Cookie": cookie });
  } catch (_) {
    return apiJson({ error: "تعذر التحقق من حالة ربط الجهاز." }, 500);
  }
}
