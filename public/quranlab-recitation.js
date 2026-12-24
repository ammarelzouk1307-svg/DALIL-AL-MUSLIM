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

  function qlArabicNumber(value) {
    return Number(value || 0).toLocaleString("ar-EG");
  }

  function qlAyahPrompt(index, total) {
    const ordinals = {
      1: "الأولى", 2: "الثانية", 3: "الثالثة", 4: "الرابعة",
      5: "الخامسة", 6: "السادسة", 7: "السابعة", 8: "الثامنة",
      9: "التاسعة", 10: "العاشرة"
    };
    const position = ordinals[index] || ("رقم " + qlArabicNumber(index));
    return "اقرأ الآية " + position + " من أصل " + qlArabicNumber(total);
  }


  const QL_VOWELS = new Set([31, 32, 33, 34, 35, 36]);
  const QL_SHORT_TO_LONG = Object.freeze({31:34, 32:35, 33:36});
  const QL_LONG_TO_SHORT = Object.freeze({34:31, 35:32, 36:33});
  const QL_QALQALAH = new Set([3, 6, 9, 17, 22]);

  function qlLogAdd(a, b) {
    if (a === -Infinity) return b;
    if (b === -Infinity) return a;
    const m = Math.max(a, b);
    return m + Math.log1p(Math.exp(-Math.abs(a - b)));
  }

  function qlReadHead(heads, name, minClasses) {
    if (!heads || typeof heads.get !== "function") return null;
    const h = heads.get(name);
    if (!h || !Number.isInteger(h.frames) || !Number.isInteger(h.classes) ||
        h.frames < 1 || h.classes < minClasses || !h.values ||
        h.values.length < h.frames * h.classes) return null;
    return h;
  }

  function qlReferencePath(reference, referenceWords) {
    const raw = Array.from(reference?.units || [], Number);
    const rawWordIds = Array.from(reference?.words || [], Number);
    if (!raw.length || raw.length !== rawWordIds.length) return null;

    const units = [];
    const wordIds = [];
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === 1) continue; // word separator, not a spoken unit
      if (!Number.isInteger(raw[i]) || raw[i] < 2 || raw[i] > 36) return null;
      units.push(raw[i]);
      wordIds.push(rawWordIds[i]);
    }
    if (!units.length) return null;

    const words = Array.isArray(referenceWords) ? referenceWords : [];
    if (words.length) {
      const joined = [];
      for (const word of words) {
        if (!Array.isArray(word?.units)) return null;
        for (const token of word.units) joined.push(Number(token));
      }
      if (joined.length !== units.length || joined.some((token, i) => token !== units[i])) return null;
    }

    return { units, wordIds, words };
  }

  function qlMakeCtcScorer(head, sequence, foldWordBar) {
    const frames = head.frames, classes = head.classes, values = head.values;
    const states = sequence.length * 2 + 1;
    const cells = frames * states;
    // Bound memory on phones; each table is Float64 and both tables are kept for exact local edits.
    if (cells > 5000000 || frames < 2 || sequence.length < 1) return null;

    const emission = (frame, token) => {
      const row = frame * classes;
      if (!foldWordBar) return Number(values[row + token]);
      if (token === 0) return qlLogAdd(Number(values[row]), Number(values[row + 1]));
      if (token === 1) return -Infinity;
      return Number(values[row + token]);
    };

    const labelAt = state => state % 2 === 0 ? 0 : sequence[(state - 1) >> 1];
    const forward = new Float64Array(cells);
    const backward = new Float64Array(cells);
    forward.fill(-Infinity);
    backward.fill(-Infinity);

    forward[0] = emission(0, 0);
    forward[1] = emission(0, sequence[0]);
    for (let t = 1; t < frames; t++) {
      const row = t * states, prev = row - states;
      for (let s = 0; s < states; s++) {
        let v = forward[prev + s];
        if (s > 0) v = qlLogAdd(v, forward[prev + s - 1]);
        if (s > 1 && labelAt(s) !== 0 && labelAt(s) !== labelAt(s - 2)) {
          v = qlLogAdd(v, forward[prev + s - 2]);
        }
        forward[row + s] = v + emission(t, labelAt(s));
      }
    }

    const lastRow = (frames - 1) * states;
    backward[lastRow + states - 1] = 0;
    backward[lastRow + states - 2] = 0;
    for (let t = frames - 2; t >= 0; t--) {
      const row = t * states, next = row + states;
      for (let s = 0; s < states; s++) {
        const here = labelAt(s);
        let v = emission(t + 1, here) + backward[next + s];
        if (s + 1 < states) {
          v = qlLogAdd(v, emission(t + 1, labelAt(s + 1)) + backward[next + s + 1]);
        }
        if (s + 2 < states && labelAt(s + 2) !== 0 && labelAt(s + 2) !== here) {
          v = qlLogAdd(v, emission(t + 1, labelAt(s + 2)) + backward[next + s + 2]);
        }
        backward[row + s] = v;
      }
    }

    const baseLogLikelihood = qlLogAdd(
      forward[lastRow + states - 1],
      forward[lastRow + states - 2]
    );
    if (!Number.isFinite(baseLogLikelihood)) return null;

    function replacementLogLikelihood(start, end, replacement) {
      const q = Array.from(replacement || [], Number);
      const localStates = q.length * 2 + 1;
      const localLabels = new Int16Array(localStates);
      for (let i = 0; i < q.length; i++) localLabels[2 * i + 1] = q[i];

      const hasSuffix = end < sequence.length;
      const suffixToken = hasSuffix ? sequence[end] : -1;
      const prefixBlankState = 2 * start;
      const prefixUnitState = start > 0 ? prefixBlankState - 1 : -1;
      const suffixFirstState = hasSuffix ? 2 * end + 1 : -1;
      let total = -Infinity;
      let previous = new Float64Array(localStates);
      let current = new Float64Array(localStates);
      previous.fill(-Infinity);

      // With an empty replacement at the very beginning, CTC may start on the suffix token itself.
      if (!q.length && start === 0 && hasSuffix) {
        total = emission(0, suffixToken) + backward[suffixFirstState];
      }

      for (let t = 0; t < frames; t++) {
        current.fill(-Infinity);
        const alphaRow = t * states;
        current[0] = forward[alphaRow + prefixBlankState];

        for (let s = 1; s < localStates; s++) {
          let v = qlLogAdd(previous[s], previous[s - 1]);
          if (s > 1 && localLabels[s] !== 0 && localLabels[s] !== localLabels[s - 2]) {
            v = qlLogAdd(v, previous[s - 2]);
          }
          if (s === 1) {
            if (t > 0 && prefixUnitState >= 0 && q[0] !== sequence[start - 1]) {
              v = qlLogAdd(v, forward[(t - 1) * states + prefixUnitState]);
            } else if (t === 0 && start === 0) {
              current[s] = emission(0, q[0]);
              continue;
            }
          }
          current[s] = v === -Infinity ? -Infinity : v + emission(t, localLabels[s]);
        }

        if (hasSuffix) {
          if (t < frames - 1) {
            const suffixFrame = t + 1;
            const suffixEmission = emission(suffixFrame, suffixToken);
            const suffixTail = backward[suffixFrame * states + suffixFirstState];
            const trailingBlank = current[localStates - 1];
            total = qlLogAdd(total, trailingBlank + suffixEmission + suffixTail);

            if (q.length && q[q.length - 1] !== suffixToken) {
              const trailingUnit = current[localStates - 2];
              total = qlLogAdd(total, trailingUnit + suffixEmission + suffixTail);
            } else if (!q.length && prefixUnitState >= 0 && sequence[start - 1] !== suffixToken) {
              const prefixUnit = forward[alphaRow + prefixUnitState];
              total = qlLogAdd(total, prefixUnit + suffixEmission + suffixTail);
            }
          }
        } else if (t === frames - 1) {
          if (q.length) {
            total = qlLogAdd(total, current[localStates - 1]);
            total = qlLogAdd(total, current[localStates - 2]);
          } else {
            total = qlLogAdd(total, current[0]);
            if (prefixUnitState >= 0) total = qlLogAdd(total, forward[alphaRow + prefixUnitState]);
          }
        }
        const swap = previous;
        previous = current;
        current = swap;
      }
      return total;
    }

    return {
      baseLogLikelihood,
      score: (start, end, replacement) =>
        replacementLogLikelihood(start, end, replacement) - baseLogLikelihood
    };
  }

  function qlBuildSiteCandidates(sequence, wordIds, start) {
    const hasFollowingVowel = QL_VOWELS.has(sequence[start + 1]) &&
      wordIds[start + 1] === wordIds[start];
    const end = start + (hasFollowingVowel ? 2 : 1);
    const original = sequence.slice(start, end);
    const candidates = [];

    for (let pos = 0; pos < original.length; pos++) {
      const token = original[pos];
      const groupStart = QL_VOWELS.has(token) ? 31 : 2;
      const groupEnd = QL_VOWELS.has(token) ? 36 : 30;
      for (let replacement = groupStart; replacement <= groupEnd; replacement++) {
        if (replacement === token) continue;
        let cls = QL_VOWELS.has(token) ? "vowel_sub" : "cons_sub";
        if (QL_SHORT_TO_LONG[token] === replacement) cls = "short_to_long";
        else if (QL_LONG_TO_SHORT[token] === replacement) cls = "long_to_short";
        const changed = original.slice();
        changed[pos] = replacement;
        candidates.push({ cls, replacement: changed, label: { kind: "sub", from: token, to: replacement, offset: pos } });
      }

      const deleted = original.slice();
      deleted.splice(pos, 1);
      candidates.push({
        cls: QL_VOWELS.has(token) ? "vowel_del" : "cons_del",
        replacement: deleted,
        label: { kind: "del", from: token, offset: pos }
      });
    }

    if (!hasFollowingVowel) {
      for (let vowel = 31; vowel <= 36; vowel++) {
        candidates.push({
          cls: "vowel_ins",
          replacement: [original[0], vowel],
          label: { kind: "ins", to: vowel, offset: 1 }
        });
      }
    }
    return { start, end, candidates };
  }

  function qlGetCalibrationContext(calibration, contextName) {
    const json = calibration?.json || null;
    const context = json?.contexts?.[contextName] ||
      (typeof calibration?.context === "function" ? calibration.context(contextName) : null);
    if (!context || !context.fusion || !context.sites) return null;
    return { json, context };
  }

  async function qlScoreSiteChecks(model, calibration, contextName, path, heads) {
    const calibrationContext = qlGetCalibrationContext(calibration, contextName);
    if (!calibrationContext) return { flags: [], checked: 0, available: false };
    const { context } = calibrationContext;
    const classes = Array.isArray(calibration.json?.classes)
      ? calibration.json.classes
      : Array.isArray(calibration.classes) ? calibration.classes : [];
    const sites = [];
    for (let i = 0; i < path.units.length; i++) {
      // The ikhfa nasal (30) is substitutable inside a consonant window, but is not a site.
      if (path.units[i] >= 2 && path.units[i] <= 29) {
        sites.push(qlBuildSiteCandidates(path.units, path.wordIds, i));
      }
    }
    if (!sites.length) return { flags: [], checked: 0, available: false };

    const logHead = qlReadHead(heads, "log_probs", 38);
    const interHead = qlReadHead(heads, "inter1_log_probs", 38);
    if (!logHead || !interHead) return { flags: [], checked: 0, available: false };

    const scorerA = qlMakeCtcScorer(logHead, path.units, false);
    const scorerB = qlMakeCtcScorer(interHead, path.units, true);
    if (!scorerA || !scorerB) return { flags: [], checked: 0, available: false };

    const aWeights = context.fusion.a || {};
    const rawClip = context.fusion.clip;
    let clipMin = -30, clipMax = 30;
    if (Array.isArray(rawClip) && rawClip.length >= 2) {
      const low = Number(rawClip[0]), high = Number(rawClip[1]);
      if (Number.isFinite(low) && Number.isFinite(high) && low < high) {
        clipMin = low;
        clipMax = high;
      }
    } else if (rawClip && typeof rawClip === "object") {
      const low = Number(rawClip.min), high = Number(rawClip.max);
      if (Number.isFinite(low) && Number.isFinite(high) && low < high) {
        clipMin = low;
        clipMax = high;
      }
    }

    const order = classes.length ? classes : [
      "vowel_sub", "vowel_del", "vowel_ins", "short_to_long",
      "long_to_short", "cons_sub", "cons_del", "insertion"
    ];
    const flags = [];
    let checked = 0;
    let candidateWork = 0;

    for (const site of sites) {
      const bestByClass = Object.create(null);
      for (const candidate of site.candidates) {
        const llrA = scorerA.score(site.start, site.end, candidate.replacement);
        const llrB = scorerB.score(site.start, site.end, candidate.replacement);
        const weight = Number(aWeights[candidate.cls] ?? aWeights.default);
        if (!Number.isFinite(weight)) continue;

        let fused = weight * llrA + (1 - weight) * llrB;
        if (!Number.isFinite(fused)) fused = -30;
        fused = Math.max(clipMin, Math.min(clipMax, fused));

        const current = bestByClass[candidate.cls];
        if (!current || fused > current.fused) {
          bestByClass[candidate.cls] = { fused, label: candidate.label };
        }

        candidateWork++;
        if (candidateWork % 256 === 0) {
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }

      let chosen = null;
      for (const cls of order) {
        const siteConfig = context.sites?.[cls];
        const best = bestByClass[cls];
        if (!best || !siteConfig || siteConfig.status !== "validated") continue;

        const threshold = typeof calibration.threshold === "function"
          ? calibration.threshold(contextName, cls, "strict")
          : Number(siteConfig.thresholds?.strict);
        if (!Number.isFinite(threshold)) continue;

        checked++;
        if (best.fused <= threshold) continue;
        if (!chosen || best.fused > chosen.fused) {
          chosen = {
            kind: "site",
            cls,
            fused: best.fused,
            wordIndex: path.wordIds[site.start],
            unitIndex: site.start,
            label: best.label
          };
        }
      }
      if (chosen) flags.push(chosen);
    }
    return { flags, checked, available: checked > 0 };
  }

  function qlMedian(values) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const middle = sorted.length >> 1;
    return sorted.length % 2
      ? sorted[middle]
      : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  function qlAlignUnitSpans(timingHead, words) {
    const frames = timingHead.frames, classes = timingHead.classes, values = timingHead.values;
    const states = [0], stateUnit = [-1];
    let unitIndex = 0;
    for (const word of words) {
      const list = Array.from(word?.units || [], Number);
      for (const token of list) {
        states.push(token);
        stateUnit.push(unitIndex++);
      }
      states.push(0);
      stateUnit.push(-1);
    }
    if (unitIndex < 1 || states.length * frames > 20000000) return null;

    const stateCount = states.length;
    let previous = new Float64Array(stateCount);
    let current = new Float64Array(stateCount);
    previous.fill(-Infinity);
    previous[0] = Number(values[0]);
    previous[1] = Number(values[1 * classes + states[1]]);
    const back = new Uint8Array(stateCount * frames);

    for (let t = 1; t < frames; t++) {
      current.fill(-Infinity);
      const row = t * classes;
      for (let s = 0; s < stateCount; s++) {
        let best = previous[s];
        let move = 0; // stay wins a tie
        if (s > 0 && previous[s - 1] > best) {
          best = previous[s - 1];
          move = 1;
        }
        if (s > 1 && states[s] !== 0 && states[s] !== states[s - 2] &&
            previous[s - 2] > best) {
          best = previous[s - 2];
          move = 2;
        }
        current[s] = best + Number(values[row + states[s]]);
        back[t * stateCount + s] = move;
      }
      const swap = previous;
      previous = current;
      current = swap;
    }

    let state = stateCount - 1; // final blank wins a tie
    if (previous[stateCount - 2] > previous[stateCount - 1]) state = stateCount - 2;
    const stateAtFrame = new Int32Array(frames);
    for (let t = frames - 1; t >= 0; t--) {
      stateAtFrame[t] = state;
      if (t > 0) state -= back[t * stateCount + state];
    }

    const spans = new Array(unitIndex).fill(null);
    for (let t = 0; t < frames; t++) {
      const s = stateAtFrame[t];
      if (s > 0 && s < stateCount - 1) {
        const index = stateUnit[s];
        if (index >= 0) {
          if (!spans[index]) spans[index] = { start: t, end: t + 1 };
          else spans[index].end = t + 1;
        }
      }
    }
    return spans;
  }

  function qlValidatedStatus(block) {
    return !!block && block.status === "validated";
  }

  function qlScoreTajweedHeads(context, referencePath, timingHead, gemHead, qalqalahHead) {
    const words = referencePath.words;
    if (!words.length) return { flags: [], checked: 0, available: false };
    const spans = qlAlignUnitSpans(timingHead, words);
    if (!spans || spans.some(span => !span)) return { flags: [], checked: 0, available: false };

    const flags = [];
    let checked = 0;
    const shortDurations = [];
    for (let i = 0; i < referencePath.units.length; i++) {
      if (referencePath.units[i] >= 31 && referencePath.units[i] <= 33) {
        shortDurations.push(spans[i].end - spans[i].start);
      }
    }
    const medianShort = qlMedian(shortDurations);

    const madd = context.madd;
    if (qlValidatedStatus(madd) && medianShort !== null &&
        shortDurations.length >= Number(madd.min_short_vowels || 3)) {
      const maddEntries = new Map();
      let globalOffset = 0;
      for (const word of words) {
        for (const entry of (word.madd || [])) {
          maddEntries.set(globalOffset + Number(entry.unit), entry);
        }
        globalOffset += (word.units || []).length;
      }
      const cutsFor = cls =>
        madd?.preset_cuts?.strict?.[cls] ??
        madd?.cuts?.[cls] ??
        (cls === "lazim" ? null : madd?.cuts?.free);
      const cutCount = (ratio, cuts) => {
        const cut24 = Number(cuts?.["2|4"]);
        let cut46 = Number(cuts?.["4|6"]);
        if (!Number.isFinite(cut24)) return null;
        if (!Number.isFinite(cut46) || cut46 <= cut24) cut46 = cut24;
        return ratio < cut24 ? 2 : ratio < cut46 ? 4 : 6;
      };

      globalOffset = 0;
      for (let wordIndex = 0; wordIndex < words.length; wordIndex++) {
        const word = words[wordIndex];
        const wordUnits = Array.from(word.units || [], Number);
        for (let local = 0; local < wordUnits.length; local++) {
          const token = wordUnits[local];
          if (token < 34 || token > 36) continue;
          let entry = maddEntries.get(globalOffset + local);
          let cls = entry?.maddClass || null;
          let accepted = Array.isArray(entry?.accepted) ? entry.accepted.map(Number) : [];
          const finalWordStop = wordIndex === words.length - 1 &&
            local === wordUnits.length - 2 &&
            wordUnits[local + 1] >= 2 && wordUnits[local + 1] <= 29;
          if (finalWordStop && (!entry || cls === "fixed2")) {
            cls = "free";
            accepted = [2, 4, 6];
          }
          if (!entry && !finalWordStop) continue;
          if (entry && entry.maddLetter === false && !finalWordStop) continue;
          if (!cls || cls === "consonant_length") continue;

          const unitSpan = spans[globalOffset + local];
          const ratio = (unitSpan.end - unitSpan.start) / medianShort;
          const count = cutCount(ratio, cutsFor(cls));
          if (count === null || !accepted.length) continue;
          const lazimStatus = madd?.cuts?.lazim?.status;
          if (cls === "lazim" && lazimStatus !== "validated") continue;
          checked++;
          if (!accepted.includes(count)) {
            flags.push({
              kind: "madd", cls: "madd", wordIndex, unitIndex: globalOffset + local,
              ratio, count, accepted
            });
          }
        }
        globalOffset += wordUnits.length;
      }
    }

    if (qlValidatedStatus(context.qalqalah) && qalqalahHead?.classes >= 3) {
      const tau = Number(context.qalqalah.preset_tau?.strict ?? context.qalqalah.tau);
      if (Number.isFinite(tau)) {
        for (let i = 0; i < referencePath.units.length; i++) {
          const token = referencePath.units[i];
          if (!QL_QALQALAH.has(token)) continue;
          const next = referencePath.units[i + 1];
          if (QL_VOWELS.has(next)) continue;
          const end = spans[i].end;
          const first = end + 2;
          const lastExclusive = Math.min(end + 14, qalqalahHead.frames);
          if (first >= lastExclusive) continue;
          let sum = 0, count = 0;
          for (let frame = first; frame < lastExclusive; frame++) {
            const at = frame * qalqalahHead.classes;
            sum += Number(qalqalahHead.values[at + 1]) + Number(qalqalahHead.values[at + 2]);
            count++;
          }
          if (!count) continue;
          checked++;
          const probability = sum / count;
          if (probability < tau) {
            flags.push({ kind: "qalqalah", cls: "qalqalah", wordIndex: referencePath.wordIds[i], unitIndex: i, probability });
          }
        }
      }
    }

    if (qlValidatedStatus(context.gemination) && gemHead?.classes >= 2) {
      const tau = Number(context.gemination.preset_tau?.strict ?? context.gemination.tau);
      if (Number.isFinite(tau)) {
        let global = 0;
        for (const word of words) {
          const flagsForWord = Array.isArray(word.flags) ? word.flags : [];
          for (let local = 0; local < (word.units || []).length; local++, global++) {
            if (!flagsForWord[local]?.geminate) continue;
            const span = spans[global];
            const first = span.start, last = Math.min(span.end, gemHead.frames);
            if (first >= last) continue;
            let sum = 0;
            for (let frame = first; frame < last; frame++) {
              sum += Number(gemHead.values[frame * gemHead.classes + 1]);
            }
            checked++;
            const probability = sum / (last - first);
            if (probability < tau) {
              flags.push({ kind: "gemination", cls: "gemination", wordIndex: word.index, unitIndex: global, probability });
            }
          }
        }
      }
    }
    return { flags, checked, available: checked > 0, spans };
  }

  function qlFlagText(flag) {
    const names = {
      vowel_sub: "حركة مختلفة",
      vowel_del: "حركة غير مسموعة",
      vowel_ins: "حركة زائدة",
      short_to_long: "مد أطول من المرجع",
      long_to_short: "مد أقصر من المرجع",
      cons_sub: "حرف مختلف",
      cons_del: "حرف غير مسموع",
      madd: "مقدار المد يحتاج مراجعة",
      qalqalah: "القلقلة تحتاج مراجعة",
      gemination: "الشدة تحتاج مراجعة"
    };
    return names[flag.cls] || "موضع يحتاج مراجعة";
  }

  function qlArabicVerseWords(value) {
    return String(value || "")
      .replace(/[ۖۗۘۙۚۛۜ۞۩۝ۣ۟۠ۡۢۤۥۦۧۨ۩۪ۭ۫۬]/g, " ")
      .replace(/[ـ]/g, "")
      .trim().split(/\s+/).filter(Boolean);
  }

  async function qlBuildJudgement(model, calibration, contextName, reference, referenceWords, heads, verse) {
    const path = qlReferencePath(reference, referenceWords);
    if (!path || !calibration) return { status: "unclear", flags: [], reason: "المرجع أو المعايرة غير متاحين." };
    const contextData = qlGetCalibrationContext(calibration, contextName);
    if (!contextData) return { status: "unclear", flags: [], reason: "سياق معايرة المحرك غير متاح." };

    const logHead = qlReadHead(heads, "log_probs", 38);
    const interHead = qlReadHead(heads, "inter1_log_probs", 38);
    if (!logHead || !interHead) return { status: "unclear", flags: [], reason: "بيانات الصوت غير مكتملة." };

    const siteResult = await qlScoreSiteChecks(model, calibration, contextName, path, heads);
    const timingHead = qlReadHead(heads, "timing_log_probs", 38);
    const gemHead = qlReadHead(heads, "gem", 2);
    const qalqalahHead = qlReadHead(heads, "attr_qalqalah", 3);
    let tajweedResult = { flags: [], checked: 0, available: false };
    if (timingHead && path.words.length) {
      tajweedResult = qlScoreTajweedHeads(
        contextData.context, path, timingHead, gemHead, qalqalahHead
      );
    }

    const flags = [...siteResult.flags, ...tajweedResult.flags];
    const checked = siteResult.checked + tajweedResult.checked;
    if (!siteResult.available && !tajweedResult.available) {
      return { status: "unclear", flags: [], reason: "لا توجد فحوص معتمدة متاحة لهذا الإصدار." };
    }

    const verseWords = qlArabicVerseWords(verse?.text);
    for (const flag of flags) {
      const wordIndex = Number(flag.wordIndex);
      flag.wordText = Number.isInteger(wordIndex) ? (verseWords[wordIndex] || "") : "";
      flag.description = qlFlagText(flag);
    }
    flags.sort((a, b) => Number(a.wordIndex) - Number(b.wordIndex));
    // The learner's rule: up to two detected mistakes still count as correct.
    // Three or more detected mistakes make the ayah "mixed".
    return {
      status: flags.length > 2 ? "mixed" : "correct",
      flags,
      mistakeCount: flags.length,
      checked,
      context: contextName,
      calibrationSha256: calibration.sha256 || null,
      referenceWords: path.words.length
    };
  }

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

      const { client, model } = await window.dalilQuranLab.ensureReady();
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

      let referenceWords = null;
      if (typeof model.reference.words === "function") {
        try {
          referenceWords = await model.reference.words(surahNumber, ayahNumber);
        } catch (_) { referenceWords = null; }
      }

      const calibration = model.calibration || null;
      let contextName = model.defaultContext || model.contexts?.[0] || "";
      try {
        const diagnosis = await client.diagnose();
        if (diagnosis?.context && Array.from(model.contexts || []).includes(diagnosis.context)) {
          contextName = diagnosis.context;
        }
      } catch (_) {}
      if (!contextName) throw new Error("تعذر تحديد سياق معايرة محرك التسميع.");
      if (!isCurrent()) return;

      const currentPrompt = qlAyahPrompt(appSession.index + 1, appSession.verses.length);
      if (typeof setMushafMemorizeDockStatus === "function") {
        setMushafMemorizeDockStatus(currentPrompt + " الآن. الميكروفون يستمع، اقرأ من بداية الآية.");
      }
      if (typeof setMushafRecitationHeard === "function") {
        setMushafRecitationHeard("🎙️ " + currentPrompt, "");
      }

      const take = await model.listen({
        context: contextName,
        endOnSilenceMs: 1500,
        // Strict calibration is measured against the CPU engine. Accelerated
        // backends can shift the CTC heads enough to create false site flags.
        backend: "cpu",
        heads: ["log_probs", "inter1_log_probs", "timing_log_probs", "gem", "attr_qalqalah"]
      });
      activeTake = take;
      let finalDecoded = null;
      let chunksSeen = 0;
      let speechChunks = 0;

      for await (const chunk of take.chunks) {
        if (!isCurrent()) break;
        chunksSeen++;
        if (chunk && chunk.speech === true) speechChunks++;
        if (chunk && chunk.decoded) {
          finalDecoded = chunk.decoded;
          if (typeof setMushafRecitationHeard === "function") {
            setMushafRecitationHeard("🎙️ " + currentPrompt, "");
          }
        }
      }

      let wholeTakeHeads = null;
      let finishError = null;
      if (isCurrent() && take && typeof take.finish === "function") {
        try { wholeTakeHeads = await take.finish(); }
        catch (error) { finishError = error; }
      }
      if (!isCurrent()) return;

      let judgement = {
        status: "unclear", flags: [],
        reason: finishError
          ? "تعذر إنهاء تحليل الصوت."
          : speechChunks === 0
            ? "لم نلتقط صوت تلاوة واضحًا."
            : "تعذر إكمال التحكيم."
      };
      if (!finishError && wholeTakeHeads && calibration && speechChunks > 0) {
        try {
          judgement = await qlBuildJudgement(
            model, calibration, contextName, reference, referenceWords, wholeTakeHeads, verse
          );
        } catch (judgeError) {
          judgement = {
            status: "unclear", flags: [],
            reason: judgeError?.message || "تعذر إكمال التحكيم."
          };
        }
      }

      if (judgement.status === "correct" || judgement.status === "mixed") {
        const rules = [...new Set(judgement.flags.map(flag => flag.cls).filter(Boolean))];
        try {
          take.reportRecited(surahNumber, ayahNumber, ayahNumber, {
            outcome: {
              correct: judgement.status === "correct",
              ...(judgement.status === "mixed" ? { mistakes: Math.max(1, judgement.flags.length), rules } : {})
            }
          });
        } catch (_) {}
      }

      const decodedTake = wholeTakeHeads && typeof wholeTakeHeads.decoded === "function"
        ? wholeTakeHeads.decoded() : finalDecoded;
      appSession.lastQuranLabTake = {
        surahNumber,
        ayahNumber,
        context: contextName,
        chunksSeen,
        speechChunks,
        tokenCount: Array.isArray(decodedTake?.tokens) ? decodedTake.tokens.length : 0,
        referenceLoaded: true,
        referenceWordCount: Array.isArray(referenceWords) ? referenceWords.length : 0,
        calibrationAvailable: !!calibration,
        calibrationSha256: calibration?.sha256 || null,
        headsAvailable: !!wholeTakeHeads,
        judgement,
        completedAt: Date.now()
      };

      const arabicNumber = value => Number(value || 0).toLocaleString("ar-EG");
      let heardMessage = "";
      if (finishError || !chunksSeen || judgement.status === "unclear") {
        heardMessage = "غير واضح — " + (
          finishError ? "تعذر إكمال تحليل الصوت."
          : (!chunksSeen || speechChunks === 0) ? "لم نلتقط صوت تلاوة واضحًا."
          : judgement.reason || "أعد التسميع وحاول مرة أخرى."
        );
      } else if (judgement.status === "correct") {
        heardMessage = judgement.flags.length
          ? "صح ✅ — تم احتساب " + arabicNumber(judgement.flags.length) + " خلط داخل الحد المسموح (حتى خطأين)."
          : "صح ✅ — لم يظهر خلط مؤكد في الفحوص المعتمدة.";
      } else {
        const firstFlags = judgement.flags.slice(0, 3);
        const pieces = firstFlags.map(flag => {
          const word = flag.wordText
            ? "«" + flag.wordText + "»"
            : "الكلمة " + arabicNumber(Number(flag.wordIndex) + 1);
          return word + ": " + flag.description;
        });
        heardMessage = "فيه خلط — " + pieces.join("، ");
        if (judgement.flags.length > firstFlags.length) {
          heardMessage += "، ومواضع أخرى: " + arabicNumber(judgement.flags.length - firstFlags.length);
        }
      }

      if (typeof setMushafRecitationHeard === "function") {
        setMushafRecitationHeard(heardMessage, judgement.status === "mixed" ? "error" :
          judgement.status === "correct" ? "good" : "");
      }
      const completedGlobalAyah = Number(verse.number || 0);
      if (judgement.status !== "unclear" && completedGlobalAyah) {
        if (typeof setMushafRecitationVerseVisual === "function") {
          setMushafRecitationVerseVisual(
            completedGlobalAyah,
            judgement.status === "correct" ? "correct" : "wrong"
          );
        }
        const completedPage = Number(mushafPageByAyah.get(completedGlobalAyah) || mushafCurrentPage);
        if (completedPage === Number(mushafCurrentPage) && typeof setMushafAyahHighlight === "function") {
          setMushafAyahHighlight(completedGlobalAyah, "heard");
        }
      }
      const nextIndex = appSession.index + 1;
      const hasNextAyah = judgement.status !== "unclear" &&
        nextIndex < appSession.verses.length;
      if (hasNextAyah) {
        appSession.index = nextIndex;
        appSession.wordIndex = 0;
        appSession.expectedWords = null;
        appSession.expectedRawWords = null;
        appSession.partialText = "";
        appSession.processing = false;
        appSession.tashkeelDetected = false;
        appSession.mistakes = 0;

        const nextVerse = appSession.verses[nextIndex];
        const nextGlobalAyah = Number(nextVerse?.number || 0);
        const nextPage = Number(mushafPageByAyah.get(nextGlobalAyah) || mushafCurrentPage);
        if (activeTake === take) activeTake = null;
        if (nextPage && nextPage !== mushafCurrentPage) {
          await loadMushafSpread(nextPage, true);
        }
        if (!isCurrent()) return;
        if (nextGlobalAyah) {
          mushafSelectedAyah = nextGlobalAyah;
          mushafSelectedPage = nextPage || mushafCurrentPage;
          setMushafAyahHighlight(nextGlobalAyah, "selected");
          refreshMushafRecitationVerseVisuals();
        }
        const completedCount = nextIndex;
        const selectedTotal = appSession.verses.length;
        const nextPrompt = qlAyahPrompt(completedCount + 1, selectedTotal);
        setMushafRecitationHeard(
          heardMessage + " — " + nextPrompt + " بعد لحظات",
          judgement.status === "mixed" ? "error" :
            judgement.status === "correct" ? "good" : ""
        );
        if (typeof setMushafMemorizeDockStatus === "function") {
          setMushafMemorizeDockStatus(
            nextPrompt + " الآن. تم تحديدها في المصحف وسيبدأ الاستماع تلقائيًا — اقرأ من بدايتها."
          );
        }
        window.setTimeout(() => {
          if (!isCurrent() || !appSession.active || getAppSession() !== appSession) return;
          window.startMushafRecitationRecognition();
        }, 2000);
      } else if (typeof setMushafMemorizeDockStatus === "function") {
        setMushafMemorizeDockStatus(
          judgement.status === "unclear"
            ? "لم يصدر حكم. " + (judgement.reason || "أعد التسميع.")
            : "انتهى التحكيم الآلي. راجع النتيجة، فهي مساعدة وليست بديلًا عن المعلّم المتقن."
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
    const pendingTake = activeTake;
    activeTake = null;
    if (pendingTake && typeof pendingTake.cancel === "function") {
      try {
        const cancelled = pendingTake.cancel();
        if (cancelled && typeof cancelled.catch === "function") cancelled.catch(() => {});
      } catch (_) {}
    }
    if (typeof arabicStop === "function") return arabicStop.apply(this, arguments);
  };
})();
