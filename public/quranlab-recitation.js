(function () {
  "use strict";

  const CONFIG_URL = "/api/quranlab-config";
  const LOADER_URLS = [
    "https://web.quranlab.ai/4/loader.js",
    "https://web2.quranlab.ai/4/loader.js"
  ];

  let clientPromise = null;
  let modelPromise = null;
  let activeTake = null;
  let runId = 0;

  const $ = id => document.getElementById(id);

  function setHeard(text, state) {
    const box = $("mushafRecitationHeard");
    if (!box) return;
    box.textContent = String(text || "");
    box.style.whiteSpace = "pre-line";
    box.classList.remove("good", "error");
    if (state === "good" || state === "error") box.classList.add(state);
  }

  function errorMessage(error) {
    const code = String(error && error.code || "");
    const cause = error && error.errorCause || {};
    const msg = String(error && error.message || "");

    if (msg.includes("QURANLAB_KEY")) return msg;
    if (code === "needs_connection") {
      return cause.needs === "model"
        ? "النموذج لم يُنزّل بعد. وصّل الإنترنت وسيبدأ التنزيل تلقائيًا عند الضغط على «ابدأ التسميع»؛ لا تحتاج تنزيل أي ملف بنفسك."
        : "النموذج يحتاج اتصالًا بالإنترنت للتحقق من صلاحية التشغيل. اتصل ثم اضغط إعادة تشغيل الميكروفون.";
    }
    if (code === "download_failed") {
      return "انقطع تنزيل النموذج. وصّل إنترنت ثابتًا واضغط إعادة تشغيل الميكروفون؛ سيحاول استكمال التنزيل من حيث توقف.";
    }
    if (code === "storage_full") {
      return "مساحة تخزين المتصفح غير كافية لحفظ نموذج التسميع. أفرغ مساحة في الجهاز ثم أعد المحاولة.";
    }
    if (code === "storage_failed") {
      return "المتصفح لم يستطع حفظ نموذج التسميع. اسمح للتطبيق باستخدام مساحة الموقع، ثم أعد المحاولة.";
    }
    if (/key|origin|app_rejected/i.test(code + " " + msg)) {
      return "Quran Lab لم يقبل المفتاح أو عنوان الموقع. تأكد أن المفتاح Web وأن Origin هو https://dalil-al-muslim.pages.dev";
    }
    return "تعذر تشغيل محرك Quran Lab: " + (msg || "تحقق من الاتصال وإعداد المفتاح.").slice(0, 190);
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.crossOrigin = "anonymous";
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        reject(new Error("تعذر تحميل مكتبة Quran Lab."));
      };
      document.head.appendChild(script);
    });
  }

  async function ensureLoader() {
    if (window.QuranLab && window.QuranLab.TajweedClient) return;
    let lastError;
    for (const src of LOADER_URLS) {
      try {
        await loadScript(src);
        if (window.QuranLab && window.QuranLab.TajweedClient) return;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("لم تظهر مكتبة Quran Lab بعد تحميلها.");
  }

  async function ensureModel() {
    if (modelPromise) return modelPromise;

    modelPromise = (async () => {
      await ensureLoader();

      if (!clientPromise) {
        clientPromise = (async () => {
          const response = await fetch(CONFIG_URL, {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: { Accept: "application/json" }
          });
          let config = {};
          try { config = await response.json(); } catch (_) {}
          if (!response.ok || !config.key) {
            throw new Error(config.error || "لم أستطع قراءة مفتاح Quran Lab من إعدادات Cloudflare.");
          }
          return window.QuranLab.TajweedClient.create({ key: config.key });
        })();
      }

      const client = await clientPromise;
      if (typeof client.prefetch === "function") {
        await client.prefetch({
          onProgress: progress => {
            const done = Math.max(0, Number(progress && progress.bytesDone) || 0);
            const total = Math.max(0, Number(progress && progress.bytesTotal) || 0);
            if (total > 0) {
              const percent = Math.max(0, Math.min(100, Math.round(done / total * 100)));
              const sizeDone = (done / 1048576).toFixed(1);
              const sizeTotal = (total / 1048576).toFixed(1);
              if (typeof setMushafMemorizeDockStatus === "function") {
                setMushafMemorizeDockStatus("جاري تنزيل نموذج التسميع تلقائيًا: " + percent + "% (" + sizeDone + " من " + sizeTotal + " ميجابايت). اترك التطبيق مفتوحًا.");
              }
              setHeard("جاري تجهيز نموذج التسميع: " + percent + "%\\n" + sizeDone + " / " + sizeTotal + " ميجابايت", "");
            } else {
              if (typeof setMushafMemorizeDockStatus === "function") setMushafMemorizeDockStatus("جاري تجهيز نموذج التسميع تلقائيًا...");
            }
          }
        });
      }
      const model = await client.model();
      window.__dalilQuranLabClient = client;
      window.__dalilQuranLabModel = model;
      return model;
    })().catch(error => {
      modelPromise = null;
      clientPromise = null;
      throw error;
    });

    return modelPromise;
  }

  function renderDecoded(decoded) {
    if (!decoded) {
      setHeard("النموذج لم يرسل نتيجة صوتية بعد.", "");
      return;
    }

    const lines = [];
    const transcript = String(decoded.text || "").trim();
    const words = Array.isArray(decoded.words) ? decoded.words : [];
    const tokens = Array.isArray(decoded.tokens) ? decoded.tokens : [];
    const vowelLabels = {
      a: "َ فتحة",
      i: "ِ كسرة",
      u: "ُ ضمة",
      aa: "مد بالألف",
      ii: "مد بالياء",
      uu: "مد بالواو"
    };
    const tokenLabel = token => {
      const name = String(token && token.name || "");
      return vowelLabels[name] || name;
    };

    if (transcript) {
      lines.push("النص الذي سمعه النموذج:", transcript);
    } else if (words.length) {
      lines.push("الكلمات التي سمعها النموذج:", words.map(word => word.text || "").filter(Boolean).join(" "));
    }

    if (tokens.length) {
      lines.push("الأصوات التي التقطها النموذج:", tokens.map(tokenLabel).filter(Boolean).join(" · "));
      const vowels = tokens.map(token => String(token && token.name || ""))
        .filter(name => Object.prototype.hasOwnProperty.call(vowelLabels, name))
        .map(name => vowelLabels[name]);
      if (vowels.length) lines.push("الحركات والمدود الملتقطة بالترتيب:", vowels.join(" · "));
    }

    if (words.length) {
      const details = words.map(word => {
        const confidence = Number.isFinite(word.confidence) ? " (" + Math.round(word.confidence * 100) + "%)" : "";
        const phonemes = Array.isArray(word.tokens) ? word.tokens.map(tokenLabel).filter(Boolean).join(" ") : "";
        return (word.text || "") + confidence + (phonemes ? " — " + phonemes : "");
      }).filter(Boolean);
      if (details.length) lines.push("تفصيل الكلمات والأصوات:", details.join("\n"));
    }

    setHeard(lines.join("\n\n") || "لم يلتقط النموذج كلمات واضحة. أعد المحاولة في مكان أهدأ.", "");
  }

  function setReadyState(session, message, state) {
    if (typeof setMushafMemorizeDockStatus === "function") setMushafMemorizeDockStatus(message);
    if (session && session === mushafMemorizeSession) {
      session.active = false;
      session.quranLabBusy = false;
      if (typeof updateMushafMemorizeDock === "function") updateMushafMemorizeDock();
    }
    if (state === "error") setHeard(message, "error");
  }

  async function startTake(session) {
    if (!session || session !== mushafMemorizeSession || session.quranLabBusy) return;
    const thisRun = ++runId;
    session.active = true;
    session.quranLabBusy = true;
    if (typeof updateMushafMemorizeDock === "function") updateMushafMemorizeDock();
    if (typeof setMushafMemorizeDockStatus === "function") {
      setMushafMemorizeDockStatus("جاري تجهيز محرك Quran Lab. أول تشغيل يحتاج تنزيل النموذج مرة واحدة.");
    }
    setHeard("جاري تشغيل النموذج وتحضير الميكروفون...", "");

    let take = null;
    let latest = null;

    try {
      const model = await ensureModel();
      if (thisRun !== runId || session !== mushafMemorizeSession || !session.active) return;

      if (typeof setMushafMemorizeDockStatus === "function") {
        setMushafMemorizeDockStatus("الميكروفون شغال. اقرأ بوضوح، وسيظهر هنا ما يسمعه النموذج.");
      }

      take = await model.listen({ endOnSilenceMs: 2600 });
      activeTake = take;

      for await (const chunk of take.chunks) {
        if (thisRun !== runId || session !== mushafMemorizeSession || !session.active) {
          try { take.cancel(); } catch (_) {}
          return;
        }
        if (chunk && chunk.decoded) {
          latest = chunk.decoded;
          renderDecoded(latest);
        }
      }

      if (thisRun !== runId || session !== mushafMemorizeSession || !session.active) return;

      if (latest && latest.text) {
        renderDecoded(latest);
        setReadyState(
          session,
          "انتهت المحاولة. اضغط «إعادة تشغيل الميكروفون» لتسجيل محاولة جديدة. لم نصدر حكمًا نهائيًا على الحركات أو التجويد.",
          ""
        );
      } else {
        setHeard("لم يلتقط النموذج تلاوة واضحة. جرّب الاقتراب من الميكروفون وتقليل الضوضاء.", "error");
        setReadyState(session, "لم نلتقط كلامًا واضحًا. اضغط إعادة تشغيل الميكروفون للمحاولة مرة أخرى.", "");
      }
    } catch (error) {
      if (thisRun !== runId || session !== mushafMemorizeSession) return;
      const message = errorMessage(error);
      setHeard(message, "error");
      setReadyState(session, message, "");
    } finally {
      if (activeTake === take) activeTake = null;
      if (session === mushafMemorizeSession && thisRun === runId) {
        session.quranLabBusy = false;
        session.active = false;
        if (typeof updateMushafMemorizeDock === "function") updateMushafMemorizeDock();
      }
    }
  }

  window.startMushafRecitationSession = async function () {
    if (!mushafRecitationModeActive) return;

    const start = getMushafRecitationStart();
    if (!start) {
      if (typeof setMushafMemorizeDockStatus === "function") setMushafMemorizeDockStatus("حدد آية من المصحف أولًا بالضغط عليها.");
      return;
    }

    const selected = $("mushafRecitationCount") && $("mushafRecitationCount").value || "5";
    const wholePage = selected === "page";
    const count = Math.max(1, Math.min(30, Number(selected) || 5));
    let end = Math.min(6236, start + count - 1);

    try {
      await loadMushafCoordinates();
      const firstPage = mushafPageByAyah.get(start);
      if (wholePage) {
        const pageAyahs = (mushafCoordsByPage.get(Number(firstPage)) || []).map(item => Number(item.ayah));
        if (!pageAyahs.length) throw new Error("تعذر تحديد آيات الصفحة.");
        end = Math.max(...pageAyahs);
      }
      const lastPage = mushafPageByAyah.get(end);
      if (!firstPage || !lastPage) throw new Error("تعذر تحديد صفحات الآيات المختارة.");

      const pages = [];
      for (let page = firstPage; page <= lastPage; page++) {
        const data = await fetchMushafPageVerses(page);
        pages.push(...(data.ayahs || []));
      }
      const verses = pages
        .filter(item => Number(item.number) >= start && Number(item.number) <= end)
        .sort((a, b) => Number(a.number) - Number(b.number));

      if (verses.length !== end - start + 1) {
        throw new Error("لم تكتمل آيات النطاق المختار. حاول مرة أخرى.");
      }

      if (activeTake) {
        try { activeTake.cancel(); } catch (_) {}
        activeTake = null;
      }
      runId++;
      mushafMemorizeSession = {
        id: ++mushafMemorizeSessionToken,
        type: "recitation",
        engine: "quranlab",
        active: true,
        quranLabBusy: false,
        page: firstPage,
        verses,
        index: 0,
        heard: new Set(),
        selectedAyahs: new Set(verses.map(item => Number(item.number))),
        verseVisualStates: new Map(),
        mistakes: 0,
        processing: false
      };

      mushafMode = "recitation";
      mushafRecitationModeActive = true;
      mushafSelectedAyah = start;
      mushafSelectedPage = firstPage;

      if (mushafCurrentPage !== firstPage) await loadMushafSpread(firstPage, true);
      setMushafAyahHighlight(start, "selected");
      refreshMushafRecitationVerseVisuals();
      updateMushafModeMenu();
      updateMushafMemorizeDock();

      if (typeof setMushafMemorizeDockStatus === "function") {
        setMushafMemorizeDockStatus(
          "جاهز للتسميع من الآية " + start.toLocaleString("ar-EG") +
          " إلى الآية " + end.toLocaleString("ar-EG") + ". اقرأ بعد تشغيل الميكروفون."
        );
      }
      await startTake(mushafMemorizeSession);
    } catch (error) {
      const message = error && error.message || "تعذر تجهيز نطاق التسميع.";
      setHeard(message, "error");
      if (typeof setMushafMemorizeDockStatus === "function") setMushafMemorizeDockStatus(message);
    }
  };

  window.startMushafRecitationRecognition = function () {
    const session = mushafMemorizeSession;
    if (!session || session.type !== "recitation" || session.engine !== "quranlab") {
      if (typeof setMushafMemorizeDockStatus === "function") setMushafMemorizeDockStatus("حدد الآية وعدد الآيات ثم اضغط ابدأ التسميع.");
      return;
    }
    if (session.quranLabBusy) return;
    session.active = true;
    startTake(session);
  };

  const originalStop = window.stopMushafRecitation;
  window.stopMushafRecitation = function () {
    runId++;
    if (activeTake) {
      try { activeTake.cancel(); } catch (_) {}
      activeTake = null;
    }
    if (typeof originalStop === "function") {
      return originalStop.apply(this, arguments);
    }
  };

  window.__dalilQuranLab = {
    ready: () => !!window.__dalilQuranLabModel,
    diagnose: async () => {
      const model = await ensureModel();
      return {
        version: model.version,
        build: model.build,
        heads: Array.isArray(model.heads) ? model.heads.map(head => head.name) : [],
        hasCalibration: !!model.calibration,
        hasReference: !!model.reference
      };
    }
  };
})();