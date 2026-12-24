import { apiJson, getSessionUser, sameOrigin } from "../../_shared/auth.js";

const ACTIVITIES = [
  { key: "memorize", label: "الحفظ" },
  { key: "recitation", label: "التسميع" },
  { key: "reading", label: "القراءة" },
  { key: "listening", label: "الاستماع" }
];

function cairoDay(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}

function previousDay(day) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date - 1)).toISOString().slice(0, 10);
}

function parseClaims(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function activitySeconds(user, day, type) {
  const key = "activity:" + day + ":" + type;
  return Math.max(0, Math.min(86400, Math.floor(Number(user.claims[key]) || 0)));
}

function ranked(users, day, type) {
  return users
    .map(user => ({
      id: user.id,
      name: user.name,
      seconds: activitySeconds(user, day, type),
      claims: user.claims
    }))
    .filter(user => user.seconds > 0)
    .sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name, "ar"));
}

async function awardDailyWinners(env, winners, day, type) {
  const key = "prize:" + day + ":" + type;
  const jsonPath = '$."' + key + '"';
  const now = Math.floor(Date.now() / 1000);
  for (const winner of winners) {
    if (Number(winner.claims && winner.claims[key]) > 0) continue;
    const result = await env.DB.prepare(
      "UPDATE users " +
      "SET points = points + 10, " +
      "claims_json = json_set(CASE WHEN json_valid(claims_json) THEN claims_json ELSE '{}' END, ?, 1), " +
      "updated_at = ? " +
      "WHERE id = ? AND COALESCE(CAST(json_extract(CASE WHEN json_valid(claims_json) THEN claims_json ELSE '{}' END, ?) AS INTEGER), 0) = 0"
    ).bind(jsonPath, now, winner.id, jsonPath).run();
    if (result && result.meta && result.meta.changes) {
      winner.claims = winner.claims || {};
      winner.claims[key] = 1;
    }
  }
}

export async function onRequestGet({ request, env }) {
  if (!sameOrigin(request)) return apiJson({ error: "الطلب غير مسموح." }, 403);
  if (!env.DB) return apiJson({ error: "قاعدة الحسابات السحابية غير متاحة." }, 503);

  try {
    const sessionUser = await getSessionUser(request, env);
    if (!sessionUser) return apiJson({ error: "سجّل الدخول لعرض المسابقة اليومية." }, 401);

    const today = cairoDay();
    const yesterday = previousDay(today);
    const result = await env.DB.prepare(
      "SELECT id, name, points, claims_json FROM users"
    ).all();

    const users = (result.results || []).map(row => ({
      id: row.id,
      name: row.name,
      points: Math.max(0, Number(row.points) || 0),
      claims: parseClaims(row.claims_json)
    }));

    const historicalDays = new Set();
    users.forEach(user => {
      Object.keys(user.claims || {}).forEach(key => {
        const match = /^activity:(\d{4}-\d{2}-\d{2}):(memorize|recitation|reading|listening)$/.exec(key);
        if (match && match[1] < today) historicalDays.add(match[1]);
      });
    });

    const previousWinners = {};
    const daysToClose = Array.from(historicalDays).sort().slice(-90);
    for (const day of daysToClose) {
      for (const item of ACTIVITIES) {
        const oldRanking = ranked(users, day, item.key);
        const oldBest = oldRanking.length ? oldRanking[0].seconds : 0;
        const winners = oldBest ? oldRanking.filter(user => user.seconds === oldBest) : [];
        if (winners.length) await awardDailyWinners(env, winners, day, item.key);
        if (day === yesterday) {
          previousWinners[item.key] = winners.map(user => ({
            id: user.id,
            name: user.name,
            seconds: user.seconds
          }));
        }
      }
    }

    const contests = {};
    for (const item of ACTIVITIES) {
      const currentLeaders = ranked(users, today, item.key);
      contests[item.key] = {
        label: item.label,
        totalParticipants: currentLeaders.length,
        leaderboard: currentLeaders.slice(0, 100),
        previousWinners: previousWinners[item.key] || []
      };
    }

    const meRow = await env.DB.prepare(
      "SELECT id, name, points, claims_json FROM users WHERE id = ?"
    ).bind(sessionUser.id).first();

    const myClaims = parseClaims(meRow?.claims_json);
    const myActivity = {};
    for (const item of ACTIVITIES) {
      myActivity[item.key] = Math.max(
        0,
        Math.min(86400, Math.floor(Number(myClaims["activity:" + today + ":" + item.key]) || 0))
      );
    }

    return apiJson({
      today,
      previousDay: yesterday,
      prize: { points: 10, badge: "وسام بطل اليوم" },
      me: {
        id: meRow?.id || sessionUser.id,
        name: meRow?.name || sessionUser.name,
        points: Math.max(0, Number(meRow?.points) || 0),
        activity: myActivity
      },
      contests
    });
  } catch (error) {
    console.error("Daily leaderboard failed:", error);
    return apiJson({ error: "تعذر تحميل المسابقة اليومية الآن." }, 500);
  }
}
