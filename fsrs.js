(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.KaoyanFSRS = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  var FSRS_W = [
    0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194,
    0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629,
    1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542
  ];
  var DECAY = -FSRS_W[20];
  var FACTOR = Math.exp(Math.log(0.9) / DECAY) - 1;
  var TARGET_RETENTION = 0.90;
  var S_MIN = 0.01;
  var S_MAX = 36500;
  var DAY_MS = 86400000;
  var TEN_MIN_MS = 600000;
  var GRADES = { AGAIN: 1, HARD: 2, GOOD: 3 };

  function clamp(val, min, max) {
    return val < min ? min : (val > max ? max : val);
  }

  function normalizeGrade(grade) {
    var g = Math.round(Number(grade));
    if (g === 1 || g === 2 || g === 3) return g;
    return g < 1 ? 1 : 3;
  }

  function normalizeRetention(retention) {
    return (typeof retention === 'number' && Number.isFinite(retention) && retention > 0.5 && retention < 0.999)
      ? retention
      : TARGET_RETENTION;
  }

  function recallProb(elapsedDays, s) {
    var dt = Math.max(0, Number(elapsedDays) || 0);
    var stab = Math.max(S_MIN, Number(s) || S_MIN);
    return Math.pow(1 + (FACTOR * dt) / stab, DECAY);
  }

  function initD(grade) {
    return clamp(FSRS_W[4] - Math.exp((grade - 1) * FSRS_W[5]) + 1, 1, 10);
  }

  var INIT_D_4 = initD(4);

  function nextD(d, grade) {
    var delta = -FSRS_W[6] * (grade - 3);
    var raw = d + (delta * (10 - d)) / 9;
    return clamp(FSRS_W[7] * INIT_D_4 + (1 - FSRS_W[7]) * raw, 1, 10);
  }

  function recallS(d, s, r, grade) {
    var hardPenalty = grade === 2 ? FSRS_W[15] : 1;
    var easyBonus = grade === 4 ? FSRS_W[16] : 1;
    var sNext = s * (
      1 +
      Math.exp(FSRS_W[8]) *
      (11 - d) *
      Math.pow(s, -FSRS_W[9]) *
      (Math.exp(FSRS_W[10] * (1 - r)) - 1) *
      hardPenalty *
      easyBonus
    );
    return clamp(sNext, S_MIN, S_MAX);
  }

  function forgetS(d, s, r) {
    var sNext = FSRS_W[11] * Math.pow(d, -FSRS_W[12]) * (Math.pow(s + 1, FSRS_W[13]) - 1) * Math.exp(FSRS_W[14] * (1 - r));
    return clamp(Math.min(sNext, s), S_MIN, S_MAX);
  }

  function sameDayS(s, grade) {
    var sNext = s * Math.exp(FSRS_W[17] * (grade - 3 + FSRS_W[18])) * Math.pow(s, -FSRS_W[19]);
    return clamp(sNext, S_MIN, S_MAX);
  }

  function intervalFromS(s, retention) {
    var ret = normalizeRetention(retention);
    var raw = (s / FACTOR) * (Math.pow(ret, 1 / DECAY) - 1);
    return clamp(Math.round(raw), 1, S_MAX);
  }

  function stepRaw(cardState, grade, nowMs, retention) {
    var now = (typeof nowMs === 'number' && Number.isFinite(nowMs)) ? nowMs : Date.now();
    var ret = normalizeRetention(retention);
    var g = normalizeGrade(grade);
    var isNew = !cardState || !cardState.state || cardState.state === 'new';

    if (isNew) {
      var sNew = clamp(FSRS_W[g - 1], S_MIN, 100);
      var dNew = initD(g);
      if (g === 1) {
        return {
          state: 'relearning',
          s: sNew,
          d: dNew,
          due: now + TEN_MIN_MS,
          last: now,
          interval: 0,
          reps: 1,
          lapses: 1
        };
      }
      var ivNew = intervalFromS(sNew, ret);
      return {
        state: 'review',
        s: sNew,
        d: dNew,
        due: now + ivNew * DAY_MS,
        last: now,
        interval: ivNew,
        reps: 1,
        lapses: 0
      };
    }

    var last = (typeof cardState.last === 'number' && Number.isFinite(cardState.last)) ? cardState.last : now;
    var elapsedDays = Math.max(0, (now - last) / DAY_MS);
    var s0 = clamp(Number(cardState.s) || FSRS_W[0], S_MIN, S_MAX);
    var d0 = clamp(Number(cardState.d) || 5.0, 1, 10);
    var reps = (Number(cardState.reps) || 0) + 1;
    var lapses = Number(cardState.lapses) || 0;
    var r = recallProb(elapsedDays, s0);
    var dNext = nextD(d0, g);

    if (g === 1) {
      var sForget = forgetS(d0, s0, r);
      return {
        state: 'relearning',
        s: sForget,
        d: dNext,
        due: now + TEN_MIN_MS,
        last: now,
        interval: 0,
        reps: reps,
        lapses: lapses + 1
      };
    }

    var sNext = elapsedDays < 1 ? sameDayS(s0, g) : recallS(d0, s0, r, g);
    var iv = intervalFromS(sNext, ret);
    return {
      state: 'review',
      s: sNext,
      d: dNext,
      due: now + iv * DAY_MS,
      last: now,
      interval: iv,
      reps: reps,
      lapses: lapses
    };
  }

  function next(cardState, grade, nowMs, retention) {
    var now = (typeof nowMs === 'number' && Number.isFinite(nowMs)) ? nowMs : Date.now();
    var g = normalizeGrade(grade);
    var res = stepRaw(cardState, g, now, retention);
    if (g === 2) {
      var goodRes = stepRaw(cardState, 3, now, retention);
      if (res.interval > goodRes.interval) {
        res.interval = goodRes.interval;
        res.due = now + res.interval * DAY_MS;
      }
    }
    return res;
  }

  function preview3(cardState, nowMs, retention) {
    var now = (typeof nowMs === 'number' && Number.isFinite(nowMs)) ? nowMs : Date.now();
    var r1 = stepRaw(cardState, 1, now, retention);
    var r2 = stepRaw(cardState, 2, now, retention);
    var r3 = stepRaw(cardState, 3, now, retention);
    if (r2.interval > r3.interval) {
      r2.interval = r3.interval;
      r2.due = now + r2.interval * DAY_MS;
    }
    return { 1: r1, 2: r2, 3: r3 };
  }

  function endOfLocalDay(nowMs) {
    var now = (typeof nowMs === 'number' && Number.isFinite(nowMs)) ? nowMs : Date.now();
    var dt = new Date(now);
    dt.setHours(23, 59, 59, 999);
    return dt.getTime();
  }

  function isDueToday(cardState, nowMs) {
    if (!cardState || !cardState.state || cardState.state === 'new' || cardState.state === 'relearning') {
      return true;
    }
    var due = Number(cardState.due);
    if (!Number.isFinite(due)) return true;
    return due <= endOfLocalDay(nowMs);
  }

  function migrateLegacy(kind, value, nowMs) {
    var now = (typeof nowMs === 'number' && Number.isFinite(nowMs)) ? nowMs : Date.now();
    if (kind === 'quest') {
      if (value === 'forgot') {
        return {
          state: 'relearning',
          s: FSRS_W[0],
          d: 7.0,
          due: now,
          last: now,
          interval: 0,
          reps: 1,
          lapses: 1
        };
      }
      if (value === 'fuzzy') {
        return {
          state: 'review',
          s: FSRS_W[1],
          d: 6.0,
          due: now,
          last: now,
          interval: 1,
          reps: 1,
          lapses: 0
        };
      }
      if (value === 'known') {
        return {
          state: 'review',
          s: 7.0,
          d: 4.5,
          due: now + 7 * DAY_MS,
          last: now,
          interval: 7,
          reps: 1,
          lapses: 0
        };
      }
      return null;
    }

    if (kind === 'handbook') {
      var num = Number(value);
      if (num === 1) {
        return {
          state: 'review',
          s: FSRS_W[1],
          d: 6.0,
          due: now,
          last: now,
          interval: 1,
          reps: 1,
          lapses: 0
        };
      }
      if (num === 2) {
        return {
          state: 'review',
          s: 7.0,
          d: 4.5,
          due: now + 7 * DAY_MS,
          last: now,
          interval: 7,
          reps: 1,
          lapses: 0
        };
      }
      return null;
    }

    return null;
  }

  function formatInterval(msOrDays, state) {
    var val = msOrDays;
    var st = state;
    if (val && typeof val === 'object') {
      st = val.state || st;
      val = typeof val.interval === 'number' ? val.interval : 0;
    }
    var n = Number(val);
    if (!Number.isFinite(n)) n = 0;

    if (st === 'relearning') {
      if (n >= 60000 && n < DAY_MS) {
        return Math.max(1, Math.round(n / 60000)) + '分钟';
      }
      if (n <= 0) return '10分钟';
    }

    var days = n;
    if (n > S_MAX) {
      if (n < 60000) return '1分钟';
      if (n < 3600000) return Math.max(1, Math.round(n / 60000)) + '分钟';
      if (n < DAY_MS) return Math.max(1, Math.round(n / 3600000)) + '小时';
      days = Math.round(n / DAY_MS);
    }

    if (days <= 0) return '10分钟';
    if (days < 30) return Math.round(days) + '天';
    if (days < 365) return Math.max(1, Math.round(days / 30)) + '个月';
    return (days / 365).toFixed(1).replace(/\.0$/, '') + '年';
  }

  return {
    FSRS_W: FSRS_W,
    DECAY: DECAY,
    FACTOR: FACTOR,
    TARGET_RETENTION: TARGET_RETENTION,
    S_MIN: S_MIN,
    S_MAX: S_MAX,
    DAY_MS: DAY_MS,
    TEN_MIN_MS: TEN_MIN_MS,
    GRADES: GRADES,
    recallProb: recallProb,
    next: next,
    preview3: preview3,
    endOfLocalDay: endOfLocalDay,
    isDueToday: isDueToday,
    migrateLegacy: migrateLegacy,
    formatInterval: formatInterval
  };
});
