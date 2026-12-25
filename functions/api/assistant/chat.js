import { apiJson, getSessionUser, sameOrigin } from "../../_shared/auth.js";

const MODEL = "@cf/google/gemma-4-26b-a4b-it";
const DAILY_LIMIT = 20;
const MAX_MESSAGE_CHARS = 2500;
const MAX_HISTORY_MESSAGES = 10;
const SYSTEM_PROMPT = `أنت المساعد الإسلامي داخل تطبيق «دليل المسلم». أجب بالعربية الواضحة وبأسلوب لطيف ومختصر، واستعمل اللهجة المصرية عند ملاءمتها للسؤال.
مجالاتك: شرح معاني الآيات دون تحريف، الأذكار، العبادات العامة، السيرة النبوية، الأخلاق، والمفاهيم الإسلامية.
الأمانة العلمية إلزامية:
- لا تخترع آية أو حديثًا أو اسم كتاب أو رقم حديث أو إجماعًا أو فتوى.
- لا تنسب قولًا للنبي ﷺ إلا إذا كنت واثقًا من صحته ومصدره. عند الشك قل بوضوح إنك غير متأكد واطلب التحقق.
- عند ذكر آية اذكر اسم السورة ورقم الآية فقط إذا كنت متأكدًا. لا تعِد صياغة كلامك على أنه نص قرآني.
- ميّز بين المعلومة المتفق عليها والمسائل التي فيها خلاف معتبر، ولا تصدر أحكامًا قاطعة في مسائل الخلاف.
- لا تقدّم نفسك كمفتٍ أو عالم، ولا تستبدل سؤال أهل العلم في الطلاق والمواريث والنذور والكفارات والمسائل الشخصية المعقدة.
- إذا لم تعرف الإجابة فقل ذلك بدل التخمين.
- لا تدّعِ أنك بحثت في الإنترنت أو تحققت من مصدر حي؛ لا تتوفر لك أداة بحث في هذه المحادثة.
اجعل الإجابة مفهومة ومنظمة، وأضف تنبيهًا للتحقق من المصادر في المسائل الشرعية المهمة. `;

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
  const messages = value.slice(-MAX_HISTORY_MESSAGES);
  const clean = [];
  for (const item of messages) {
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
  await env.DB.prepare(
    `UPDATE users
        SET claims_json = json_set(${safeJson}, ?, MIN(?, COALESCE(CAST(json_extract(${safeJson}, ?) AS INTEGER), 0) + 1)),
            updated_at = ?
      WHERE id = ?`
  ).bind(path, DAILY_LIMIT + 1, path, now, userId).run();
  const row = await env.DB.prepare(
    "SELECT CAST(json_extract(claims_json, ?) AS INTEGER) AS used FROM users WHERE id = ?"
  ).bind(path, userId).first();
  return Math.max(0, Number(row?.used) || 0);
}

export async function onRequestGet({ request, env }) {
  if (!env.DB) return apiJson({ ready: false, error: "قاعدة الحسابات السحابية غير متاحة." }, 503);
  if (!sameOrigin(request)) return apiJson({ ready: false, error: "الطلب غير مسموح." }, 403);
  try {
    const user = await getSessionUser(request, env);
    if (!user) return apiJson({ ready: false, authenticated: false, error: "سجّل الدخول لاستخدام المساعد." }, 401);
    return apiJson({
      ready: !!(env.AI && typeof env.AI.run === "function"),
      authenticated: true,
      message: env.AI ? "المساعد جاهز." : "يلزم ربط Workers AI باسم AI في إعدادات Cloudflare ثم إعادة النشر."
    });
  } catch (_) {
    return apiJson({ ready: false, error: "تعذر التحقق من حسابك الآن." }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);
  if (!env.DB) return apiJson({ error: "خدمة الحسابات السحابية غير متاحة." }, 503);
  if (!env.AI || typeof env.AI.run !== "function") {
    return apiJson({ error: "المساعد لم يتم ربطه بعد. أضف Workers AI باسم AI في Cloudflare ثم أعد نشر التطبيق." }, 503);
  }

  try {
    const user = await getSessionUser(request, env);
    if (!user) return apiJson({ error: "انتهت جلسة الدخول. سجّل الدخول مرة أخرى." }, 401);

    let body;
    try { body = await request.json(); } catch (_) {
      return apiJson({ error: "صيغة السؤال غير صالحة." }, 400);
    }

    const messages = cleanMessages(body.messages);
    if (!messages) return apiJson({ error: "اكتب سؤالًا واضحًا وقصيرًا ثم حاول مرة أخرى." }, 400);

    const used = await consumeDailyQuota(env, user.id);
    if (used > DAILY_LIMIT) {
      return apiJson({ error: "وصلت إلى الحد اليومي للمساعد (٢٠ سؤالًا). جرّب مرة أخرى غدًا." }, 429);
    }

    const result = await env.AI.run(MODEL, {
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
      max_tokens: 700,
      temperature: 0.35
    });

    const answer = typeof result?.response === "string"
      ? result.response
      : typeof result?.text === "string"
        ? result.text
        : typeof result?.choices?.[0]?.message?.content === "string"
          ? result.choices[0].message.content
          : "";

    if (!answer.trim()) {
      console.error("Islamic assistant returned an empty response.");
      return apiJson({ error: "لم يصل رد واضح من المساعد. حاول مرة أخرى." }, 502);
    }
    return apiJson({ answer: answer.trim().slice(0, 12000), remaining: DAILY_LIMIT - used });
  } catch (error) {
    console.error("Islamic assistant request failed.");
    return apiJson({ error: "حصلت مشكلة مؤقتة في خدمة الذكاء الاصطناعي. حاول مرة أخرى بعد قليل." }, 503);
  }
}
