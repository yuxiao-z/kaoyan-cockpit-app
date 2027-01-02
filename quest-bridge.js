(function () {
  const IDB_NAME = 'kaoyan_cockpit_quest_db';
  const LS_PREFIX = 'kaoyan_';

  function openQuestIDB() {
    return new Promise((resolve) => {
      if (!window.indexedDB) return resolve(null);
      try {
        const req = indexedDB.open(IDB_NAME, 2);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('handles')) db.createObjectStore('handles');
          if (!db.objectStoreNames.contains('gh_snapshot')) db.createObjectStore('gh_snapshot');
          if (!db.objectStoreNames.contains('gh_queue')) db.createObjectStore('gh_queue');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function readAllStore(db, storeName) {
    if (!db || !db.objectStoreNames.contains(storeName)) return {};
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const out = {};
        const req = store.openCursor();
        req.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (cursor) {
            // Skip FileSystemDirectoryHandle objects (not JSON serializable)
            if (storeName !== 'handles') {
              out[String(cursor.key)] = cursor.value;
            }
            cursor.continue();
          } else {
            resolve(out);
          }
        };
        req.onerror = () => resolve(out);
      } catch (_) {
        resolve({});
      }
    });
  }

  async function writeAllStore(db, storeName, entries) {
    if (!db || !db.objectStoreNames.contains(storeName) || !entries || typeof entries !== 'object') return;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        store.clear();
        Object.keys(entries).forEach((k) => {
          store.put(entries[k], k);
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch (_) {
        resolve();
      }
    });
  }

  const EXTRA_SYNC_KEYS = ['math1_mastery_v1', 'math1_favorites_v1', 'math1_pin_fav_v1', 'math1_recent_v1'];
  const RESTORABLE_EXACT_KEYS = new Set([
    'kaoyan_fc_fsrs_v1',
    'kaoyan_local_vault_v1',
    'kaoyan_fast_write_v1',
    'kaoyan_flashcard_marks_v1',
    'kaoyan_shield_dates_v1',
    'kaoyan_boss_lapses_v1',
    'kaoyan_exam_date',
  ]);
  const RESTORABLE_PREFIXES = ['kaoyan_lec_ck_', 'kaoyan_bl_', 'kaoyan_flow_'];
  const PRESERVED_KEYS = new Set([
    'kaoyan_gh_sync_cfg',
    'kaoyan_gh_last_sync_v1',
    'kaoyan_ui_theme_v3',
    'kaoyan_error_logs_v1',
    'kaoyan_exec_checkins_v1',
    'kaoyan_checkin_sync_queue_v1',
    'kaoyan_has_cloud_session_v1',
    'kaoyan_backup_undo_v1',
  ]);

  function isRestorableQuestKey(k) {
    if (!k || PRESERVED_KEYS.has(k)) return false;
    if (RESTORABLE_EXACT_KEYS.has(k)) return true;
    return RESTORABLE_PREFIXES.some((prefix) => k.startsWith(prefix));
  }

  async function exportSnapshot() {
    const ls = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        // Never upload GitHub personal access tokens to cloud backups
        if (k && ((k.startsWith(LS_PREFIX) && k !== 'kaoyan_gh_sync_cfg') || EXTRA_SYNC_KEYS.includes(k))) {
          ls[k] = localStorage.getItem(k);
        }
      }
    } catch (_) {}

    const db = await openQuestIDB();
    const ghSnapshot = await readAllStore(db, 'gh_snapshot');
    if (db) db.close();

    return {
      version: 2,
      exportedAt: new Date().toISOString(),
      localStorage: ls,
      idbGhSnapshot: ghSnapshot,
    };
  }

  async function importSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return false;
    try {
      const ls = (snapshot.localStorage && typeof snapshot.localStorage === 'object') ? snapshot.localStorage : {};
      const existingKeys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) existingKeys.push(k);
      }
      existingKeys.forEach((k) => {
        if (isRestorableQuestKey(k) && !Object.prototype.hasOwnProperty.call(ls, k)) {
          localStorage.removeItem(k);
        }
      });
      Object.keys(ls).forEach((k) => {
        if (k !== 'kaoyan_gh_sync_cfg' && (k.startsWith(LS_PREFIX) || EXTRA_SYNC_KEYS.includes(k))) {
          if (ls[k] !== null && ls[k] !== undefined) {
            localStorage.setItem(k, String(ls[k]));
          }
        }
      });
    } catch (_) {}

    if (snapshot.idbGhSnapshot && typeof snapshot.idbGhSnapshot === 'object') {
      const db = await openQuestIDB();
      await writeAllStore(db, 'gh_snapshot', snapshot.idbGhSnapshot);
      if (db) db.close();
    }
    return true;
  }

  window.addEventListener('message', async (event) => {
    const allowed = window.parent && window.parent !== window ? [window.parent] : [];
    const trusted = window.KaoyanShared
      ? window.KaoyanShared.isTrustedMessage(event, allowed)
      : Boolean(event && event.data && typeof event.data === 'object' && (window.location.protocol === 'file:' || event.origin === window.location.origin));
    if (!trusted) return;
    const data = event.data;
    if (data.type === 'KAOYAN_EXPORT_STATE') {
      const snap = await exportSnapshot();
      event.source && event.source.postMessage({
        type: 'KAOYAN_EXPORT_RESULT',
        requestId: data.requestId,
        snapshot: snap,
      }, '*');
    } else if (data.type === 'KAOYAN_IMPORT_STATE') {
      const ok = await importSnapshot(data.snapshot);
      event.source && event.source.postMessage({
        type: 'KAOYAN_IMPORT_RESULT',
        requestId: data.requestId,
        ok,
      }, '*');
      if (ok) {
        setTimeout(() => window.location.reload(), 150);
      }
    } else if (data.type === 'KAOYAN_SET_THEME' && typeof data.theme === 'string') {
      try {
        if (typeof window.applyGlassTheme === 'function') {
          window.applyGlassTheme(data.theme, { silentParent: true });
        } else {
          document.documentElement.setAttribute('data-theme', data.theme);
        }
      } catch (_) {}
    } else if (data.type === 'KAOYAN_PING_RESIZE') {
      window.dispatchEvent(new Event('resize'));
    } else if (data.type === 'KAOYAN_QUEST_NAV') {
      if (typeof window.__kaoyanNavigateQuestTab === 'function') {
        window.__kaoyanNavigateQuestTab(data.tab);
      }
    } else if (data.type === 'KAOYAN_PING_DUE') {
      if (typeof window.__kaoyanEmitDueSummary === 'function') {
        window.__kaoyanEmitDueSummary();
      }
    }
  });
})();
