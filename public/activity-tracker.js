(function () {
  "use strict";

  const TYPES = [
    { key: "memorize", label: "الحفظ", icon: "🧠", color: "#ba8cff" },
    { key: "recitation", label: "التسميع", icon: "🎙️", color: "#39c7b2" },
    { key: "reading", label: "القراءة", icon: "📖", color: "#e6bd5a" },
    { key: "listening", label: "الاستماع", icon: "🎧", color: "#70a8ff" }
  ];
  const STORAGE_KEY = "dalil_daily_activity_v1";
  const SELECTED_KEY = "dalil_daily_contest_v1";
  let selectedType = "memorize";
  let boardData = null;
  let boardBusy = false;
  let lastBoardAt = 0;
  let lastDay = cairoDay();
  let lastActivity = null;
  let lastTickAt = Date.now();
  let tickCount = 0;
  let sendBusy = false;
  let pendingSince = 0;

  const $ = id => document.getElementById(id);
  const userId = () => {
    try { return localStorage.getItem("dalil_active_user") || ""; }
    catch (_) { return ""; }
  };

  function cairoParts(date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Africa/Cairo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    }).formatToParts(date);
    return Object.fromEntries(parts.map(part => [part.type, part.value]));
  }

  function cairoDay() {
    const p = cairoParts();
    return p.year + "-" + p.month + "-" + p.day;
  }

  function nextCairoMidnight() {
    const now = Date.now();
    const p = cairoParts(new Date(now));
    const localAsUtc = Date.UTC(
      Number(p.year), Number(p.month) - 1, Number(p.day),
      Number(p.hour), Number(p.minute), Number(p.second)
    );
    const offset = localAsUtc - Math.floor(now / 1000) * 1000;
    const nextLocalMidnight = Date.UTC(
      Number(p.year), Number(p.month) - 1, Number(p.day) + 1, 0, 0, 0
    );
    return nextLocalMidnight - offset;
  }

  function readStore() {
    try {
      const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
      return value && typeof value === "object" ? value : {};
    } catch (_) {
      return {};
    }
  }

  function saveStore(value) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(value)); } catch (_) {}
  }

  function ensureDay(store, id, day) {
    store[id] = store[id] && typeof store[id] === "object" ? store[id] : {};
    store[id][day] = store[id][day] && typeof store[id][day] === "object" ? store[id][day] : {};
    TYPES.forEach(item => {
      if (!Number.isFinite(Number(store[id][day][item.key]))) store[id][day][item.key] = 0;
    });
    store[id][day]._pending = store[id][day]._pending && typeof store[id][day]._pending === "object"
      ? store[id][day]._pending : {};
    TYPES.forEach(item => {
      if (!Number.isFinite(Number(store[id][day]._pending[item.key]))) store[id][day]._pending[item.key] = 0;
    });
    return store[id][day];
  }

  function formatDuration(value) {
    const seconds = Math.max(0, Math.floor(Number(value) || 0));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    if (hours) return hours.toLocaleString("ar-EG") + " س " + String(minutes).padStart(2, "0").replace(/\d/g, d => "٠١٢٣٤٥٦٧٨٩"[Number(d)]) + " د";
    if (minutes) return minutes.toLocaleString("ar-EG") + " د " + rest.toLocaleString("ar-EG") + " ث";
    return rest.toLocaleString("ar-EG") + " ث";
  }

  function getActiveActivity() {
    const reader = $("mushafReader");
    if (!reader || !reader.classList.contains("open")) return null;

    const activeButton = document.querySelector("[data-mushaf-mode].active");
    const mode = activeButton ? activeButton.dataset.mushafMode : "reading";
    const audio = $("mushafAudio");

    let session = null;
    try {
      if (typeof mushafMemorizeSession !== "undefined") session = mushafMemorizeSession;
    } catch (_) {}

    if (mode === "memorize" && session && session.active && session.type !== "recitation") return "memorize";
    if (mode === "recitation" && session && session.active && session.type === "recitation") return "recitation";
    if (mode === "listening" && audio && !audio.paused && !audio.ended) return "listening";
    if (mode === "reading" && document.visibilityState !== "hidden") return "reading";
    return null;
  }

  function wrapStarter(name, flag) {
    const original = window[name];
    if (typeof original !== "function" || original.__dailyActivityWrapped) return;
    const wrapped = function () {
      const result = original.apply(this, arguments);
      const mark = () => {
        const reader = $("mushafReader");
        if (reader) reader.dataset[flag] = "1";
        lastActivity = null;
      };
      if (result && typeof result.then === "function") {
        return result.then(value => { mark(); return value; });
      }
      mark();
      return result;
    };
    wrapped.__dailyActivityWrapped = true;
    window[name] = wrapped;
  }

  function wrapStopper(name, flag) {
    const original = window[name];
    if (typeof original !== "function" || original.__dailyActivityWrapped) return;
    const wrapped = function () {
      const reader = $("mushafReader");
      if (reader) reader.dataset[flag] = "0";
      lastActivity = null;
      flushPending(true);
      return original.apply(this, arguments);
    };
    wrapped.__dailyActivityWrapped = true;
    window[name] = wrapped;
  }

  function hookMushafFunctions() {
    wrapStarter("startMushafMemorizeSession", "dalilActivityMemorize");
    wrapStarter("startMushafRecitationSession", "dalilActivityRecitation");
    wrapStopper("stopMushafMemorize", "dalilActivityMemorize");
    wrapStopper("stopMushafRecitation", "dalilActivityRecitation");

    const close = window.closeMushafReader;
    if (typeof close === "function" && !close.__dailyActivityWrapped) {
      const wrapped = function () {
        const reader = $("mushafReader");
        if (reader) {
          reader.dataset.dalilActivityMemorize = "0";
          reader.dataset.dalilActivityRecitation = "0";
        }
        lastActivity = null;
        flushPending(true);
        return close.apply(this, arguments);
      };
      wrapped.__dailyActivityWrapped = true;
      window.closeMushafReader = wrapped;
    }
  }

  function hookPageNavigation() {
    const original = window.showPage;
    if (typeof original !== "function" || original.__dailyActivityWrapped) return;
    const wrapped = function (page) {
      const result = original.apply(this, arguments);
      if (page === "leaderboard") {
        lastBoardAt = 0;
        renderRings();
        loadDailyBoard(true);
      }
      return result;
    };
    wrapped.__dailyActivityWrapped = true;
    window.showPage = wrapped;
  }

  function addSeconds(id, day, type, seconds) {
    const store = readStore();
    const daily = ensureDay(store, id, day);
    daily[type] = Math.min(86400, Math.max(0, Number(daily[type]) || 0) + seconds);
    daily._pending[type] = Math.min(86400, Math.max(0, Number(daily._pending[type]) || 0) + seconds);
    saveStore(store);
  }

  function localStats(id, day) {
    const store = readStore();
    const daily = ensureDay(store, id, day);
    const output = {};
    TYPES.forEach(item => { output[item.key] = Number(daily[item.key]) || 0; });
    return output;
  }

  async function flushPending(force) {
    const id = userId();
    if (!id || sendBusy) return;
    const day = cairoDay();
    const store = readStore();
    const daily = ensureDay(store, id, day);
    const pending = {};
    TYPES.forEach(item => {
      const amount = Math.floor(Number(daily._pending[item.key]) || 0);
      if (amount > 0 && (force || amount >= 5)) pending[item.key] = Math.min(60, amount);
    });
    const entries = Object.entries(pending);
    if (!entries.length) return;

    sendBusy = true;
    try {
      for (const [type, seconds] of entries) {
        const response = await fetch("/api/activity/tick", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          keepalive: !!force,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ activity: type, seconds })
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !Number.isFinite(Number(result.totalSeconds))) continue;

        const latest = readStore();
        const current = ensureDay(latest, id, day);
        current._pending[type] = Math.max(0, (Number(current._pending[type]) || 0) - seconds);
        current[type] = Math.max(Number(current[type]) || 0, Number(result.totalSeconds) || 0);
        saveStore(latest);
      }
    } catch (_) {
      // Keep pending time locally and retry on the next tracker tick.
    } finally {
      sendBusy = false;
      renderRings();
    }
  }

  function renderRings(serverStats) {
    const id = userId();
    const day = cairoDay();
    if (!id) return;
    const local = localStats(id, day);
    TYPES.forEach(item => {
      const card = document.querySelector('[data-activity-ring="' + item.key + '"]');
      if (!card) return;
      const serverValue = serverStats && Number(serverStats[item.key]);
      const seconds = Math.max(local[item.key] || 0, Number.isFinite(serverValue) ? serverValue : 0);
      const ring = card.querySelector(".activity-ring");
      const time = card.querySelector("[data-activity-time]");
      const meta = card.querySelector("[data-activity-meta]");
      if (ring) ring.style.setProperty("--progress", Math.min(100, seconds / 3600 * 100).toFixed(2) + "%");
      if (time) time.textContent = formatDuration(seconds);
      if (meta) meta.textContent = seconds ? "نشاط مسجل اليوم" : "ابدأ وسجّل أول دقيقة";
    });
  }

  function updateCountdown() {
    const target = nextCairoMidnight();
    const seconds = Math.max(0, Math.floor((target - Date.now()) / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = seconds % 60;
    const format = n => String(n).padStart(2, "0").replace(/\d/g, d => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);
    const label = "يتبقى " + format(hours) + ":" + format(minutes) + ":" + format(rest);
    const node = $("dailyContestCountdown");
    if (node) node.textContent = label + " على نهاية منافسات اليوم";
    const chip = $("dailyResetCountdown");
    if (chip) chip.textContent = label;
    const today = cairoDay();
    if (today !== lastDay) {
      lastDay = today;
      lastActivity = null;
      loadDailyBoard(true);
      renderRings();
    }
  }

  function createLeaderCard(user, rank, meId) {
    const card = document.createElement("div");
    card.className = "daily-contest-leader rank-" + rank;
    if (user.id === meId) card.classList.add("is-me");
    const medal = document.createElement("div");
    medal.className = "daily-contest-medal";
    medal.textContent = ["🥇", "🥈", "🥉"][rank - 1] || "🏅";
    const name = document.createElement("b");
    name.className = "daily-contest-name";
    name.textContent = user.name || "متسابق";
    const you = document.createElement("small");
    you.className = "daily-you-tag";
    you.textContent = user.id === meId ? "أنت" : "";
    const duration = document.createElement("strong");
    duration.textContent = formatDuration(user.seconds);
    const label = document.createElement("span");
    label.className = "daily-contest-duration-label";
    label.textContent = "وقت النشاط اليوم";
    card.append(medal, name, you, duration, label);
    return card;
  }

  function renderContest() {
    const type = selectedType;
    const info = TYPES.find(item => item.key === type) || TYPES[0];
    const contest = boardData && boardData.contests && boardData.contests[type];
    const title = $("dailyContestTitle");
    const prize = $("dailyContestPrize");
    const winnersBox = $("dailyPreviousWinner");
    const list = $("dailyContestBoard");
    if (!contest || !list) return;

    if (title) title.textContent = info.icon + " مسابقة " + info.label + " اليومية";
    if (prize) prize.textContent = "🏆 الجائزة: ١٠ نقاط + وسام «بطل اليوم» — تتجدد المسابقة عند منتصف الليل.";
    if (winnersBox) {
      winnersBox.replaceChildren();
      const oldWinners = contest.previousWinners || [];
      const heading = document.createElement("b");
      heading.textContent = "🏅 أبطال أمس";
      winnersBox.append(heading);
      if (!oldWinners.length) {
        const note = document.createElement("span");
        note.textContent = "لا يوجد فائز مسجل في مسابقة " + info.label + " أمس.";
        winnersBox.append(note);
      } else {
        oldWinners.forEach(winner => {
          const row = document.createElement("span");
          row.className = "daily-yesterday-winner";
          row.textContent = "🥇 " + winner.name + " — " + formatDuration(winner.seconds) + " — حصل على ١٠ نقاط ووسام بطل اليوم";
          winnersBox.append(row);
        });
      }
    }

    list.replaceChildren();
    const leaders = contest.leaderboard || [];
    const summary = document.createElement("div");
    summary.className = "daily-board-summary";
    summary.textContent = "المشاركون اليوم: " + Number(contest.totalParticipants || 0).toLocaleString("ar-EG");
    list.append(summary);

    if (!leaders.length) {
      const empty = document.createElement("p");
      empty.className = "daily-board-empty";
      empty.textContent = "لسه مفيش مشاركين في المسابقة دي النهارده. ابدأ نشاطك واسمك هيظهر هنا.";
      list.append(empty);
      return;
    }

    const top = document.createElement("div");
    top.className = "daily-board-podium";
    leaders.slice(0, 3).forEach((entry, index) => top.append(createLeaderCard(entry, index + 1, boardData.me.id)));
    list.append(top);

    if (leaders.length > 3) {
      const rest = document.createElement("div");
      rest.className = "daily-board-rest";
      leaders.slice(3).forEach((entry, index) => {
        const row = document.createElement("div");
        row.className = "daily-board-row" + (entry.id === boardData.me.id ? " is-me" : "");
        const rank = document.createElement("b");
        rank.textContent = (index + 4).toLocaleString("ar-EG");
        const name = document.createElement("span");
        name.textContent = entry.name || "متسابق";
        const time = document.createElement("strong");
        time.textContent = formatDuration(entry.seconds);
        row.append(rank, name, time);
        rest.append(row);
      });
      list.append(rest);
    }
  }

  function renderTabs() {
    document.querySelectorAll("[data-daily-contest]").forEach(button => {
      const active = button.dataset.dailyContest === selectedType;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  async function loadDailyBoard(force) {
    if (boardBusy || (!force && Date.now() - lastBoardAt < 15000)) return;
    const id = userId();
    if (!id) {
      const list = $("dailyContestBoard");
      if (list) list.textContent = "سجّل الدخول لعرض منافسات جميع المتسابقين.";
      return;
    }
    boardBusy = true;
    const list = $("dailyContestBoard");
    if (list && !boardData) list.textContent = "جارٍ تحميل منافسات اليوم...";
    try {
      const response = await fetch("/api/leaderboard/daily", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store"
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.contests || !result.me) {
        if (list && !boardData) list.textContent = result.error || "تعذر تحميل المسابقة. تحقق من اتصال الإنترنت.";
        return;
      }
      boardData = result;
      lastBoardAt = Date.now();
      const current = localStats(id, result.today);
      const store = readStore();
      const daily = ensureDay(store, id, result.today);
      TYPES.forEach(item => {
        const serverValue = Math.max(0, Number(result.me.activity && result.me.activity[item.key]) || 0);
        daily[item.key] = Math.max(Number(daily[item.key]) || 0, serverValue, current[item.key] || 0);
      });
      saveStore(store);
      updateLocalPoints(result.me.id, result.me.points);
      renderRings(result.me.activity);
      renderContest();
    } catch (_) {
      if (list && !boardData) list.textContent = "الاتصال بالمسابقة غير متاح الآن. هتفضل المدد المسجلة على جهازك محفوظة.";
      renderRings();
    } finally {
      boardBusy = false;
    }
  }

  function updateLocalPoints(id, points) {
    if (!id || !Number.isFinite(Number(points))) return;
    try {
      const users = JSON.parse(localStorage.getItem("dalil_local_users") || "[]");
      if (!Array.isArray(users)) return;
      const user = users.find(entry => entry && entry.id === id);
      if (user) {
        user.points = Math.max(Number(user.points) || 0, Number(points) || 0);
        localStorage.setItem("dalil_local_users", JSON.stringify(users));
      }
      if (typeof window.updateAccountPointsFromServer === "function") {
        window.updateAccountPointsFromServer(points);
      }
    } catch (_) {}
  }

  function bindTabs() {
    document.querySelectorAll("[data-daily-contest]").forEach(button => {
      button.addEventListener("click", () => {
        selectedType = button.dataset.dailyContest;
        try { localStorage.setItem(SELECTED_KEY, selectedType); } catch (_) {}
        renderTabs();
        renderContest();
      });
    });
  }

  function tick() {
    const now = Date.now();
    const elapsed = Math.max(1, Math.min(5, Math.round((now - lastTickAt) / 1000)));
    lastTickAt = now;
    const id = userId();
    const day = cairoDay();

    if (!id) {
      lastActivity = null;
      return;
    }

    const activity = getActiveActivity();
    if (activity !== lastActivity && lastActivity) flushPending(true);
    lastActivity = activity;

    if (activity && (document.visibilityState !== "hidden" || activity === "listening")) {
      addSeconds(id, day, activity, elapsed);
      tickCount += elapsed;
      pendingSince += elapsed;
      if (tickCount >= 5) {
        tickCount = 0;
        renderRings();
      }
      if (pendingSince >= 5) {
        pendingSince = 0;
        flushPending(false);
      }
    }
  }

  try {
    const saved = localStorage.getItem(SELECTED_KEY);
    if (TYPES.some(item => item.key === saved)) selectedType = saved;
  } catch (_) {}

  bindTabs();
  renderTabs();
  hookMushafFunctions();
  hookPageNavigation();
  setInterval(hookMushafFunctions, 800);
  setInterval(hookPageNavigation, 800);
  setInterval(tick, 1000);
  setInterval(updateCountdown, 1000);
  setInterval(() => {
    if (!userId()) return;
    if (!boardData || boardData.today !== cairoDay()) {
      loadDailyBoard(true);
      return;
    }
    if ($("leaderboard")?.classList.contains("active")) loadDailyBoard(false);
  }, 15000);

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPending(true);
  });
  window.addEventListener("pagehide", () => flushPending(true));
  window.addEventListener("online", () => { flushPending(true); loadDailyBoard(true); });

  const initialId = userId();
  if (initialId) renderRings();
  loadDailyBoard(true);
  updateCountdown();

  window.refreshDailyActivityBoard = () => loadDailyBoard(true);
})();