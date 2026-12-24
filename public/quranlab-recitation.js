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
  window.startMushafRecitationRecognition = function () {
    if (typeof arabicRecognition === "function") return arabicRecognition.apply(this, arguments);
  };
  window.stopMushafRecitation = function () {
    if (typeof arabicStop === "function") return arabicStop.apply(this, arguments);
  };
})();
