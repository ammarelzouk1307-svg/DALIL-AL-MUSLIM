import { apiJson, sameOrigin } from "../_shared/auth.js";

const ALLOWED_ORIGIN = "https://dalil-al-muslim.pages.dev";

export async function onRequestGet({ request, env }) {
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);

  const requestUrl = new URL(request.url);
  if (requestUrl.origin !== ALLOWED_ORIGIN) {
    return apiJson({ error: "هذا المفتاح مخصص لموقع دليل المسلم." }, 403);
  }

  const key = String(env.QURANLAB_KEY || "").trim();
  if (!key.startsWith("qlk_v1_")) {
    return apiJson({ error: "مفتاح Quran Lab غير مضبوط. راجع Secret باسم QURANLAB_KEY في Cloudflare." }, 503);
  }

  // Quran Lab Web keys are public by design and are restricted to the app's exact origin.
  return apiJson({ key });
}
