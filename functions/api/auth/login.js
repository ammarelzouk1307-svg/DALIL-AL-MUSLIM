import { apiJson, createSession, passwordHash, publicUser, safeEqual, sameOrigin, validEmail } from "../../_shared/auth.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية لم يتم ربطها في Cloudflare بعد." }, 503);
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);

  let body;
  try { body = await request.json(); } catch (_) {
    return apiJson({ error: "اكتب البريد الإلكتروني وكلمة المرور." }, 400);
  }
  const email = validEmail(body.email);
  const password = String(body.password || "");
  if (!email || !password || password.length > 128) {
    return apiJson({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة." }, 401);
  }

  try {
    const row = await env.DB.prepare("SELECT * FROM users WHERE email = ? COLLATE NOCASE LIMIT 1")
      .bind(email).first();
    if (!row) return apiJson({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة." }, 401);
    const candidate = await passwordHash(password, row.password_salt);
    if (!safeEqual(candidate, row.password_hash)) {
      return apiJson({ error: "البريد الإلكتروني أو كلمة المرور غير صحيحة." }, 401);
    }
    const cookie = await createSession(env, row.id);
    return apiJson({ user: publicUser(row) }, 200, { "Set-Cookie": cookie });
  } catch (error) {
    return apiJson({ error: "تعذر تسجيل الدخول السحابي الآن. حاول مرة أخرى." }, 500);
  }
}
