(function () {
  'use strict';

  var LOG_KEY = 'kaoyan_error_logs_v1';
  var MAX_LOGS = 40;
  var memMap = new Map();
  var PAGE_NAME = (function () {
    try {
      var p = String(window.location.pathname || '').split('/').pop();
      return p || 'index.html';
    } catch (_) {
      return 'unknown';
    }
  })();

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function todayIso() {
    var d = new Date();
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  function addDaysIso(iso, delta) {
    var parts = String(iso || todayIso()).split('-').map(Number);
    var dt = new Date(parts[0], (parts[1] || 1) - 1, (parts[2] || 1) + Number(delta || 0));
    return dt.getFullYear() + '-' +
      String(dt.getMonth() + 1).padStart(2, '0') + '-' +
      String(dt.getDate()).padStart(2, '0');
  }

  function normalizeTheme(theme) {
    return (theme === 'carbon-dark' || theme === 'dark-glass') ? 'carbon-dark' : 'warm-paper';
  }

  function fnv1aHex(str) {
    var input = String(str == null ? '' : str);
    var hash = 0x811c9dc5;
    for (var i = 0; i < input.length; i++) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function isTrustedMessage(event, allowedSources) {
    if (!event || !event.data || typeof event.data !== 'object') return false;
    var isFile = false;
    try { isFile = window.location.protocol === 'file:'; } catch (_) {}
    var originOk = isFile ||
      (event.origin === window.location.origin && event.origin !== 'null') ||
      (event.origin === 'null' && isFile);
    if (!originOk) return false;
    if (Array.isArray(allowedSources) && allowedSources.length > 0) {
      return allowedSources.some(function (w) { return Boolean(w) && event.source === w; });
    }
    return true;
  }

  function readRawLogs() {
    try {
      var raw = window.localStorage.getItem(LOG_KEY);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function writeRawLogs(arr) {
    try {
      window.localStorage.setItem(LOG_KEY, JSON.stringify(arr.slice(-MAX_LOGS)));
    } catch (_) {}
  }

  function logError(kind, message, where) {
    var entry = {
      ts: new Date().toISOString(),
      page: PAGE_NAME,
      kind: String(kind || 'error').slice(0, 40),
      message: String(message || '').slice(0, 400),
      where: String(where || '').slice(0, 180)
    };
    var logs = readRawLogs();
    logs.push(entry);
    writeRawLogs(logs);
  }

  function getErrorLogs() {
    return readRawLogs();
  }

  function clearErrorLogs() {
    memMap.delete(LOG_KEY);
    try { window.localStorage.removeItem(LOG_KEY); } catch (_) {}
  }

  function exportErrorLogsJson() {
    return JSON.stringify({
      schema: 'kaoyan28-error-logs',
      exportedAt: new Date().toISOString(),
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      logs: readRawLogs()
    }, null, 2);
  }

  function isQuotaError(err) {
    if (!err) return false;
    var name = err.name || '';
    var code = err.code || 0;
    return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014;
  }

  var storage = {
    get: function (key, fallback) {
      var fb = arguments.length >= 2 ? fallback : null;
      try {
        var v = window.localStorage.getItem(key);
        if (v !== null) return v;
      } catch (_) {}
      return memMap.has(key) ? memMap.get(key) : fb;
    },
    set: function (key, value) {
      var str = String(value);
      memMap.set(key, str);
      try {
        window.localStorage.setItem(key, str);
        return true;
      } catch (err) {
        if (isQuotaError(err)) {
          try {
            window.localStorage.removeItem(LOG_KEY);
            window.localStorage.removeItem('math1_recent_v1');
            window.localStorage.setItem(key, str);
            return true;
          } catch (_) {}
          try {
            window.dispatchEvent(new CustomEvent('kaoyan:storage-quota', { detail: { key: key, quotaExceeded: true } }));
          } catch (_) {}
        }
        return false;
      }
    },
    remove: function (key) {
      memMap.delete(key);
      try { window.localStorage.removeItem(key); } catch (_) {}
    },
    getJson: function (key, fallback) {
      var raw = storage.get(key, null);
      if (raw === null || raw === '') return fallback;
      try {
        var parsed = JSON.parse(raw);
        return parsed === null || parsed === undefined ? fallback : parsed;
      } catch (err) {
        logError('storage_corrupt', (err && err.message) || 'Invalid JSON', key);
        return fallback;
      }
    },
    setJson: function (key, value) {
      try {
        return storage.set(key, JSON.stringify(value));
      } catch (err) {
        logError('storage_serialize', (err && err.message) || String(err), key);
        return false;
      }
    }
  };

  if (typeof window !== 'undefined' && !window.__kaoyanErrHooked) {
    window.__kaoyanErrHooked = true;
    window.addEventListener('error', function (ev) {
      var msg = ev && ev.message ? ev.message : 'Script error';
      var loc = ev && ev.filename ? (ev.filename.split('/').pop() + ':' + (ev.lineno || 0)) : '';
      logError('error', msg, loc);
    });
    window.addEventListener('unhandledrejection', function (ev) {
      var reason = ev && ev.reason;
      var msg = reason instanceof Error ? reason.message : String(reason || 'Unhandled rejection');
      logError('unhandledrejection', msg, '');
    });
  }

  window.KaoyanShared = {
    escapeHtml: escapeHtml,
    todayIso: todayIso,
    addDaysIso: addDaysIso,
    normalizeTheme: normalizeTheme,
    fnv1aHex: fnv1aHex,
    isTrustedMessage: isTrustedMessage,
    storage: storage,
    isQuotaError: isQuotaError,
    logError: logError,
    getErrorLogs: getErrorLogs,
    clearErrorLogs: clearErrorLogs,
    exportErrorLogsJson: exportErrorLogsJson
  };
})();
