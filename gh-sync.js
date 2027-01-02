(function () {
  'use strict';

  var CFG_KEY = 'kaoyan_gh_sync_cfg';
  var LAST_SYNC_KEY = 'kaoyan_gh_last_sync_v1';
  var DEFAULT_CFG = {
    owner: 'yuxiao-z',
    repo: 'obsidian-vault',
    branch: 'main',
    token: '',
  };
  var CLOUD_STATE_PATH = '考研驾驶舱/app/cockpit-cloud-state.json';

  function getStorage() {
    if (typeof window !== 'undefined' && window.KaoyanShared && window.KaoyanShared.storage) {
      return window.KaoyanShared.storage;
    }
    return {
      get: function (k, fb) {
        try {
          var v = window.localStorage.getItem(k);
          return v !== null ? v : fb;
        } catch (_) {
          return fb;
        }
      },
      set: function (k, v) {
        try {
          window.localStorage.setItem(k, String(v));
          return true;
        } catch (_) {
          return false;
        }
      },
      remove: function (k) {
        try { window.localStorage.removeItem(k); } catch (_) {}
      },
    };
  }

  function utf8ToBase64(str) {
    var input = String(str == null ? '' : str);
    var encoder = new TextEncoder();
    var bytes = encoder.encode(input);
    var chunks = [];
    var chunkSize = 0x8000;
    for (var i = 0; i < bytes.length; i += chunkSize) {
      var slice = bytes.subarray(i, i + chunkSize);
      chunks.push(String.fromCharCode.apply(null, slice));
    }
    return btoa(chunks.join(''));
  }

  function base64ToUtf8(b64) {
    var clean = String(b64 == null ? '' : b64).replace(/\s+/g, '');
    var binary = atob(clean);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }

  function encodeRepoPath(p) {
    return String(p || '')
      .split('/')
      .filter(Boolean)
      .map(encodeURIComponent)
      .join('/');
  }

  function sanitizePayloadForCloud(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    var clone;
    try {
      clone = JSON.parse(JSON.stringify(payload));
    } catch (_) {
      return payload;
    }
    if (clone && clone.questSnapshot && clone.questSnapshot.localStorage && typeof clone.questSnapshot.localStorage === 'object') {
      delete clone.questSnapshot.localStorage[CFG_KEY];
      delete clone.questSnapshot.localStorage[LAST_SYNC_KEY];
    }
    return clone;
  }

  function normalizeConfig(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var owner = String(raw.owner || '').trim();
    var repo = String(raw.repo || '').trim();
    var branch = String(raw.branch || '').trim() || 'main';
    var token = String(raw.token || '').trim();
    if (!owner || !repo || !branch || !token) return null;
    return { owner: owner, repo: repo, branch: branch, token: token };
  }

  function getConfig() {
    var store = getStorage();
    var raw = store.get(CFG_KEY, '');
    if (!raw) return null;
    try {
      return normalizeConfig(JSON.parse(raw));
    } catch (_) {
      return null;
    }
  }

  function saveConfig(cfg) {
    var norm = normalizeConfig(cfg);
    if (!norm) {
      throw new Error('请填写完整的 Owner、Repo、Branch 和 GitHub Token');
    }
    var store = getStorage();
    store.set(CFG_KEY, JSON.stringify(norm));
    return norm;
  }

  function clearConfig() {
    var store = getStorage();
    store.remove(CFG_KEY);
    store.remove(LAST_SYNC_KEY);
  }

  function getLastSyncMeta() {
    var store = getStorage();
    var raw = store.get(LAST_SYNC_KEY, '');
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.time) {
        return {
          time: String(parsed.time),
          action: String(parsed.action || ''),
          device: String(parsed.device || ''),
        };
      }
    } catch (_) {}
    return null;
  }

  function saveLastSyncMeta(action, device) {
    var meta = {
      time: new Date().toISOString(),
      action: String(action || ''),
      device: String(device || ''),
    };
    getStorage().set(LAST_SYNC_KEY, JSON.stringify(meta));
    return meta;
  }

  function ghHeaders(token, withJsonBody) {
    var h = {
      Authorization: 'Bearer ' + token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (withJsonBody) {
      h['Content-Type'] = 'application/json';
    }
    return h;
  }

  function formatApiError(status, detail) {
    if (status === 401) {
      return 'Token 无效或已过期（401），请重新生成包含 repo 权限的 Token';
    }
    if (status === 403) {
      return '权限不足或触发频率限制（403），请确认 Token 勾选了 repo 权限' + (detail ? '：' + detail : '');
    }
    if (status === 404) {
      return '未找到目标仓库或无权访问（404），请检查 Owner/Repo 是否正确且 Token 有权限';
    }
    return 'GitHub 接口请求失败（HTTP ' + status + '）' + (detail ? '：' + detail : '');
  }

  async function safeFetch(url, options) {
    try {
      return await fetch(url, options);
    } catch (err) {
      throw new Error('网络连接失败，请检查网络或代理设置：' + ((err && err.message) || err));
    }
  }

  async function readErrorMessage(res) {
    try {
      var data = await res.json();
      if (data && typeof data.message === 'string') return data.message;
    } catch (_) {}
    return '';
  }

  async function testConnection(cfgOverride) {
    var cfg = cfgOverride ? normalizeConfig(cfgOverride) : getConfig();
    if (!cfg) throw new Error('尚未配置 GitHub 同步信息');
    var url = 'https://api.github.com/repos/' + encodeURIComponent(cfg.owner) + '/' + encodeURIComponent(cfg.repo);
    var res = await safeFetch(url, {
      method: 'GET',
      headers: ghHeaders(cfg.token, false),
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(formatApiError(res.status, await readErrorMessage(res)));
    }
    var data = await res.json();
    return {
      ok: true,
      private: Boolean(data && data.private),
      fullName: (data && data.full_name) || (cfg.owner + '/' + cfg.repo),
    };
  }

  async function fetchFileMeta(cfg) {
    var encodedPath = encodeRepoPath(CLOUD_STATE_PATH);
    var url = 'https://api.github.com/repos/' +
      encodeURIComponent(cfg.owner) + '/' +
      encodeURIComponent(cfg.repo) + '/contents/' + encodedPath +
      '?ref=' + encodeURIComponent(cfg.branch);
    var res = await safeFetch(url, {
      method: 'GET',
      headers: ghHeaders(cfg.token, false),
      cache: 'no-store',
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(formatApiError(res.status, await readErrorMessage(res)));
    }
    return await res.json();
  }

  async function putFileContent(cfg, contentB64, message, sha) {
    var encodedPath = encodeRepoPath(CLOUD_STATE_PATH);
    var url = 'https://api.github.com/repos/' +
      encodeURIComponent(cfg.owner) + '/' +
      encodeURIComponent(cfg.repo) + '/contents/' + encodedPath;
    var body = {
      message: message,
      content: contentB64,
      branch: cfg.branch,
    };
    if (sha) body.sha = sha;
    return safeFetch(url, {
      method: 'PUT',
      headers: ghHeaders(cfg.token, true),
      body: JSON.stringify(body),
    });
  }

  async function pushSnapshot(payload, deviceLabel) {
    var cfg = getConfig();
    if (!cfg) throw new Error('请先配置 GitHub Token 并点击「保存并测试连接」');
    var clean = sanitizePayloadForCloud(payload);
    if (!clean || typeof clean !== 'object') {
      throw new Error('待上传的快照数据无效');
    }
    var jsonStr = JSON.stringify(clean, null, 2);
    var sizeBytes = new TextEncoder().encode(jsonStr).length;
    var contentB64 = utf8ToBase64(jsonStr);
    var device = String(deviceLabel || 'web').slice(0, 40);
    var msg = 'chore(cockpit): sync state from ' + device + ' (' + new Date().toISOString().slice(0, 16).replace('T', ' ') + 'Z)';

    var existing = await fetchFileMeta(cfg);
    var sha = existing && existing.sha ? existing.sha : undefined;
    var res = await putFileContent(cfg, contentB64, msg, sha);

    if (res.status === 409) {
      var refreshed = await fetchFileMeta(cfg);
      sha = refreshed && refreshed.sha ? refreshed.sha : undefined;
      res = await putFileContent(cfg, contentB64, msg, sha);
    }

    if (!res.ok) {
      throw new Error(formatApiError(res.status, await readErrorMessage(res)));
    }

    var saved = await res.json();
    saveLastSyncMeta('push', device);
    return {
      sha: (saved && saved.content && saved.content.sha) || '',
      sizeBytes: sizeBytes,
    };
  }

  async function pullSnapshot() {
    var cfg = getConfig();
    if (!cfg) throw new Error('请先配置 GitHub Token 并点击「保存并测试连接」');
    var data = await fetchFileMeta(cfg);
    if (!data) {
      throw new Error('云端尚无同步快照，请先在另一台设备点击「上传进度到云端」');
    }
    var rawB64 = typeof data.content === 'string' ? data.content : '';
    if (!rawB64.trim() && data.sha) {
      var blobUrl = 'https://api.github.com/repos/' +
        encodeURIComponent(cfg.owner) + '/' +
        encodeURIComponent(cfg.repo) + '/git/blobs/' + encodeURIComponent(data.sha);
      var blobRes = await safeFetch(blobUrl, {
        method: 'GET',
        headers: ghHeaders(cfg.token, false),
        cache: 'no-store',
      });
      if (!blobRes.ok) {
        throw new Error(formatApiError(blobRes.status, await readErrorMessage(blobRes)));
      }
      var blobData = await blobRes.json();
      rawB64 = (blobData && typeof blobData.content === 'string') ? blobData.content : '';
    }
    if (!rawB64.trim()) {
      throw new Error('云端快照内容为空，无法解析');
    }

    var parsed;
    try {
      parsed = JSON.parse(base64ToUtf8(rawB64));
    } catch (err) {
      throw new Error('云端快照 JSON 解析失败：' + ((err && err.message) || err));
    }
    if (!parsed || typeof parsed !== 'object' || (!parsed.questSnapshot && !parsed.handbookStorage && !parsed.localCheckins && !parsed.englishStorage && !parsed.weeklyFeedback)) {
      throw new Error('云端快照格式不兼容，缺少有效进度数据');
    }
    return {
      payload: parsed,
      sha: data.sha || '',
      size: typeof data.size === 'number' ? data.size : 0,
    };
  }

  var api = {
    CFG_KEY: CFG_KEY,
    LAST_SYNC_KEY: LAST_SYNC_KEY,
    DEFAULT_CFG: DEFAULT_CFG,
    CLOUD_STATE_PATH: CLOUD_STATE_PATH,
    utf8ToBase64: utf8ToBase64,
    base64ToUtf8: base64ToUtf8,
    sanitizePayloadForCloud: sanitizePayloadForCloud,
    getConfig: getConfig,
    saveConfig: saveConfig,
    clearConfig: clearConfig,
    getLastSyncMeta: getLastSyncMeta,
    saveLastSyncMeta: saveLastSyncMeta,
    testConnection: testConnection,
    pushSnapshot: pushSnapshot,
    pullSnapshot: pullSnapshot,
  };

  if (typeof window !== 'undefined') {
    window.KaoyanGhSync = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();
