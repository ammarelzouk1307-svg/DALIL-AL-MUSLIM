import { apiJson, createSession, passwordHash, randomHex, publicUser, sameOrigin } from "../../_shared/auth.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية لم يتم ربطها في Cloudflare بعد." }, 503);
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);

  let body;
  try { body = await request.json(); } catch (_) {
    return apiJson({ error: "بيانات التسجيل غير مكتملة." }, 400);
  }

  const email = String(body.email || "").trim().toLowerCase();
  const name = String(body.name || "").trim().replace(/\s+/g, " ");
  const password = String(body.password || "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return apiJson({ error: "اكتب بريدًا إلكترونيًا صحيحًا." }, 400);
  }
  if (name.length < 2 || name.length > 28) {
    return apiJson({ error: "اسم المستخدم يجب أن يكون من حرفين إلى ٢٨ حرفًا." }, 400);
  }
  if (password.length < 8 || password.length > 128) {
    return apiJson({ error: "كلمة المرور يجب أن تكون ٨ أحرف على الأقل." }, 400);
  }

  try {
    const existing = await env.DB.prepare("SELECT id FROM users WHERE email = ? COLLATE NOCASE LIMIT 1")
      .bind(email).first();
    if (existing) return apiJson({ error: "هذا البريد مسجل بالفعل. اختار «دخول» بدل إنشاء حساب جديد." }, 409);

    const id = crypto.randomUUID();
    const salt = randomHex(16);
    const hash = await passwordHash(password, salt);
    const now = Math.floor(Date.now() / 1000);
    await env.DB.prepare(
      `INSERT INTO users
       (id, email, name, password_salt, password_hash, points, listen_seconds,
        total_ayahs_listened, active_days, last_active_day, last_active_at,
        claims_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, NULL, 0, '{}', ?, ?)`
    ).bind(id, email, name, salt, hash, now, now).run();

    const row = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
    const cookie = await createSession(env, id);
    return apiJson({ user: publicUser(row) }, 201, { "Set-Cookie": cookie });
  } catch (error) {
    return apiJson({ error: "تعذر إنشاء الحساب السحابي الآن. حاول مرة أخرى." }, 500);
  }
}
