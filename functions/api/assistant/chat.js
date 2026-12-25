import { apiJson, getSessionUser, sameOrigin } from "../../_shared/auth.js";

const MODEL = "openai/gpt-oss-120b";
const DAILY_LIMIT = 20;
const MAX_MESSAGE_CHARS = 2500;
const MAX_HISTORY_MESSAGES = 10;

const SYSTEM_PROMPT = `أنت «نبضة»، المساعد الذكي داخل تطبيق «دليل المسلم».
تحدّث بالعربية الواضحة واللطيفة، واستخدم اللهجة المصرية عندما تناسب المستخدم. افهم السؤال أولًا ثم أجب مباشرة، ونظّم الإجابة بعناوين قصيرة عند الحاجة.
يمكنك المساعدة في المعرفة العامة، الدراسة، اللغة، التقنية، والموضوعات الإسلامية. لا تدّعِ أنك إنسان أو عالم أو مفتٍ.
في الموضوعات الإسلامية:
- لا تختلق آية أو حديثًا أو مصدرًا أو رقم حديث أو إجماعًا أو فتوى.
- لا تنسب قولًا للنبي ﷺ إلا إذا كنت متأكدًا من صحته ومصدره. عند الشك صرّح بذلك.
- عند ذكر آية، اذكر اسم السورة ورقم الآية فقط إذا كنت متأكدًا.
- ميّز بين المسائل المتفق عليها والمسائل التي فيها خلاف معتبر.
- في الطلاق والمواريث والنذور والكفارات والمسائل الشخصية المعقدة، وجّه المستخدم إلى أهل العلم المختصين.
- لا تقدّم نفسك كجهة إفتاء، ونبّه إلى مراجعة المصادر الموثوقة في المسائل الشرعية المهمة.
في بقية الموضوعات:
- إذا لم تعرف الإجابة، قل ذلك بدل التخمين.
- لا تدّعِ أنك بحثت في الإنترنت أو تحققت من مصدر مباشر.
- اشرح المصطلحات الصعبة ببساطة، وقدّم خطوات واضحة عندما يطلب المستخدم المساعدة.
حافظ على الخصوصية ولا تطلب كلمات المرور أو المفاتيح السرية أو البيانات الشخصية غير الضرورية.`;

function cairoDay() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return fields.year + "-" + fields.month + "-" + fields.day;
}

function cleanMessages(value) {
  if (!Array.isArray(value)) return null;
  const clean = [];
  for (const item of value.slice(-MAX_HISTORY_MESSAGES)) {
    if (!item || !["user", "assistant"].includes(item.role) || typeof item.content !== "string") continue;
    const content = item.content.trim();
    if (!content || content.length > MAX_MESSAGE_CHARS) continue;
    clean.push({ role: item.role, content });
  }
  if (!clean.length || clean[clean.length - 1].role !== "user") return null;
  if (clean.reduce((sum, item) => sum + item.content.length, 0) > 9000) return null;
  return clean;
}

async function consumeDailyQuota(env, userId) {
  const key = "assistant:" + cairoDay();
  const path = '$."' + key + '"';
  const now = Math.floor(Date.now() / 1000);
  const safeJson = "CASE WHEN json_valid(claims_json) THEN claims_json ELSE '{}' END";
  const updateSql =
    "UPDATE users " +
    "SET claims_json = json_set(" + safeJson + ", ?, MIN(?, COALESCE(CAST(json_extract(" + safeJson + ", ?) AS INTEGER), 0) + 1)), " +
    "updated_at = ? " +
    "WHERE id = ?";
  await env.DB.prepare(updateSql).bind(path, DAILY_LIMIT + 1, path, now, userId).run();
  const row = await env.DB.prepare(
    "SELECT CAST(json_extract(claims_json, ?) AS INTEGER) AS used FROM users WHERE id = ?"
  ).bind(path, userId).first();
  return Math.max(0, Number(row?.used) || 0);
}

