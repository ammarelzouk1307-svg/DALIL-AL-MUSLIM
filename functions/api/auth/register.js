import {
  apiJson,
  passwordHash,
  randomHex,
  sha256Hex,
  sessionCookie,
  SESSION_SECONDS,
  publicUser,
  sameOrigin,
  validUsername
} from "../../_shared/auth.js";

export async function onRequestPost({ request, env }) {
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية لم يتم ربطها في Cloudflare بعد." }, 503);
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);

  let body;
  try {
    body = await request.json();
  } catch (_) {
    return apiJson({ error: "بيانات التسجيل غير مكتملة." }, 400);
  }

  const username = validUsername(body.username);
  const password = String(body.password || "");
  if (!username) return apiJson({ error: "اسم المستخدم يجب أن يكون من حرفين إلى ٢٨ حرفًا." }, 400);
  if (password.length < 8 || password.length > 128) {
    return apiJson({ error: "كلمة المرور يجب أن تكون ٨ أحرف على الأقل." }, 400);
  }

  let stage = "التحقق من اسم المستخدم";
  try {
    const existing = await env.DB.prepare(
      "SELECT id FROM users WHERE username = ? COLLATE NOCASE LIMIT 1"
    ).bind(username).first();

    if (existing) {
      return apiJson({ error: "اسم المستخدم مستخدم بالفعل. اختار اسمًا آخر أو سجّل الدخول." }, 409);
    }

    stage = "تجهيز كلمة المرور الآمنة";
    const id = crypto.randomUUID();
    const salt = randomHex(16);
    const hash = await passwordHash(password, salt);
    const now = Math.floor(Date.now() / 1000);

    stage = "تجهيز جلسة الدخول";
    const sessionToken = randomHex(32);
    const sessionTokenHash = await sha256Hex(sessionToken);

    stage = "حفظ الحساب وجلسة الدخول";
    const insertUser = env.DB.prepare(
      `INSERT INTO users
       (id, username, name, password_salt, password_hash, points, listen_seconds,
        total_ayahs_listened, active_days, last_active_day, last_active_at,
        claims_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 0, 0, 0, NULL, 0, '{}', ?, ?)`
    ).bind(id, username, username, salt, hash, now, now);

    const insertSession = env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)"
    ).bind(sessionTokenHash, id, now + SESSION_SECONDS, now);

    // D1 batch is transactional: either both rows are written, or neither is.
    await env.DB.batch([insertUser, insertSession]);

    stage = "تجهيز بيانات الحساب";
    const row = await env.DB.prepare("SELECT * FROM users WHERE id = ?").bind(id).first();
    if (!row) throw new Error("User row missing after successful insert.");

    return apiJson(
      { user: publicUser(row) },
      201,
      { "Set-Cookie": sessionCookie(sessionToken) }
    );
  } catch (error) {
    console.error("Dalil Muslim registration failed at:", stage, error);
    return apiJson({
      error: `تعذر إنشاء الحساب عند مرحلة: ${stage}. جرّب مرة أخرى، ولو تكررت الرسالة ابعتلي نص المرحلة.`
    }, 500);
  }
}
