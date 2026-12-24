(function () {
  "use strict";
  // Use the built-in Arabic speech-recognition and word-by-word Quran matcher
  // already included in index.html. Quran Lab phoneme tokens are not Arabic
  // words and must never be shown as a transcript to the learner.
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