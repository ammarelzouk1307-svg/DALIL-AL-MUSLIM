import { apiJson, getSessionUser, publicUser } from "../../_shared/auth.js";

export async function onRequestGet({ request, env }) {
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية لم يتم ربطها في Cloudflare بعد." }, 503);
  try {
    const user = await getSessionUser(request, env);
    if (!user) return apiJson({ error: "لا توجد جلسة دخول." }, 401);
    return apiJson({ user: publicUser(user) });
  } catch (_) {
    return apiJson({ error: "تعذر التحقق من جلسة الدخول." }, 500);
  }
}
