(function () {
  "use strict";

  // Quran Lab V4 bootstrap. The model is initialized only when explicitly requested.
  // This stage connects the official SDK and the origin-restricted Pages key;
  // calibrated scoring and microphone-session wiring are implemented separately.
  let readyPromise = null;
  let sdkPromise = null;

  function loadSdk() {
    if (window.QuranLab && window.QuranLab.TajweedClient) {
      return Promise.resolve(window.QuranLab);
    }
    if (sdkPromise) return sdkPromise;

    sdkPromise = new Promise((resolve, reject) => {
      const sources = [
        "https://web.quranlab.ai/4/loader.js",
        "https://web2.quranlab.ai/4/loader.js"
      ];
      let index = 0;
      const tryNext = () => {
        if (window.QuranLab && window.QuranLab.TajweedClient) {
          resolve(window.QuranLab);
          return;
        }
        if (index >= sources.length) {
          sdkPromise = null;
          reject(new Error("تعذر تحميل محرك Quran Lab. تحقق من الاتصال ثم حاول مرة أخرى."));
          return;
        }
        const script = document.createElement("script");
        script.src = sources[index++];
        script.crossOrigin = "anonymous";
        script.onload = () => {
          if (window.QuranLab && window.QuranLab.TajweedClient) resolve(window.QuranLab);
          else tryNext();
        };
        script.onerror = tryNext;
        document.head.appendChild(script);
      };
      tryNext();
    });
    return sdkPromise;
  }

  async function ensureReady() {
    if (readyPromise) return readyPromise;
    readyPromise = (async () => {
      const response = await fetch("/api/quranlab-config", {
        method: "GET",
        credentials: "same-origin",
        headers: { "Accept": "application/json" },
        cache: "no-store"
      });
      if (!response.ok) {
        let detail = "";
        try { detail = (await response.json()).error || ""; } catch (_) {}
        throw new Error(detail || "تعذر التحقق من إعداد محرك التسميع.");
      }
      const config = await response.json();
      if (!config || typeof config.key !== "string" || !config.key.startsWith("qlk_v1_")) {
        throw new Error("إعداد مفتاح Quran Lab غير صالح.");
      }

      const sdk = await loadSdk();
      const client = await sdk.TajweedClient.create({ key: config.key });
      const model = await client.model();
      if (!model || typeof model.listen !== "function") {
        throw new Error("تم تحميل المكتبة لكن واجهة نموذج التسميع غير متاحة.");
      }
      return { client, model };
    })().catch(error => {
      readyPromise = null;
      throw error;
    });
    return readyPromise;
  }

  window.dalilQuranLab = Object.freeze({
    ensureReady,
    getStatus: () => readyPromise ? "initializing-or-ready" : "not-loaded"
  });

  // Preserve the existing app entry points until the calibrated audio judge
  // has been integrated and validated; do not silently replace its UI behavior.
  const arabicStart = window.startMushafRecitationSession;
  const arabicRecognition = window.startMushafRecitationRecognition;
  const arabicStop = window.stopMushafRecitation;
  window.startMushafRecitationSession = function () {
    if (typeof arabicStart === "function") return arabicStart.apply(this, arguments);
  };
  let activeTake = null;
  let takeSequence = 0;

  window.startMushafRecitationRecognition = async function () {
    const getAppSession = () =>
      typeof mushafMemorizeSession !== "undefined" ? mushafMemorizeSession : null;
    const appSession = getAppSession();
    if (!appSession || !appSession.active || appSession.type !== "recitation") return;

    const sequence = ++takeSequence;
    const isCurrent = () => sequence === takeSequence &&
      getAppSession() === appSession && appSession.active;

    try {
      if (typeof window.dalilQuranLab?.ensureReady !== "function") {
        throw new Error("محرك Quran Lab لم يتم تجهيزه. حدّث الصفحة وحاول مرة أخرى.");
      }
      if (typeof setMushafMemorizeDockStatus === "function") {
        setMushafMemorizeDockStatus("جارٍ تجهيز محرك التسميع لأول مرة…");
      }

      const { model } = await window.dalilQuranLab.ensureReady();
      if (!isCurrent()) return;

      const verse = appSession.verses[appSession.index];
      if (!verse) return;

      const surahNumber = Number(verse.surah?.number || verse.surahNumber || 0);
      const ayahNumber = Number(verse.numberInSurah || 0);
      if (!surahNumber || !ayahNumber || !model.reference ||
          typeof model.reference.units !== "function") {
        throw new Error("تعذر تحديد مرجع الآية للمراجعة.");
      }

      // Load the official ayah reference before listening. The returned phoneme
      // units stay internal; raw model tokens are never shown as Arabic text.
      if (model.reference && typeof model.reference.fetch === "function") {
        await model.reference.fetch();
      }
      const reference = await model.reference.units(surahNumber, ayahNumber);
      if (!reference) throw new Error("مرجع الآية غير متاح حاليًا.");
      const calibration = model.calibration || null;
      if (!isCurrent()) return;

      if (typeof setMushafMemorizeDockStatus === "function") {
        setMushafMemorizeDockStatus("المحرك جاهز — اقرأ الآية بصوت واضح.");
      }
      if (typeof setMushafRecitationHeard === "function") {
        setMushafRecitationHeard("🎙️ جاري الاستماع…", "");
      }

      const take = await model.listen({
        endOnSilenceMs: 1500,
        heads: ["log_probs", "inter1_log_probs", "timing_log_probs", "gem", "attr_qalqalah"]
      });
      activeTake = take;
      let finalDecoded = null;
      let chunksSeen = 0;

      for await (const chunk of take.chunks) {
        if (!isCurrent()) break;
        chunksSeen++;
        if (chunk && chunk.decoded) {
          finalDecoded = chunk.decoded;
          if (typeof setMushafRecitationHeard === "function") {
            setMushafRecitationHeard("🎙️ جاري الاستماع…", "");
          }
        }
      }

      let wholeTakeHeads = null;
      if (isCurrent() && take && typeof take.finish === "function") {
        wholeTakeHeads = await take.finish();
      }
      if (!isCurrent()) return;

      // Do not label a recitation correct or wrong until the official calibrated
      // comparison engine has been implemented and checked against its vectors.
      appSession.lastQuranLabTake = {
        chunksSeen,
        tokenCount: Array.isArray(finalDecoded?.tokens) ? finalDecoded.tokens.length : 0,
        referenceLoaded: true,
        calibrationAvailable: !!calibration,
        calibrationSha256: calibration?.sha256 || null,
        headsAvailable: !!wholeTakeHeads,
        completedAt: Date.now()
      };
      if (typeof setMushafRecitationHeard === "function") {
        setMushafRecitationHeard(
          chunksSeen
            ? "تم التقاط التلاوة بنجاح. نتيجة الحركات والتجويد لم تُعتمد بعد."
            : "لم نلتقط قراءة واضحة. حاول مرة أخرى.",
          ""
        );
      }
      if (typeof setMushafMemorizeDockStatus === "function") {
        setMushafMemorizeDockStatus(
          !calibration
            ? "تم التقاط الصوت، لكن إصدار المحرك لا يوفّر بيانات المعايرة؛ لن نصدر أحكامًا."
            : chunksSeen
              ? "انتهى الاستماع للآية. نتيجة الحركات والتجويد تحتاج محرك المقارنة المعتمد."
              : "لم يصل صوت واضح؛ حاول مرة أخرى."
        );
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (typeof setMushafMemorizeDockStatus === "function") {
        setMushafMemorizeDockStatus(error?.message || "تعذر تشغيل محرك التسميع.");
      }
      if (typeof setMushafRecitationHeard === "function") {
        setMushafRecitationHeard("تعذر بدء الاستماع. حاول مرة أخرى.", "error");
      }
    } finally {
      if (activeTake) activeTake = null;
    }
  };

  window.stopMushafRecitation = function () {
    takeSequence++;
    activeTake = null;
    if (typeof arabicStop === "function") return arabicStop.apply(this, arguments);
  };
})();
