(function () {
  'use strict';

  var KEYS = {
    reviews: 'kaoyan_e1_reviews_v1',
    wordbook: 'kaoyan_e1_wordbook_v1',
    p58: 'kaoyan_e1_p58_v1',
    attempts: 'kaoyan_e1_attempts_v1',
    mistakes: 'kaoyan_e1_mistakes_v1',
    drafts: 'kaoyan_e1_drafts_v1',
    prefs: 'kaoyan_e1_prefs_v1',
    summary: 'kaoyan_e1_summary_v1',
  };

  var S = window.KaoyanShared;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return S ? S.escapeHtml(s) : String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  };
  var todayStr = function () { return S ? S.todayIso() : new Date().toISOString().slice(0, 10); };
  var plusDays = function (d) { return S ? S.addDaysIso(todayStr(), d) : todayStr(); };

  var isLocalCoachServer = (function () {
    try {
      return location.protocol.startsWith('http') && (location.hostname === '127.0.0.1' || location.hostname === 'localhost');
    } catch (_) {
      return false;
    }
  })();

  var MARKER_RE = /\b(however|although|though|while|whereas|nevertheless|nonetheless|therefore|thus|hence|consequently|instead|unless|whether|because|since|despite|regardless|yet|but|rather than|in fact|for example|for instance|not only|more importantly|which|that|who|whom|whose|where|when)\b/gi;

  var scriptPromises = {};
  function loadScriptOnce(src) {
    if (scriptPromises[src]) return scriptPromises[src];
    scriptPromises[src] = new Promise(function (resolve, reject) {
      var el = document.createElement('script');
      el.src = src;
      el.async = true;
      el.onload = function () { resolve(); };
      el.onerror = function () {
        delete scriptPromises[src];
        reject(new Error('加载失败：' + src));
      };
      document.head.appendChild(el);
    });
    return scriptPromises[src];
  }

  function readJson(key, fb) {
    if (S) return S.storage.getJson(key, fb);
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fb;
    } catch (_) {
      return fb;
    }
  }
  function writeJson(key, val) {
    if (S) S.storage.setJson(key, val);
    else try { localStorage.setItem(key, JSON.stringify(val)); } catch (_) {}
  }

  function getPostOrigin() {
    try { return location.protocol === 'file:' ? '*' : location.origin; } catch (_) { return '*'; }
  }

  var toastTimer = null;
  function toast(msg) {
    var el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 2400);
  }

  // Theme sync
  function applyTheme(theme) {
    var norm = (theme === 'carbon-dark' || theme === 'dark-glass') ? 'carbon-dark' : 'warm-paper';
    if (norm === 'carbon-dark') document.documentElement.setAttribute('data-theme', 'carbon-dark');
    else document.documentElement.removeAttribute('data-theme');
    var m = $('e1ThemeMeta');
    if (m) m.setAttribute('content', norm === 'carbon-dark' ? '#0d0e11' : '#f7f7f5');
  }

  // Runtime state & indexes
  var meta = window.KAOYAN_E1_META || { mantras: [], writingPrompts: [], writingSnippets: {}, clichePatterns: [], commonTypos: {}, auditSummary: {}, examYears: [] };
  var p58List = window.KAOYAN_E1_P58 || [];
  var polyList = [];
  var phrasesList = [];
  var vocabList = [];
  var vocabMap = null;
  var polyMap = null;
  var phraseByVerb = null;
  var examsCache = {}; // year -> exam object

  var state = {
    tab: 'vocab',
    vocabDeck: 'polysemy',
    vocabCards: [],
    vocabIdx: 0,
    vocabFlipped: false,
    p58Current: null,
    p58AllZh: false,
    examsInited: false,
    examYear: 2020,
    examCurrentData: null,
    examCurrentGroup: null,
    examSelections: {},
    examTimerSec: 18 * 60,
    examElapsedSec: 0,
    examTimerRef: null,
    writingInited: false,
    writingYear: 2027,
    writingPart: 'part_b',
    lastLookupCtx: { word: '', sentence: '', source: '' },
  };

  function buildPolyIndexes() {
    if (!window.KAOYAN_E1_POLY || polyMap) return;
    polyList = window.KAOYAN_E1_POLY.polysemy || [];
    phrasesList = window.KAOYAN_E1_POLY.phrases || [];
    polyMap = Object.create(null);
    polyList.forEach(function (it) {
      var w = String(it.word || '').toLowerCase();
      if (!w) return;
      if (!polyMap[w]) polyMap[w] = [];
      polyMap[w].push(it);
    });
    phraseByVerb = Object.create(null);
    phrasesList.forEach(function (it) {
      var v = String(it.verb || '').toLowerCase();
      if (!v) return;
      if (!phraseByVerb[v]) phraseByVerb[v] = [];
      phraseByVerb[v].push(it);
    });
  }

  function buildVocabIndex() {
    if (!window.KAOYAN_E1_VOCAB || vocabMap) return;
    vocabList = window.KAOYAN_E1_VOCAB;
    vocabMap = Object.create(null);
    vocabList.forEach(function (it) {
      var w = String(it.word || '').toLowerCase();
      if (w && !vocabMap[w]) vocabMap[w] = it;
    });
  }

  function ensurePoly() {
    if (window.KAOYAN_E1_POLY) { buildPolyIndexes(); return Promise.resolve(); }
    return loadScriptOnce('./data-poly.js').then(buildPolyIndexes);
  }
  function ensureVocab() {
    if (window.KAOYAN_E1_VOCAB) { buildVocabIndex(); return Promise.resolve(); }
    return loadScriptOnce('./data-vocab.js').then(buildVocabIndex);
  }
  function ensureExamChunk(chunk) {
    var src = chunk === 'a' ? './data-exams-a.js' : './data-exams-b.js';
    var globalName = chunk === 'a' ? 'KAOYAN_E1_EXAMS_A' : 'KAOYAN_E1_EXAMS_B';
    if (window[globalName]) return Promise.resolve(window[globalName]);
    return loadScriptOnce(src).then(function () {
      var arr = window[globalName] || [];
      arr.forEach(function (e) { examsCache[Number(e.year)] = e; });
      return arr;
    });
  }

  // Summary emitter for parent cockpit radar & weekly review
  function computeSummary() {
    var t = todayStr();
    var revs = readJson(KEYS.reviews, {});
    var wb = readJson(KEYS.wordbook, []);
    var p58 = readJson(KEYS.p58, {});
    var mistakes = readJson(KEYS.mistakes, {});
    var reviewedToday = 0;
    var slainVocab = 0;
    Object.keys(revs).forEach(function (k) {
      var r = revs[k];
      if (!r) return;
      if (r.last_review === t) reviewedToday++;
      if (r.status === 'slain') slainVocab++;
    });
    var p58Done = Object.keys(p58).filter(function (k) { return p58[k] && p58[k].completed_at; }).length;
    var pendingMistakes = 0;
    var dueMistakes = 0;
    var slainMistakes = 0;
    Object.keys(mistakes).forEach(function (k) {
      var m = mistakes[k];
      if (!m) return;
      if (m.status === '已斩') slainMistakes++;
      else {
        pendingMistakes++;
        if (!m.next_redo || m.next_redo <= t) dueMistakes++;
      }
    });
    var sum = {
      p58Done: p58Done,
      p58Total: p58List.length || 58,
      reviewedToday: reviewedToday,
      slainVocab: slainVocab,
      wordbookCount: Array.isArray(wb) ? wb.length : 0,
      dueMistakes: dueMistakes,
      pendingMistakes: pendingMistakes,
      slainMistakes: slainMistakes,
      updatedAt: Date.now(),
    };
    writeJson(KEYS.summary, sum);
    return sum;
  }

  function emitSummary() {
    var s = computeSummary();
    $('pill-vocab').textContent = String(s.reviewedToday);
    $('pill-p58').textContent = s.p58Done + '/' + s.p58Total;
    $('pill-mistakes').textContent = String(s.dueMistakes);
    $('revenge-tab-cnt').textContent = String(s.pendingMistakes);
    $('stat-rev-today').textContent = String(s.reviewedToday);
    $('stat-slain').textContent = String(s.slainVocab);
    $('stat-wb').textContent = String(s.wordbookCount);
    $('p58-mobile-badge').textContent = s.p58Done + '/' + s.p58Total;

    var hongbaoEnd = new Date(2027, 0, 14);
    var nowParts = todayStr().split('-').map(Number);
    var nowDt = new Date(nowParts[0], nowParts[1] - 1, nowParts[2]);
    var diffHb = Math.max(0, Math.round((hongbaoEnd - nowDt) / 86400000));
    $('stat-hongbao').textContent = String(diffHb);

    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage(Object.assign({ type: 'KAOYAN_E1_SUMMARY' }, s), getPostOrigin());
      } catch (_) {}
    }
  }

  // Stemming & local word lookup (1:1 port from server.py)
  function stemCandidates(word) {
    var w = String(word || '').replace(/[^a-zA-Z'-]/g, '').toLowerCase().replace(/^['-]+|['-]+$/g, '');
    if (!w) return [];
    var cands = [w];
    var sufs = ['ation', 'ition', 'ment', 'ness', 'ity', 'ies', 'es', 's', 'ied', 'ed', 'ing', 'er', 'est', 'ly'];
    sufs.forEach(function (suf) {
      if (w.length > suf.length + 2 && w.slice(-suf.length) === suf) {
        var base = w.slice(0, -suf.length);
        if (suf === 'ies' || suf === 'ied') cands.push(base + 'y');
        if (suf === 'ation') cands.push(base + 'ate');
        cands.push(base);
        cands.push(base + 'e');
        if (base.length >= 3 && base[base.length - 1] === base[base.length - 2]) {
          cands.push(base.slice(0, -1));
        }
      }
    });
    var seen = Object.create(null);
    return cands.filter(function (c) {
      if (!c || seen[c]) return false;
      seen[c] = true;
      return true;
    });
  }

  function lookupWord(rawWord) {
    var cands = stemCandidates(rawWord);
    var coreHit = null;
    var polyHits = [];
    var phraseHits = [];
    var matchedBase = cands[0] || String(rawWord || '').toLowerCase();
    cands.forEach(function (c) {
      if (!coreHit && vocabMap && vocabMap[c]) {
        coreHit = vocabMap[c];
        matchedBase = c;
      }
      if (polyMap && polyMap[c]) {
        polyMap[c].forEach(function (p) {
          if (polyHits.indexOf(p) === -1) polyHits.push(p);
        });
      }
      if (phraseByVerb && phraseByVerb[c]) {
        phraseByVerb[c].slice(0, 6).forEach(function (ph) {
          if (phraseHits.indexOf(ph) === -1) phraseHits.push(ph);
        });
      }
    });
    return {
      query: rawWord,
      base: matchedBase,
      found: Boolean(coreHit || polyHits.length || phraseHits.length),
      core: coreHit,
      polysemy: polyHits,
      phrases: phraseHits.slice(0, 8),
    };
  }

  function tokenizeParagraphHTML(text, highlightMarkers) {
    var parts = String(text || '').split(/([A-Za-z]+(?:'[A-Za-z]+)?)/);
    return parts.map(function (p, idx) {
      if (idx % 2 === 1) {
        MARKER_RE.lastIndex = 0;
        var isMarker = highlightMarkers && MARKER_RE.test(p);
        return '<span class="w-tok' + (isMarker ? ' w-marker' : '') + '" data-w="' + esc(p) + '">' + esc(p) + '</span>';
      }
      return esc(p);
    }).join('');
  }

  function openWordLookup(word, contextSentence, sourceLabel) {
    state.lastLookupCtx = { word: word, sentence: contextSentence || '', source: sourceLabel || '' };
    $('lookup-drawer').classList.remove('hidden');
    $('lk-word').textContent = word;
    $('lk-ipa').textContent = '查询本地核验词库中…';
    $('lk-body').innerHTML = '';

    Promise.all([ensureVocab(), ensurePoly()]).then(function () {
      var lk = lookupWord(word);
      if (!lk.found) {
        $('lk-ipa').textContent = '核心库未直接收录（可能是专有名词或衍生词）';
        $('lk-body').innerHTML = '<div class="muted">所在句：' + esc((contextSentence || '').slice(0, 180)) + '</div>';
        return;
      }
      $('lk-word').textContent = lk.core ? lk.core.word : lk.base;
      $('lk-ipa').textContent = lk.core ? ((lk.core.ipa || '') + ' · ' + (lk.core.cefr || '大纲') + ' · 词频 ' + lk.core.freq) : '熟词生义 / 搭配词条';
      var html = '';
      if (lk.core) {
        html += '<div><b>大纲释义：</b>' + esc(lk.core.def) + '</div>';
        if (lk.core.sentence) {
          html += '<div class="log-row"><b>' + esc(lk.core.sentence_src || '') + '</b><br>' + esc(lk.core.sentence) + '</div>';
        }
      }
      if (lk.polysemy.length) {
        html += lk.polysemy.map(function (p) {
          return '<div class="poly-alert"><b>⚠️ 熟词生义预警</b><br>熟义：' + esc(p.familiar) + ' → <b>生义：' + esc(p.exam_meaning) + '</b>（英一 ' + p.eng1_hits + ' 次）</div>';
        }).join('');
      }
      if (lk.phrases.length) {
        html += '<div><b>高频动介搭配：</b><br>' + lk.phrases.slice(0, 4).map(function (ph) {
          return '• <b>' + esc(ph.phrase) + '</b>：' + esc(ph.def_zh || ph.meaning);
        }).join('<br>') + '</div>';
      }
      $('lk-body').innerHTML = html;
    }).catch(function (err) {
      $('lk-ipa').textContent = '词库加载失败：' + (err.message || err);
    });
  }

  $('lk-close').onclick = function () { $('lookup-drawer').classList.add('hidden'); };
  $('lk-add-btn').onclick = function () {
    var ctx = state.lastLookupCtx;
    if (!ctx.word) return;
    var lk = lookupWord(ctx.word);
    var base = lk.base || ctx.word.toLowerCase();
    var meaning = (lk.core && lk.core.def) || '';
    var polyNote = lk.polysemy.slice(0, 2).map(function (p) {
      return p.familiar + ' → 【生义】' + p.exam_meaning;
    }).join('；');
    var wb = readJson(KEYS.wordbook, []);
    var idx = wb.findIndex(function (x) { return String(x.word || '').toLowerCase() === base.toLowerCase(); });
    var entry = {
      word: base,
      context_sentence: ctx.sentence,
      source_label: ctx.source,
      meaning: meaning,
      polysemy_note: polyNote,
      added_at: new Date().toISOString().slice(0, 19),
      status: 'learning',
    };
    if (idx >= 0) wb[idx] = entry;
    else wb.unshift(entry);
    writeJson(KEYS.wordbook, wb);
    emitSummary();
    toast('已加入生词本：' + base);
    if (state.vocabDeck === 'wordbook') renderWordbookTable();
  };

  function bindWordClicks(container, sourceLabel) {
    container.querySelectorAll('.w-tok').forEach(function (el) {
      el.onclick = function (e) {
        e.stopPropagation();
        var para = el.closest('.para-block');
        var raw = para ? (para.getAttribute('data-raw') || '') : '';
        openWordLookup(el.getAttribute('data-w'), raw.slice(0, 260), sourceLabel);
      };
    });
  }

  // ===================== 1. VOCAB =====================
  function renderMantras() {
    var grid = $('mantra-grid');
    if (!grid) return;
    grid.innerHTML = (meta.mantras || []).map(function (m) {
      return '<div class="mantra-card">' +
        '<div style="display:flex;justify-content:space-between;gap:6px;align-items:center;">' +
        '<span class="tag accent">' + esc(m.module) + '</span><span class="muted">' + esc(m.title) + '</span></div>' +
        '<div class="mantra-rhyme">' + esc(m.mantra) + '</div>' +
        '<div class="mantra-action">' + esc(m.action) + '</div>' +
        '<div class="mantra-detail hidden">' +
        '<div><b>适用：</b>' + esc(m.condition) + '</div>' +
        '<div><b>反例：</b>' + esc(m.boundary) + '</div>' +
        '<div><b>出处：</b>' + esc(m.source) + '</div>' +
        '</div></div>';
    }).join('');
    grid.querySelectorAll('.mantra-card').forEach(function (c) {
      c.onclick = function () { c.querySelector('.mantra-detail').classList.toggle('hidden'); };
    });
  }

  function loadVocabSession() {
    var deck = state.vocabDeck;
    var hideBasic = $('flt-hide-basic').checked;
    var onlyHard = $('flt-only-hard').checked;
    var onlyEng1 = $('flt-only-eng1').checked;
    var t = todayStr();
    var revs = readJson(KEYS.reviews, {});

    $('wordbook-table-card').classList.toggle('hidden', deck !== 'wordbook');

    if (deck === 'wordbook') {
      var wb = readJson(KEYS.wordbook, []);
      var activeWb = wb.filter(function (r) { return r.status !== 'slain'; });
      state.vocabCards = activeWb.map(function (r) {
        return {
          id: 'wb:' + String(r.word || '').toLowerCase(),
          category: 'wordbook',
          headword: r.word,
          ipa: '',
          badge: r.source_label || '真题点词',
          familiar: '',
          meaning: r.meaning || '（点击查词时暂未匹配大纲）',
          extra: r.polysemy_note || '',
          sentence: r.context_sentence || '',
          sentence_cn: '',
          sentence_src: r.source_label || '',
        };
      });
      state.vocabIdx = 0;
      $('vocab-pool-info').textContent = '生词本待学：' + state.vocabCards.length + ' 条';
      renderWordbookTable();
      renderFlashcard();
      return;
    }

    var loader = deck === 'core' ? ensureVocab() : ensurePoly();
    $('vocab-pool-info').textContent = '载入词库中…';
    loader.then(function () {
      var cards = [];
      var totalAvail = 0;
      if (deck === 'core') {
        var pool = vocabList.filter(function (x) {
          if (hideBasic && !(x.is_beyond_ks3000 || x.nawl || x.c1c2)) return false;
          if (onlyEng1 && !x.is_eng1_src) return false;
          return true;
        });
        var elig = [];
        pool.forEach(function (x) {
          var rv = revs[x.id];
          if (rv && rv.status === 'slain') return;
          if (rv && rv.next_due > t) return;
          elig.push([rv ? 0 : 1, x.rank || 99999, x]);
        });
        elig.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
        totalAvail = elig.length;
        cards = elig.slice(0, 25).map(function (item) {
          var x = item[2];
          var tag = x.is_eng1_src ? '英一例句' : (x.is_beyond_ks3000 ? '超课标3000' : '核心高频');
          return {
            id: x.id,
            category: 'core',
            headword: x.word,
            ipa: x.ipa || '',
            badge: tag + ' · ' + (x.cefr || '大纲') + ' · 词频' + x.freq,
            familiar: '',
            meaning: x.def,
            extra: '词性：' + (x.pos_cat || '') + (x.nawl ? ' · 学术词(NAWL)' : ''),
            sentence: x.sentence || '',
            sentence_cn: x.sentence_cn || '',
            sentence_src: x.sentence_src || '',
          };
        });
      } else if (deck === 'polysemy') {
        var pPool = polyList.filter(function (x) {
          if (onlyHard && !x.hard) return false;
          if (onlyEng1 && !(x.eng1_hits > 0)) return false;
          return true;
        });
        var pElig = [];
        pPool.forEach(function (x, i) {
          var rv = revs[x.id];
          if (rv && rv.status === 'slain') return;
          if (rv && rv.next_due > t) return;
          pElig.push([rv ? 0 : 1, i, x]);
        });
        pElig.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
        totalAvail = pElig.length;
        cards = pElig.slice(0, 25).map(function (item) {
          var x = item[2];
          var oc = (x.occurrences && x.occurrences[0]) || null;
          return {
            id: x.id,
            category: 'polysemy',
            headword: x.word,
            ipa: x.pos || '',
            badge: (x.hard ? '🔥硬核生义' : '熟词生义') + ' · 英一 ' + (x.eng1_hits || 0) + ' 次',
            familiar: '熟义：' + (x.familiar || ''),
            meaning: '考研生义：' + (x.exam_meaning || ''),
            extra: x.category || '',
            sentence: oc ? oc.sentence : '',
            sentence_cn: '',
            sentence_src: oc ? (oc.exam + ' ' + oc.year + ' · ' + oc.section) : '',
          };
        });
      } else if (deck === 'phrases') {
        var phPool = phrasesList.filter(function (x) {
          if (onlyHard && !x.cloze_direct) return false;
          if (onlyEng1 && !(x.eng1_hits > 0)) return false;
          return true;
        });
        var phElig = [];
        phPool.forEach(function (x, i) {
          var rv = revs[x.id];
          if (rv && rv.status === 'slain') return;
          if (rv && rv.next_due > t) return;
          phElig.push([rv ? 0 : 1, i, x]);
        });
        phElig.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
        totalAvail = phElig.length;
        cards = phElig.slice(0, 25).map(function (item) {
          var x = item[2];
          var oc = (x.occurrences && x.occurrences[0]) || null;
          return {
            id: x.id,
            category: 'phrases',
            headword: x.phrase,
            ipa: '动词 ' + x.verb + ' + 介词 ' + x.prep,
            badge: (x.cloze_direct ? '🎯完形挖空' : '动介词组') + ' · 英一 ' + (x.eng1_hits || 0) + ' 次',
            familiar: '',
            meaning: x.def_zh || x.meaning || '',
            extra: (x.category || '') + (x.has_poly ? ' · 含熟词生义' : ''),
            sentence: oc ? oc.sentence : '',
            sentence_cn: '',
            sentence_src: oc ? (oc.exam + ' ' + oc.year + ' · ' + oc.section) : '',
          };
        });
      }
      state.vocabCards = cards;
      state.vocabIdx = 0;
      $('vocab-pool-info').textContent = '待学：' + totalAvail + ' 条';
      renderFlashcard();
    }).catch(function (err) {
      $('vocab-pool-info').textContent = '加载失败：' + (err.message || err);
    });
  }

  function renderFlashcard() {
    var c = state.vocabCards[state.vocabIdx];
    $('fc-back').classList.add('hidden');
    state.vocabFlipped = false;
    if (!c) {
      $('fc-badge').textContent = '完成';
      $('fc-word').textContent = state.vocabDeck === 'wordbook' ? '生词本暂无待学词' : '本组已刷完';
      $('fc-ipa').textContent = state.vocabDeck === 'wordbook' ? '去「58篇」或「真题」点任意英文单词即可收入' : '点击「↻ 换一组」或切换词库继续';
      return;
    }
    $('fc-badge').textContent = c.badge + ' (' + (state.vocabIdx + 1) + '/' + state.vocabCards.length + ')';
    $('fc-word').textContent = c.headword;
    $('fc-ipa').textContent = c.ipa || '';
    $('fc-familiar').classList.toggle('hidden', !c.familiar);
    $('fc-familiar').textContent = c.familiar || '';
    $('fc-meaning').textContent = c.meaning || '';
    $('fc-extra').textContent = c.extra || '';
    $('fc-ex-src').textContent = c.sentence_src ? ('真题出处：' + c.sentence_src) : '';
    $('fc-ex-en').textContent = c.sentence || '（暂无例句）';
    $('fc-ex-cn').textContent = c.sentence_cn || '';
  }

  $('flashcard').onclick = function () {
    if (!state.vocabCards[state.vocabIdx]) return;
    state.vocabFlipped = !state.vocabFlipped;
    $('fc-back').classList.toggle('hidden', !state.vocabFlipped);
  };

  function rateCurrentCard(rating) {
    var c = state.vocabCards[state.vocabIdx];
    if (!c) return;
    var revs = readJson(KEYS.reviews, {});
    var prev = revs[c.id] || { stability: 1, difficulty: 5, reps: 0, lapses: 0 };
    var stab = Number(prev.stability) || 1;
    var diff = Number(prev.difficulty) || 5;
    var reps = Number(prev.reps) || 0;
    var lapses = Number(prev.lapses) || 0;
    var status = 'review';
    var nxt = todayStr();

    if (rating === 4) {
      status = 'slain';
      nxt = plusDays(3650);
      reps += 1;
    } else if (rating === 1) {
      lapses += 1;
      reps = 0;
      stab = 1;
      diff = Math.min(10, diff + 0.8);
      status = 'learning';
      nxt = todayStr();
      state.vocabCards.push(c);
    } else if (rating === 2) {
      reps += 1;
      stab = Math.max(1, Math.round(stab * 1.4 * 100) / 100);
      diff = Math.min(10, diff + 0.2);
      nxt = plusDays(Math.max(1, Math.round(stab)));
    } else {
      reps += 1;
      stab = reps === 1 ? 1 : (reps === 2 ? 3 : (reps === 3 ? 7 : Math.round(stab * 2.1 * 100) / 100));
      diff = Math.max(1, diff - 0.3);
      nxt = plusDays(Math.max(1, Math.round(stab)));
    }

    revs[c.id] = {
      category: c.category,
      stability: stab,
      difficulty: diff,
      reps: reps,
      lapses: lapses,
      status: status,
      next_due: nxt,
      last_review: todayStr(),
    };
    writeJson(KEYS.reviews, revs);

    if (c.category === 'wordbook' && rating === 4) {
      var wb = readJson(KEYS.wordbook, []);
      wb.forEach(function (w) {
        if ('wb:' + String(w.word || '').toLowerCase() === c.id) w.status = 'slain';
      });
      writeJson(KEYS.wordbook, wb);
    }

    var msgs = { 1: '已安排本组重排', 2: '短期复测：' + nxt, 3: '稳了！下次 ' + nxt, 4: '已斩词' };
    toast(msgs[rating] || '已记录');
    state.vocabIdx += 1;
    emitSummary();
    renderFlashcard();
  }

  document.querySelectorAll('.rate-btn').forEach(function (b) {
    b.onclick = function () { rateCurrentCard(Number(b.dataset.rate)); };
  });
  document.querySelectorAll('#vocab-deck-tabs .seg-btn').forEach(function (b) {
    b.onclick = function () {
      document.querySelectorAll('#vocab-deck-tabs .seg-btn').forEach(function (x) { x.classList.remove('active'); });
      b.classList.add('active');
      state.vocabDeck = b.dataset.deck;
      loadVocabSession();
    };
  });
  ['flt-hide-basic', 'flt-only-hard', 'flt-only-eng1'].forEach(function (id) {
    $(id).onchange = loadVocabSession;
  });
  $('btn-vocab-reload').onclick = loadVocabSession;

  function renderWordbookTable() {
    var wb = readJson(KEYS.wordbook, []);
    $('wb-count-tag').textContent = wb.length + ' 词';
    $('wordbook-list').innerHTML = !wb.length
      ? '<p class="muted">暂无收藏生词，去「58篇」或「真题」点任意英文单词即可添加。</p>'
      : '<div class="table-wrap"><table class="data-table"><thead><tr><th>单词</th><th>释义 / 生义</th><th>来源</th><th>原句语境</th></tr></thead><tbody>' +
        wb.map(function (w) {
          return '<tr><td><b>' + esc(w.word) + '</b></td><td>' + esc(w.meaning || '') +
            (w.polysemy_note ? '<br><small style="color:var(--warn)">' + esc(w.polysemy_note) + '</small>' : '') +
            '</td><td>' + esc(w.source_label || '') + '</td><td class="muted">' + esc((w.context_sentence || '').slice(0, 120)) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
  }

  window.addEventListener('keydown', function (e) {
    if (state.tab !== 'vocab') return;
    var tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.code === 'Space') { e.preventDefault(); $('flashcard').click(); }
    if (e.key === '1') rateCurrentCard(1);
    if (e.key === '2') rateCurrentCard(2);
    if (e.key === '3') rateCurrentCard(3);
    if (e.key.toLowerCase() === 'x') rateCurrentCard(4);
  });

  // ===================== 2. 58 PASSAGES =====================
  function renderP58Lists() {
    var prog = readJson(KEYS.p58, {});
    var q = ($('p58-search').value || '').trim().toLowerCase();
    var doneCnt = p58List.filter(function (x) { return prog[x.p_num] && prog[x.p_num].completed_at; }).length;
    $('p58-progress-label').textContent = doneCnt + ' / ' + p58List.length + ' 完成';
    var filtered = p58List.filter(function (x) {
      if (!q) return true;
      return (x.title + ' ' + x.category + ' P' + String(x.p_num).padStart(2, '0')).toLowerCase().indexOf(q) >= 0;
    });
    $('p58-list').innerHTML = filtered.map(function (x) {
      var pr = prog[x.p_num];
      var ico = pr ? (pr.mode === 'low_energy' ? '🔋' : '✅') : '○';
      var act = state.p58Current && state.p58Current.p_num === x.p_num ? ' active' : '';
      return '<button type="button" class="p58-row' + act + '" data-pn="' + x.p_num + '"><span>' + ico + '</span><span class="p-title">' + esc(x.title) + '</span><span class="muted">' + esc(x.year) + '</span></button>';
    }).join('');
    $('p58-list').querySelectorAll('.p58-row').forEach(function (b) {
      b.onclick = function () { openP58(Number(b.dataset.pn)); };
    });

    var sel = $('p58-mobile-select');
    sel.innerHTML = p58List.map(function (x) {
      var pr = prog[x.p_num];
      var ico = pr ? (pr.mode === 'low_energy' ? '🔋 ' : '✅ ') : '';
      var s = state.p58Current && state.p58Current.p_num === x.p_num ? ' selected' : '';
      return '<option value="' + x.p_num + '"' + s + '>' + ico + esc(x.title) + '</option>';
    }).join('');
  }

  $('p58-search').oninput = renderP58Lists;
  $('p58-mobile-select').onchange = function () { openP58(Number($('p58-mobile-select').value)); };

  function openP58(pNum) {
    var p = p58List.find(function (x) { return x.p_num === pNum; });
    if (!p) return;
    state.p58Current = p;
    state.p58AllZh = false;
    var prog = readJson(KEYS.p58, {})[pNum];
    $('p58-meta').textContent = p.category + ' ｜ ' + p.origin + ' ｜ ' + p.word_count + ' 词' +
      (prog ? (' ｜ 已打卡（' + (prog.mode === 'low_energy' ? '低电量纯读' : '精读') + '）') : '');
    $('p58-title').textContent = p.title;
    renderP58Body();
    renderP58Lists();
  }

  function renderP58Body() {
    var p = state.p58Current;
    if (!p) return;
    var hl = $('chk-highlight-clauses').checked;
    $('p58-body').innerHTML = (p.en_paras || []).map(function (para, i) {
      var zh = (p.zh_paras && p.zh_paras[i]) || '';
      return '<div class="para-block" data-raw="' + esc(para) + '"><div>' + tokenizeParagraphHTML(para, hl) + '</div>' +
        (zh ? '<div class="para-zh' + (state.p58AllZh ? '' : ' hidden') + '">' + esc(zh) + '</div>' : '') + '</div>';
    }).join('');
    $('p58-body').querySelectorAll('.para-block').forEach(function (blk) {
      blk.onclick = function () {
        var z = blk.querySelector('.para-zh');
        if (z) z.classList.toggle('hidden');
      };
    });
    bindWordClicks($('p58-body'), '58篇 · ' + p.title);
  }

  $('chk-highlight-clauses').onchange = renderP58Body;
  $('btn-p58-all-zh').onclick = function () { state.p58AllZh = !state.p58AllZh; renderP58Body(); };

  function markP58(mode) {
    if (!state.p58Current) return;
    var pn = state.p58Current.p_num;
    var prog = readJson(KEYS.p58, {});
    prog[pn] = { mode: mode, completed_at: todayStr() };
    writeJson(KEYS.p58, prog);
    if (isLocalCoachServer) {
      fetch('/api/passages58/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_num: pn, mode: mode }),
      }).catch(function () {});
    }
    emitSummary();
    openP58(pn);
    toast(mode === 'low_energy' ? '🔋 低电量纯读已打卡！守住惯性就是赢' : '✅ 今日精读已完成');
  }
  $('btn-p58-done').onclick = function () { markP58('full'); };
  $('btn-p58-low').onclick = function () { markP58('low_energy'); };

  if (isLocalCoachServer) {
    var syncBtn = $('btn-sync-obsidian');
    syncBtn.classList.remove('hidden');
    syncBtn.onclick = function () {
      if (!confirm('将已打卡的 58 篇进度同步勾选到 Obsidian《进度-英语与电路.md》？')) return;
      var prog = readJson(KEYS.p58, {});
      var tasks = Object.keys(prog).map(function (k) {
        return fetch('/api/passages58/complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ p_num: Number(k), mode: prog[k].mode || 'full' }),
        }).catch(function () {});
      });
      Promise.all(tasks).then(function () {
        return fetch('/api/passages58/sync-obsidian', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }).then(function (r) { return r.json(); });
      }).then(function (res) {
        toast('已同步勾选 ' + (res.updated || 0) + ' 篇到 Obsidian');
      }).catch(function () {
        toast('本地服务不可用，请确认 server.py 正在运行');
      });
    };
  }

  // ===================== 3. EXAMS & REVENGE =====================
  function initExams(targetYear) {
    var years = meta.examYears || [];
    if (!state.examsInited) {
      state.examsInited = true;
      $('exam-year-sel').innerHTML = years.map(function (e) {
        return '<option value="' + e.year + '">' + e.year + (e.verified_status === 'double_verified' ? ' · 双源一致✓' : ' · 已收录') + '</option>';
      }).join('');
      $('exam-year-sel').onchange = function () { loadExamYear(Number($('exam-year-sel').value)); };
      $('exam-sec-sel').onchange = populateExamGroups;
      $('exam-group-sel').onchange = renderExamGroup;
      $('chk-shuffle-opts').onchange = renderExamGroup;
    }
    var yr = targetYear || state.examYear || 2020;
    $('exam-year-sel').value = String(yr);
    return loadExamYear(yr);
  }

  function loadExamYear(yr) {
    state.examYear = yr;
    var chunk = yr <= 2015 ? 'a' : 'b';
    $('exam-passage-title').textContent = '载入 ' + yr + ' 年真题中…';
    return ensureExamChunk(chunk).then(function () {
      state.examCurrentData = examsCache[yr] || null;
      populateExamGroups();
    }).catch(function (err) {
      $('exam-passage-title').textContent = '真题加载失败：' + (err.message || err);
    });
  }

  function populateExamGroups() {
    var sec = $('exam-sec-sel').value;
    var grps = (state.examCurrentData && state.examCurrentData[sec]) || [];
    $('exam-group-sel').innerHTML = grps.length
      ? grps.map(function (g, i) { return '<option value="' + i + '">' + esc(g.title) + '</option>'; }).join('')
      : '<option value="-1">该年份暂无此题型</option>';
    renderExamGroup();
  }

  function shuffleArr(arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }

  function renderExpHtml(raw) {
    var s = esc(raw || '');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\n{2,}/g, '<br><br>').replace(/\n/g, '<br>');
    return s;
  }

  function renderExamGroup() {
    var sec = $('exam-sec-sel').value;
    var idx = Number($('exam-group-sel').value);
    var grp = state.examCurrentData && state.examCurrentData[sec] && state.examCurrentData[sec][idx];
    state.examCurrentGroup = grp || null;
    state.examSelections = {};
    $('exam-score-banner').textContent = '未提交';

    if (!grp) {
      $('exam-passage-title').textContent = '该年份暂无此题型';
      $('exam-passage-body').innerHTML = '';
      $('exam-questions-list').innerHTML = '';
      return;
    }
    var yd = state.examCurrentData;
    $('exam-meta').textContent = yd.year + ' ' + yd.label + ' · ' + (yd.source || '');
    $('exam-passage-title').textContent = grp.title;
    $('exam-verify-badge').textContent = yd.verified_status === 'double_verified' ? '双源一致 ✓' : '已校验';
    $('exam-passage-body').innerHTML = String(grp.passage || '').split(/\n{2,}/).filter(Boolean).map(function (p) {
      return '<div class="para-block" data-raw="' + esc(p) + '">' + tokenizeParagraphHTML(p, true) + '</div>';
    }).join('');
    bindWordClicks($('exam-passage-body'), yd.year + ' 英一 ' + grp.title);

    var doShuffle = $('chk-shuffle-opts').checked;
    $('exam-questions-list').innerHTML = (grp.questions || []).map(function (q) {
      var opts = Object.entries(q.options || grp.shared_options || {});
      var order = (doShuffle && sec !== 'reading_b') ? shuffleArr(opts) : opts;
      var htmlOpts = order.map(function (pair, i) {
        var displayKey = (doShuffle && sec !== 'reading_b') ? String.fromCharCode(65 + i) : pair[0];
        return '<button type="button" class="opt-btn" data-q="' + q.num + '" data-orig="' + esc(pair[0]) + '"><b>' + esc(displayKey) + '.</b><span>' + esc(pair[1]) + '</span></button>';
      }).join('');
      return '<div class="q-card" data-qnum="' + q.num + '">' +
        '<div class="q-stem">' + q.num + '. ' + esc(q.stem || '') + '</div>' +
        '<div class="opts">' + htmlOpts + '</div>' +
        '<div class="q-exp hidden" id="q-exp-' + q.num + '"></div></div>';
    }).join('');

    $('exam-questions-list').querySelectorAll('.opt-btn').forEach(function (btn) {
      btn.onclick = function () {
        var qn = btn.dataset.q;
        state.examSelections[qn] = btn.dataset.orig;
        btn.parentElement.querySelectorAll('.opt-btn').forEach(function (x) { x.classList.remove('selected'); });
        btn.classList.add('selected');
      };
    });
    resetExamTimer(sec === 'cloze' ? 15 * 60 : 18 * 60);
  }

  function resetExamTimer(totalSec) {
    clearInterval(state.examTimerRef);
    state.examTimerRef = null;
    state.examTimerSec = totalSec;
    state.examElapsedSec = 0;
    $('btn-timer-toggle').textContent = '开始计时';
    updateTimerDisplay();
  }
  function updateTimerDisplay() {
    var m = String(Math.floor(state.examTimerSec / 60)).padStart(2, '0');
    var s = String(state.examTimerSec % 60).padStart(2, '0');
    $('exam-timer').textContent = '⏱ ' + m + ':' + s;
  }
  $('btn-timer-toggle').onclick = function () {
    if (state.examTimerRef) {
      clearInterval(state.examTimerRef);
      state.examTimerRef = null;
      $('btn-timer-toggle').textContent = '继续';
    } else {
      $('btn-timer-toggle').textContent = '暂停';
      state.examTimerRef = setInterval(function () {
        if (state.examTimerSec > 0) state.examTimerSec--;
        state.examElapsedSec++;
        updateTimerDisplay();
      }, 1000);
    }
  };

  $('btn-jump-2020').onclick = function () {
    switchExamSubtab('practice');
    initExams(2020);
    toast('已定位至 2020 年英语一（201）样卷');
  };

  function switchExamSubtab(sub) {
    document.querySelectorAll('#exam-subtabs .seg-btn').forEach(function (x) {
      x.classList.toggle('active', x.dataset.sub === sub);
    });
    $('exam-practice-pane').classList.toggle('hidden', sub !== 'practice');
    $('exam-controls').classList.toggle('hidden', sub !== 'practice');
    $('exam-revenge-pane').classList.toggle('hidden', sub !== 'revenge');
    if (sub === 'revenge') renderMistakes();
  }
  document.querySelectorAll('#exam-subtabs .seg-btn').forEach(function (b) {
    b.onclick = function () { switchExamSubtab(b.dataset.sub); };
  });

  $('btn-exam-submit').onclick = function () {
    if (!state.examCurrentGroup || !state.examCurrentData) return;
    var yd = state.examCurrentData;
    var sec = $('exam-sec-sel').value;
    var grp = state.examCurrentGroup;
    var perQ = sec === 'cloze' ? 0.5 : 2.0;
    var correctCnt = 0;
    var newMistakes = 0;
    var mistakes = readJson(KEYS.mistakes, {});
    var nowIso = new Date().toISOString().slice(0, 19);

    grp.questions.forEach(function (q) {
      var qn = q.num;
      var mine = String(state.examSelections[String(qn)] || '').trim().toUpperCase();
      var corr = String(q.answer || '').trim().toUpperCase();
      var isOk = mine === corr;
      if (isOk) correctCnt++;

      var card = document.querySelector('.q-card[data-qnum="' + qn + '"]');
      if (card) {
        card.querySelectorAll('.opt-btn').forEach(function (b) {
          if (b.dataset.orig === corr) b.classList.add('correct');
          else if (b.dataset.orig === mine && !isOk) b.classList.add('wrong');
        });
        var expEl = $('q-exp-' + qn);
        if (expEl) {
          expEl.classList.remove('hidden');
          var cid = yd.year + '-' + sec + '-Q' + qn;
          expEl.innerHTML = '<b>' + (isOk ? '✅ 正确' : '❌ 错选（正解 ' + corr + '）') + '</b>' +
            (q.explanation ? '<br>' + renderExpHtml(q.explanation) : '') +
            (!isOk ? '<div class="btn-row" style="margin-top:6px"><span class="muted">错因：</span>' +
              ['词汇僻义', '长难句', '定位偏差', '原词陷阱'].map(function (c) {
                return '<button type="button" class="btn btn-soft btn-sm cause-btn" data-cid="' + esc(cid) + '" data-cause="' + c + '">' + c + '</button>';
              }).join('') + '</div>' : '');
          expEl.querySelectorAll('.cause-btn').forEach(function (cb) {
            cb.onclick = function () {
              var ms = readJson(KEYS.mistakes, {});
              if (ms[cb.dataset.cid]) {
                ms[cb.dataset.cid].cause = cb.dataset.cause;
                writeJson(KEYS.mistakes, ms);
                toast('已标记：' + cb.dataset.cause);
              }
            };
          });
        }
      }

      if (!isOk) {
        var mid = yd.year + '-' + sec + '-Q' + qn;
        mistakes[mid] = {
          card_id: mid,
          year: yd.year,
          section: sec,
          group_id: grp.id,
          q_num: qn,
          my_wrong_choice: mine || '未作答',
          correct_choice: corr,
          cause: '未归因',
          redo_count: 0,
          next_redo: plusDays(1),
          status: '待复仇',
          updated_at: nowIso,
          question: {
            stem: q.stem || '',
            options: q.options || grp.shared_options || {},
            explanation: q.explanation || '',
            passage_excerpt: String(grp.passage || '').slice(0, 420),
          },
        };
        newMistakes++;
      }
    });

    writeJson(KEYS.mistakes, mistakes);
    var attempts = readJson(KEYS.attempts, []);
    var score = Math.round(correctCnt * perQ * 10) / 10;
    var maxScore = Math.round(grp.questions.length * perQ * 10) / 10;
    attempts.unshift({ year: yd.year, section: sec, group_id: grp.id, score: score, max_score: maxScore, created_at: nowIso });
    writeJson(KEYS.attempts, attempts.slice(0, 60));

    $('exam-score-banner').textContent = '得分 ' + score + '/' + maxScore + '（对 ' + correctCnt + '/' + grp.questions.length + ' · 新增错题 ' + newMistakes + '）';
    emitSummary();
    toast('判分完成：' + correctCnt + '/' + grp.questions.length + '，错题已入复仇队列');
  };

  function renderMistakes() {
    var ms = readJson(KEYS.mistakes, {});
    var items = Object.values(ms).sort(function (a, b) {
      if (a.status !== b.status) return a.status === '待复仇' ? -1 : 1;
      return String(a.next_redo || '').localeCompare(String(b.next_redo || ''));
    });
    var pending = items.filter(function (x) { return x.status === '待复仇'; });
    var slain = items.filter(function (x) { return x.status === '已斩'; });
    $('revenge-summary').textContent = '待复仇 ' + pending.length + ' · 已斩 ' + slain.length;
    $('revenge-list').innerHTML = !items.length
      ? '<p class="muted">暂无错题！刷任意年份阅读或完形后，错题会自动飞进这里按 +1/+3/+7 天排期复仇。</p>'
      : items.map(function (m) {
        var opts = shuffleArr(Object.entries((m.question && m.question.options) || {}));
        return '<div class="q-card">' +
          '<div class="card-head" style="margin-bottom:6px">' +
          '<span><b>' + m.year + ' ' + esc(m.section) + ' Q' + m.q_num + '</b> <span class="tag ' + (m.status === '已斩' ? 'ok' : 'warn') + '">' + esc(m.status) + ' ' + m.redo_count + '/3</span> <span class="tag">' + esc(m.cause || '未归因') + '</span></span>' +
          '<span class="muted">下次：' + esc(m.next_redo) + '</span></div>' +
          '<div class="q-stem">' + esc((m.question && m.question.stem) || '') + '</div>' +
          (m.question && m.question.passage_excerpt ? '<div class="muted" style="font-family:var(--serif);margin-bottom:8px;">' + esc(m.question.passage_excerpt) + '</div>' : '') +
          (m.status === '待复仇'
            ? '<div class="opts">' + opts.map(function (p) {
              return '<button type="button" class="opt-btn rev-opt" data-cid="' + esc(m.card_id) + '" data-orig="' + esc(p[0]) + '"><span>' + esc(p[1]) + '</span></button>';
            }).join('') + '</div>'
            : '<span class="tag ok">已连续 3 次做对彻底斩杀！</span>') +
          '</div>';
      }).join('');

    $('revenge-list').querySelectorAll('.rev-opt').forEach(function (b) {
      b.onclick = function () {
        var all = readJson(KEYS.mistakes, {});
        var m = all[b.dataset.cid];
        if (!m) return;
        var isOk = b.dataset.orig.toUpperCase() === String(m.correct_choice || '').toUpperCase();
        if (isOk) {
          m.redo_count = (Number(m.redo_count) || 0) + 1;
          if (m.redo_count >= 3) {
            m.status = '已斩';
            m.next_redo = plusDays(365);
          } else {
            m.next_redo = plusDays(m.redo_count === 1 ? 1 : (m.redo_count === 2 ? 3 : 7));
          }
          toast(m.status === '已斩' ? '🎉 连对 3 次，彻底斩杀！' : '✅ 做对！' + m.redo_count + '/3，下次 ' + m.next_redo);
        } else {
          m.redo_count = 0;
          m.next_redo = plusDays(1);
          toast('❌ 仍错，已归零，明天再战（正解 ' + m.correct_choice + '）');
        }
        m.updated_at = new Date().toISOString().slice(0, 19);
        writeJson(KEYS.mistakes, all);
        emitSummary();
        renderMistakes();
      };
    });
  }

  // ===================== 4. SHANGHAI WRITING =====================
  function evaluateEssay(year, part, content) {
    var txt = String(content || '').trim();
    var words = txt.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) || [];
    var wc = words.length;
    var sentences = txt.split(/[.!?]+/).map(function (s) { return s.trim(); }).filter(Boolean);
    var avgLen = sentences.length ? Math.round((wc / sentences.length) * 10) / 10 : 0;
    var uniqSet = Object.create(null);
    words.forEach(function (w) { uniqSet[w.toLowerCase()] = true; });
    var uniqueRatio = wc ? Math.round((Object.keys(uniqSet).length / wc) * 1000) / 10 : 0;
    var low = txt.toLowerCase();
    var issues = [];
    var score = 100;

    if (part === 'part_a') {
      if (wc < 85) { issues.push({ level: 'high', tag: '词数偏少', msg: '当前 ' + wc + ' 词，小作文建议 90–120 词。' }); score -= 15; }
      else if (wc > 135) { issues.push({ level: 'warn', tag: '词数偏长', msg: '当前 ' + wc + ' 词，建议精简至 90–120 词。' }); score -= 8; }
    } else {
      if (wc < 155) { issues.push({ level: 'high', tag: '词数不足', msg: '当前 ' + wc + ' 词，英一大作文建议 170–210 词。' }); score -= 18; }
      else if (wc > 235) { issues.push({ level: 'warn', tag: '词数偏多', msg: '当前 ' + wc + ' 词，谨防卷面写不下或语法失误增多。' }); score -= 6; }
    }

    var clicheCount = 0;
    (meta.clichePatterns || []).forEach(function (row) {
      var re = new RegExp(row[0], 'i');
      var m = re.exec(low);
      if (m) {
        clicheCount++;
        issues.push({ level: 'high', tag: '套话：' + row[1], msg: '检出『' + m[0] + '』— ' + row[2] });
        score -= 12;
      }
    });

    if (part === 'part_b' && (year === 2025 || year === 2026 || year === 2027)) {
      if (/\b(cartoon|drawing|picture depicts)\b/.test(low)) {
        issues.push({ level: 'high', tag: '模板穿帮', msg: year + ' 年英语一为图表题（非纯漫画），禁写 cartoon/drawing！' });
        score -= 20;
      }
      var dataMatches = low.match(/\b(account(?:s|ed)? for|outweigh(?:s|ed)?|rank(?:s|ed)?|fluctuate(?:s|d)?|climb(?:s|ed)?|rise|rose|increase(?:s|d)?|drop(?:s|ped)?|decline(?:s|d)?|attribute(?:d)? to|stem(?:s|med)? from|compared with|respectively|dominate(?:s|d)?|proportion|percentage|figure|respondent(?:s)?|survey)\b/g) || [];
      var dSet = Object.create(null);
      dataMatches.forEach(function (w) { dSet[w] = true; });
      if (Object.keys(dSet).length < 3) {
        issues.push({ level: 'warn', tag: '数据词偏少', msg: '仅检出 ' + Object.keys(dSet).length + ' 个数据/归因表达（建议 ≥3 个）。' });
        score -= 10;
      }
    }

    if (part === 'part_a') {
      if (year >= 2024 && /\b(dear sir or madam|to whom it may concern)\b/.test(low)) {
        issues.push({ level: 'high', tag: '称谓失误', msg: year + ' 年收信人明确为 Paul，禁写 Dear Sir or Madam！' });
        score -= 15;
      }
      if (year === 2027) {
        if (!/\b(factory|factories|plant|plants|manufacturer|workshop)\b/.test(low)) {
          issues.push({ level: 'high', tag: '疑似跑题', msg: '2027 小作文要求推荐「工厂 factory/plant」，未检出核心词！' });
          score -= 22;
        }
        if (!/\b(daughter|child|kid|six-year-old|6-year-old|girl|young)\b/.test(low)) {
          issues.push({ level: 'high', tag: '漏答第二问', msg: '2027 小作文需回应「能否带 6 岁女儿同行」！' });
          score -= 18;
        }
      }
      if (year === 2026 && !/\b(display|exhibit|exhibition|museum|gallery|show|public)\b/.test(low)) {
        issues.push({ level: 'high', tag: '漏答第二问', msg: '2026 小作文需回应家书是否「on public display 公开展出」。' });
        score -= 15;
      }
    }

    var typos = meta.commonTypos || {};
    var typoCount = 0;
    words.forEach(function (w) {
      var wl = w.toLowerCase();
      if (typos[wl]) {
        typoCount++;
        issues.push({ level: 'warn', tag: '拼写纠错', msg: '『' + w + '』→『' + typos[wl] + '』' });
        score -= 4;
      }
    });

    if (sentences.length && avgLen < 11) {
      issues.push({ level: 'warn', tag: '句式偏碎', msg: '平均句长仅 ' + avgLen + ' 词，建议合并为从句/分词结构（目标 15–22 词）。' });
      score -= 5;
    } else if (sentences.length && avgLen > 30) {
      issues.push({ level: 'warn', tag: '长句过密', msg: '平均句长 ' + avgLen + ' 词，建议拆分防语病。' });
      score -= 5;
    }

    score = Math.max(0, Math.min(100, score));
    var verdict = score >= 88 ? '稳过旱区审美 ✅' : (score >= 70 ? '微调更稳 ⚠️' : '高危套话/跑题 ❌');
    return {
      score: score,
      verdict: verdict,
      word_count: wc,
      sentence_count: sentences.length,
      avg_sentence_len: avgLen,
      lexical_diversity_pct: uniqueRatio,
      cliche_count: clicheCount,
      typo_count: typoCount,
      issues: issues,
    };
  }

  function initWriting() {
    if (state.writingInited) return;
    state.writingInited = true;
    var prompts = meta.writingPrompts || [];
    $('write-year-sel').innerHTML = prompts.map(function (p) {
      return '<option value="' + p.year + '">' + p.year + ' · ' + esc(p.badge) + '</option>';
    }).join('');
    if (prompts.some(function (p) { return p.year === state.writingYear; })) {
      $('write-year-sel').value = String(state.writingYear);
    } else if (prompts.length) {
      state.writingYear = prompts[0].year;
    }
    $('write-year-sel').onchange = function () {
      state.writingYear = Number($('write-year-sel').value);
      renderWritingView();
    };
    document.querySelectorAll('#write-part-tabs .seg-btn').forEach(function (b) {
      b.onclick = function () {
        document.querySelectorAll('#write-part-tabs .seg-btn').forEach(function (x) { x.classList.remove('active'); });
        b.classList.add('active');
        state.writingPart = b.dataset.part;
        renderWritingView();
      };
    });

    $('write-snippets').innerHTML = Object.entries(meta.writingSnippets || {}).map(function (pair) {
      return '<div class="snippet-group"><h4>' + esc(pair[0]) + '</h4>' + pair[1].map(function (s) {
        return '<div class="snippet-item" data-en="' + esc(s.en) + '"><b>' + esc(s.label) + '</b><div class="sn-en">' + esc(s.en) + '</div><div class="sn-zh">' + esc(s.zh) + '</div></div>';
      }).join('') + '</div>';
    }).join('');
    $('write-snippets').querySelectorAll('.snippet-item').forEach(function (el) {
      el.onclick = function () {
        var ed = $('write-editor');
        ed.value = (ed.value ? ed.value.trimEnd() + ' ' : '') + el.dataset.en;
        updateWordCount();
        ed.focus();
      };
    });

    $('write-editor').oninput = updateWordCount;
    $('btn-write-demo').onclick = function () {
      $('write-editor').value = state.writingPart === 'part_b'
        ? "With the rapid development of society, as is vividly depicted in the cartoon, nowadays more and more people care about this issue. Every coin has two sides. In a word, let's work together for a better future."
        : "Dear Sir or Madam, I am writing this letter to tell you something good. Enviroment is very important. In a word, I look forward to hearing from you.";
      updateWordCount();
      runEssayCheck(false);
    };
    $('btn-write-check').onclick = function () { runEssayCheck(true); };
    renderWritingView();
    renderDrafts();
  }

  function updateWordCount() {
    var wc = ($('write-editor').value.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) || []).length;
    $('write-wc-pill').textContent = wc + ' 词';
  }

  function renderWritingView() {
    var p = (meta.writingPrompts || []).find(function (x) { return x.year === state.writingYear; });
    if (!p) return;
    var partObj = p[state.writingPart];
    $('write-type-tag').textContent = partObj.type || '';
    $('write-source-note').textContent = '来源：' + (p.source || '');
    $('write-prompt-box').textContent = partObj.prompt || '';
    $('write-pitfall-box').textContent = partObj.pitfall || '';
    $('write-wc-target').textContent = state.writingPart === 'part_a' ? '90–120 词' : '170–210 词';
    $('write-checklist').innerHTML = (partObj.checklist || []).map(function (c) {
      return '<label><input type="checkbox" /><span>' + esc(c) + '</span></label>';
    }).join('');
    if (partObj.sample_essay) {
      $('write-sample-wrap').classList.remove('hidden');
      $('write-sample-pre').textContent = partObj.sample_essay;
    } else {
      $('write-sample-wrap').classList.add('hidden');
    }
    $('write-audit-card').classList.add('hidden');
  }

  function runEssayCheck(save) {
    var content = $('write-editor').value;
    if (!content.trim()) return toast('先写几句英文再排雷体检吧');
    var a = evaluateEssay(state.writingYear, state.writingPart, content);
    $('write-audit-card').classList.remove('hidden');
    var pill = $('write-score-pill');
    pill.textContent = a.score + ' 分 · ' + a.verdict;
    pill.className = 'tag ' + (a.score >= 88 ? 'ok' : (a.score >= 70 ? 'warn' : 'danger'));
    $('write-audit-metrics').innerHTML =
      '<span>词数：<b>' + a.word_count + '</b></span>' +
      '<span>句数：<b>' + a.sentence_count + '</b></span>' +
      '<span>平均句长：<b>' + a.avg_sentence_len + '</b></span>' +
      '<span>词汇丰富度：<b>' + a.lexical_diversity_pct + '%</b></span>' +
      '<span>套话：<b>' + a.cliche_count + '</b></span>' +
      '<span>拼写：<b>' + a.typo_count + '</b></span>';
    $('write-audit-issues').innerHTML = !a.issues.length
      ? '<span class="tag ok">零高危套话、零跑题与拼写错误！</span>'
      : a.issues.map(function (it) {
        return '<div class="issue-row ' + it.level + '"><b>' + esc(it.tag) + '：</b>' + esc(it.msg) + '</div>';
      }).join('');
    if (save) {
      var drafts = readJson(KEYS.drafts, []);
      drafts.unshift({
        year: state.writingYear,
        part: state.writingPart,
        content: content,
        word_count: a.word_count,
        audit: a,
        updated_at: new Date().toISOString().slice(0, 16).replace('T', ' '),
      });
      writeJson(KEYS.drafts, drafts.slice(0, 30));
      renderDrafts();
      toast('排雷完成，草稿已保存至本机');
    }
  }

  function renderDrafts() {
    var drafts = readJson(KEYS.drafts, []);
    $('drafts-cnt').textContent = drafts.length + ' 份';
    $('write-drafts-list').innerHTML = !drafts.length
      ? '<p class="muted">暂无草稿，体检保存后会留档在此。</p>'
      : drafts.map(function (d, i) {
        return '<div class="draft-row" data-idx="' + i + '" style="cursor:pointer;">' +
          '<span><b>' + d.year + ' ' + (d.part === 'part_a' ? 'Part A' : 'Part B') + '</b> · ' + d.word_count + ' 词 · <span class="tag ' + ((d.audit && d.audit.score >= 88) ? 'ok' : 'warn') + '">' + ((d.audit && d.audit.score) != null ? d.audit.score + '分' : '—') + '</span></span>' +
          '<span class="muted">' + esc(d.updated_at || '') + '</span></div>';
      }).join('');
    $('write-drafts-list').querySelectorAll('.draft-row').forEach(function (el) {
      el.onclick = function () {
        var d = drafts[Number(el.dataset.idx)];
        if (!d) return;
        $('write-editor').value = d.content || '';
        updateWordCount();
        toast('已载入历史草稿');
      };
    });
  }

  // ===================== AUDIT MODAL =====================
  function openAuditModal() {
    var a = meta.auditSummary || {};
    var cc = a.cross_check || {};
    $('audit-modal-body').innerHTML =
      '<div class="muted" style="margin-bottom:10px;">生成时间：' + esc(a.generated_at || '—') + ' ｜ 720 题双源一致率 <b>' + esc(cc.accuracy_pct ?? '—') + '%</b> ｜ 已拦截英二/异常 <b>' + (a.intercepts || []).length + '</b> 条</div>' +
      (a.checks || []).map(function (c) {
        return '<div class="log-row" style="margin-bottom:6px;"><span class="tag ok">' + esc(c.status) + '</span> <b>' + esc(c.module) + '</b><div class="muted">' + esc(c.detail) + '</div></div>';
      }).join('') +
      '<div style="font-weight:700;font-size:13px;margin:12px 0 6px;">开源来源指纹</div>' +
      '<div class="table-wrap"><table class="data-table"><thead><tr><th>来源</th><th>协议</th><th>状态</th></tr></thead><tbody>' +
      (a.sources || []).map(function (s) {
        return '<tr><td><b>' + esc(s.name) + '</b></td><td>' + esc(s.license) + '</td><td><span class="tag ok">' + esc(s.status) + '</span></td></tr>';
      }).join('') + '</tbody></table></div>';
    $('audit-modal').classList.remove('hidden');
  }
  $('btn-open-audit').onclick = openAuditModal;
  $('btn-close-audit').onclick = function () { $('audit-modal').classList.add('hidden'); };
  $('audit-modal').onclick = function (e) { if (e.target === $('audit-modal')) $('audit-modal').classList.add('hidden'); };

  // ===================== NAVIGATION & MESSAGE BUS =====================
  function switchTab(tab, opts) {
    state.tab = tab;
    $('lookup-drawer').classList.add('hidden');
    document.querySelectorAll('.e1-nav-btn').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    document.querySelectorAll('.view').forEach(function (v) {
      v.classList.toggle('active', v.id === 'view-' + tab);
    });
    if (tab === 'vocab') {
      if (!state.vocabCards.length) loadVocabSession();
    } else if (tab === 'p58') {
      if (!state.p58Current && p58List.length) {
        var prog = readJson(KEYS.p58, {});
        var firstTodo = p58List.find(function (x) { return !(prog[x.p_num] && prog[x.p_num].completed_at); }) || p58List[0];
        openP58(firstTodo.p_num);
      }
    } else if (tab === 'exams') {
      if (opts && opts.subtab) switchExamSubtab(opts.subtab);
      initExams((opts && opts.year) || state.examYear || 2020);
    } else if (tab === 'writing') {
      initWriting();
    }
  }

  document.querySelectorAll('.e1-nav-btn').forEach(function (b) {
    b.onclick = function () { switchTab(b.dataset.tab); };
  });

  window.__kaoyanHandleBack = function () {
    if (!$('lookup-drawer').classList.contains('hidden')) {
      $('lookup-drawer').classList.add('hidden');
      return true;
    }
    if (!$('audit-modal').classList.contains('hidden')) {
      $('audit-modal').classList.add('hidden');
      return true;
    }
    return false;
  };

  window.addEventListener('message', function (event) {
    var allowed = window.parent && window.parent !== window ? [window.parent] : [];
    var trusted = S ? S.isTrustedMessage(event, allowed) : Boolean(event && event.data && typeof event.data === 'object');
    if (!trusted) return;
    var data = event.data;
    if (data.type === 'KAOYAN_SET_THEME' && typeof data.theme === 'string') {
      applyTheme(data.theme);
    } else if (data.type === 'KAOYAN_ENGLISH_NAV') {
      switchTab(data.subtab || 'vocab', data);
      if (data.year && data.subtab === 'writing') {
        initWriting();
        state.writingYear = Number(data.year);
        $('write-year-sel').value = String(state.writingYear);
        renderWritingView();
      }
    } else if (data.type === 'KAOYAN_RELOAD_ENGLISH_STORAGE') {
      emitSummary();
      if (state.tab === 'vocab') loadVocabSession();
      if (state.tab === 'p58') renderP58Lists();
      if (state.tab === 'exams') renderMistakes();
      if (state.tab === 'writing') renderDrafts();
    } else if (data.type === 'KAOYAN_PING_E1') {
      emitSummary();
    }
  });

  // Boot
  renderMantras();
  renderP58Lists();
  emitSummary();
  loadVocabSession();
})();