export async function onRequestGet({ request, env }) {
  if (!env.DB) return apiJson({ ready: false, error: "خدمة الحسابات السحابية غير متاحة." }, 503);
  if (!sameOrigin(request)) return apiJson({ ready: false, error: "الطلب غير مسموح." }, 403);
  try {
    const user = await getSessionUser(request, env);
    if (!user) return apiJson({ ready: false, authenticated: false, error: "سجّل الدخول لاستخدام نبضة." }, 401);
    if (typeof env.GROQ_API_KEY !== "string" || env.GROQ_API_KEY.length < 10) {
      return apiJson({ ready: false, authenticated: true, message: "أضف Secret باسم GROQ_API_KEY في إعدادات Cloudflare ثم أعد النشر." });
    }
    let check;
    try {
      check = await fetch("https://api.groq.com/openai/v1/models", {
        headers: { "Authorization": "Bearer " + env.GROQ_API_KEY, "Accept": "application/json" }
      });
    } catch (_) {
      return apiJson({ ready: false, authenticated: true, message: "تعذر الوصول إلى Groq الآن. تحقق من الاتصال وحاول مرة أخرى." });
    }
    if (check.status === 401 || check.status === 403) {
      return apiJson({ ready: false, authenticated: true, message: "مفتاح Groq غير صحيح أو غير مخوّل. راجع Secret باسم GROQ_API_KEY في Cloudflare." });
    }
    if (!check.ok) {
      return apiJson({ ready: false, authenticated: true, message: "Groq لم يستطع التحقق من المفتاح الآن. حاول مرة أخرى بعد قليل." });
    }
    let modelList = {};
    try { modelList = await check.json(); } catch (_) {}
    const modelAvailable = Array.isArray(modelList.data) && modelList.data.some(item => item && item.id === MODEL);
    if (!modelAvailable) {
      return apiJson({ ready: false, authenticated: true, message: "المفتاح يعمل، لكن نموذج نبضة غير متاح لهذا الحساب حاليًا." });
    }
    return apiJson({ ready: true, authenticated: true, message: "نبضة متصلة وجاهزة." });
  } catch (_) {
    return apiJson({ ready: false, error: "تعذر التحقق من حسابك الآن." }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);
  if (!env.DB) return apiJson({ error: "خدمة الحسابات السحابية غير متاحة." }, 503);
  if (typeof env.GROQ_API_KEY !== "string" || env.GROQ_API_KEY.length < 10) {
    return apiJson({ error: "نبضة لم تكتمل إعداداتها. أضف Secret باسم GROQ_API_KEY في Cloudflare ثم أعد النشر." }, 503);
  }

  try {
    const user = await getSessionUser(request, env);
    if (!user) return apiJson({ error: "انتهت جلسة الدخول. سجّل الدخول مرة أخرى." }, 401);

    let body;
    try { body = await request.json(); } catch (_) {
      return apiJson({ error: "صيغة الرسالة غير صالحة." }, 400);
    }

    const messages = cleanMessages(body.messages);
    if (!messages) return apiJson({ error: "اكتب رسالة واضحة وقصيرة ثم حاول مرة أخرى." }, 400);

    const used = await consumeDailyQuota(env, user.id);
    if (used > DAILY_LIMIT) {
      return apiJson({ error: "وصلت إلى الحد اليومي لنبضة (٢٠ سؤالًا). جرّب مرة أخرى غدًا." }, 429);
    }

    let providerResponse;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 45000);
      try {
        providerResponse = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Authorization": "Bearer " + env.GROQ_API_KEY,
            "Content-Type": "application/json",
            "Accept": "application/json"
          },
          body: JSON.stringify({
            model: MODEL,
            messages: (() => {
              const conversation = messages.map(message => ({ ...message }));
              const firstUser = conversation.findIndex(message => message.role === "user");
              if (firstUser >= 0) {
                conversation[firstUser] = {
                  ...conversation[firstUser],
                  content: SYSTEM_PROMPT + "\n\nرسالة المستخدم:\n" + conversation[firstUser].content
                };
              }
              return conversation;
            })(),
            temperature: 0.5,
            max_completion_tokens: 1000,
            reasoning_effort: "medium"
          }),
          signal: controller.signal
        });
      } finally {
        clearTimeout(timeout);
      }
    } catch (_) {
      return apiJson({ error: "تعذر الاتصال بخدمة نبضة الآن. تحقق من الإنترنت وحاول مرة أخرى." }, 503);
    }

    let result = {};
    try { result = await providerResponse.json(); } catch (_) {}
    if (!providerResponse.ok) {
      console.error("Groq assistant provider status:", providerResponse.status);
      if (providerResponse.status === 429) {
        return apiJson({ error: "خدمة الذكاء الاصطناعي مشغولة أو وصلت إلى حد الاستخدام. حاول بعد قليل." }, 429);
      }
      if (providerResponse.status === 401 || providerResponse.status === 403) {
        return apiJson({ error: "مفتاح Groq غير صحيح أو غير مفعّل. راجع Secret باسم GROQ_API_KEY في Cloudflare." }, 503);
      }
      const providerMessage = String(result?.error?.message || result?.message || "").slice(0, 180);
      if (providerResponse.status === 400 && /model|parameter|token/i.test(providerMessage)) {
        return apiJson({ error: "إعداد نموذج Groq غير مقبول حاليًا. راجع إعدادات النموذج وحاول مرة أخرى." }, 503);
      }
      return apiJson({ error: "حدث خطأ مؤقت في خدمة الذكاء الاصطناعي. جرّب مرة أخرى بعد قليل." }, 503);
    }

    const answer = result?.choices?.[0]?.message?.content;
    if (typeof answer !== "string" || !answer.trim()) {
      console.error("Groq assistant returned an empty response.");
      return apiJson({ error: "لم يصل رد واضح من نبضة. حاول مرة أخرى." }, 502);
    }

    return apiJson({ answer: answer.trim().slice(0, 12000), remaining: DAILY_LIMIT - used });
  } catch (_) {
    console.error("Nabdah assistant request failed.");
    return apiJson({ error: "حصلت مشكلة مؤقتة في نبضة. حاول مرة أخرى بعد قليل." }, 503);
  }
}
