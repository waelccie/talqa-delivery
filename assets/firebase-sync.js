/* طلقة Talqa — مزامنة فاير بيز (Firestore)
   يزامن مفاتيح localStorage المختارة مع مجموعة talqa_state في مشروع
   Wael (talqa-6b8ab)، مستند لكل مفتاح: {value, encoding, updatedAt, source}.
   - القيم الكبيرة (مثل talqa_state_v1 وفيه 3406 صنفًا ≈1.36MB) تُضغط
     gzip+base64 قبل الرفع حتى لا تتجاوز حد مستند Firestore ‏(1MB).
   - لا تُزامَن أبدًا: talqa_users (بصمات كلمات السر)، talqa_contracts
     (صور بطاقات/رخص)، talqa_session، talqa_courier، talqa_backup_meta،
     وأعلام البذور.
   - لو فاير بيز غير متاح أو القواعد تمنع الوصول، يكمل النموذج الأولي
     العمل من localStorage كما هو، وتظهر الحالة في لوحة التحكم.
   المصادقة (Auth): تسجيل دخول بالإيميل/كلمة السر للأدمن والمطاعم
   والسائقين عبر TalqaFirebase.signIn/signOut، وحالة الجلسة في
   TalqaFirebase.auth. على صفحات العميل/الرئيسية فقط، لو لا يوجد
   مستخدم مسجل، يُنشأ دخول مجهول (Anonymous) حتى تستمر كتابة
   الطلبات بعد قفل قواعد Firestore — يتطلب تفعيل مزوّد Anonymous
   في Firebase Console قبل نشر القواعد المقفلة. كلمات السر لا
   تُحفظ أبدًا في أي مكان هنا. */
(function () {
  "use strict";

  var SYNC_KEYS = [
    "talqa_state_v1",    /* الأصناف + الطلبات (أصناف المنيو هنا) */
    "talqa_restaurants", /* المطاعم وفروعها */
    "talqa_categories",  /* التصنيفات */
    "talqa_settings",    /* الإعدادات */
    "talqa_locations"    /* الدولة/المحافظات/الأحياء */
  ];
  var COLLECTION = "talqa_state";
  var MAX_DOC_VALUE = 900 * 1024;   /* حد أمان تحت 1MB لمستند Firestore */
  var COMPRESS_OVER = 180 * 1024;   /* اضغط ما هو أكبر من هذا */
  var META_KEY = "talqa_fb_meta";       /* علامات آخر مزامنة (محلي فقط) */
  var DEVICE_KEY = "talqa_fb_device";   /* معرف هذا الجهاز (محلي فقط) */
  var RELOAD_FLAG = "talqa_fb_reloaded_v1";
  var SDK_BASE = "https://www.gstatic.com/firebasejs/10.14.1/";
  /* أعلام بذور تُضبط عند استلام بيانات بعيدة حتى لا تعيد البذور
     زرع ما حذفه المستخدم أو تستبدل البيانات الأحدث. */
  var SEED_FLAGS = [
    "talqa_seed_giza_restaurants_v1", "talqa_seed_giza_restaurants_v2",
    "talqa_seed_giza_restaurants_v3", "talqa_seed_giza_restaurants_v5",
    "talqa_seed_menu_items_v1", "talqa_seed_hadramawt_v1",
    "talqa_seed_hadramawt_img_v2", "talqa_purge_restaurants_items_v1",
    "talqa_seed_alkharj_restaurants_v1"
  ];

  /* ---------- أدوات نقية (قابلة للاختبار في Node) ---------- */
  function hashStr(s) {
    var h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = (h * 0x01000193) >>> 0;
    }
    return s.length + ":" + h.toString(36);
  }
  function byteLen(s) {
    return typeof TextEncoder !== "undefined"
      ? new TextEncoder().encode(s).length
      : unescape(encodeURIComponent(s)).length;
  }
  function bytesToB64(bytes) {
    var bin = "";
    for (var i = 0; i < bytes.length; i += 0x8000)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function b64ToBytes(b64) {
    var bin = atob(b64), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  /* encodeValue(raw) -> Promise<{value, encoding}> أو null لو أكبر من الحد */
  function encodeValue(raw) {
    var bytes = byteLen(raw);
    if (bytes <= COMPRESS_OVER)
      return Promise.resolve({ value: raw, encoding: "plain", bytes: bytes });
    if (typeof CompressionStream === "undefined") {
      if (bytes > MAX_DOC_VALUE) return Promise.resolve(null);
      return Promise.resolve({ value: raw, encoding: "plain", bytes: bytes });
    }
    var stream = new Blob([raw]).stream()
      .pipeThrough(new CompressionStream("gzip"));
    return new Response(stream).arrayBuffer().then(function (buf) {
      var b64 = bytesToB64(new Uint8Array(buf));
      if (b64.length > MAX_DOC_VALUE) return null;
      return { value: b64, encoding: "gzip-base64", bytes: bytes };
    });
  }
  function decodeValue(value, encoding) {
    if (encoding !== "gzip-base64") return Promise.resolve(value);
    if (typeof DecompressionStream === "undefined")
      return Promise.reject(new Error("no DecompressionStream"));
    var stream = new Blob([b64ToBytes(value)]).stream()
      .pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).text();
  }
  /* رسائل خطأ المصادقة بالعربية */
  function authErrorArabic(code) {
    var map = {
      "auth/invalid-credential": "الإيميل أو كلمة السر غلط.",
      "auth/wrong-password": "كلمة السر غلط.",
      "auth/user-not-found": "لا يوجد حساب بهذا الإيميل.",
      "auth/invalid-email": "صيغة الإيميل غير صحيحة.",
      "auth/user-disabled": "هذا الحساب موقوف.",
      "auth/too-many-requests": "محاولات كثيرة، استنى شوية وحاول تاني.",
      "auth/network-request-failed": "لا يوجد اتصال بالإنترنت.",
      "auth/operation-not-allowed": "تسجيل الدخول غير مفعّل في فاير بيز.",
      "auth/admin-restricted-operation": "الدخول المجهول غير مفعّل في فاير بيز."
    };
    return map[code] || "حصلت مشكلة في تسجيل الدخول، حاول تاني.";
  }
  /* صفحات العميل فقط يُسمح فيها بالدخول المجهول */
  function isCustomerPage(pathname) {
    return /(^|\/)customer\.html$/.test(pathname || "") ||
           /(^|\/)index\.html$/.test(pathname || "") ||
           pathname === "/" || pathname === "";
  }
  function shouldAnonymous(pathname, user) {
    return isCustomerPage(pathname) && !user;
  }
  /* قرار المزامنة لمفتاح واحد عند التحميل */
  function decideSync(o) {
    if (!o.hasRemote) return o.hasLocal ? "push-local" : "none";
    if (o.remoteSource === o.deviceId) return "none"; /* صدى كتابتنا */
    var localDirty = o.hasLocal && o.markerHash && o.localHash !== o.markerHash;
    if (o.remoteTs > (o.markerTs || 0)) return "apply-remote"; /* الأحدث يكسب */
    if (localDirty) return "push-local"; /* تعديل محلي غير مرفوع */
    if (!o.markerTs && o.hasLocal && o.localHash !== o.remoteHash)
      return "apply-remote"; /* أول مرة على هذا الجهاز: البعيد هو المرجع */
    return "none";
  }

  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      SYNC_KEYS: SYNC_KEYS, MAX_DOC_VALUE: MAX_DOC_VALUE,
      hashStr: hashStr, byteLen: byteLen,
      encodeValue: encodeValue, decodeValue: decodeValue,
      decideSync: decideSync, authErrorArabic: authErrorArabic,
      isCustomerPage: isCustomerPage, shouldAnonymous: shouldAnonymous
    };
  }
  if (typeof window === "undefined" || typeof document === "undefined") return;

  /* ---------- حالة عامة ---------- */
  var config = (typeof firebaseConfig !== "undefined") ? firebaseConfig : null;
  var api = {
    status: "connecting", lastSync: null,
    projectId: config ? config.projectId : null,
    skipped: [], error: null,
    /* حالة المصادقة: {user, uid, email, isAnonymous, ready} */
    auth: { user: null, uid: null, email: null, isAnonymous: false, ready: false }
  };
  window.TalqaFirebase = api;

  /* ---------- المصادقة ---------- */
  var auth = null;             /* firebase.auth() بعد تحميل SDK */
  var authReadyResolve = null;
  var authReady = new Promise(function (res) { authReadyResolve = res; });
  api.authReady = authReady;
  var anonAttempted = false;

  function setAuthUser(user) {
    api.auth.user = user || null;
    api.auth.uid = user ? user.uid : null;
    api.auth.email = user ? (user.email || null) : null;
    api.auth.isAnonymous = !!(user && user.isAnonymous);
    api.auth.ready = true;
    if (authReadyResolve) { authReadyResolve(api.auth); authReadyResolve = null; }
    try {
      window.dispatchEvent(new CustomEvent("talqa-auth-changed",
        { detail: { uid: api.auth.uid, email: api.auth.email,
                    isAnonymous: api.auth.isAnonymous } }));
    } catch (e) {}
    renderPill();
  }
  function authLabel() {
    if (!api.auth.ready) return "المصادقة: جارٍ التحقق…";
    if (api.auth.email) return "مسجل بفاير بيز: " + api.auth.email;
    if (api.auth.isAnonymous) return "مسجل كزائر مجهول";
    return "غير مسجل بفاير بيز";
  }
  /* دخول مجهول لصفحات العميل فقط، مرة واحدة، وبدون كسر التجربة
     لو مزوّد Anonymous غير مفعّل بعد في الكونسول. */
  function ensureAnonymous() {
    if (!auth || !shouldAnonymous(location.pathname, api.auth.user))
      return Promise.resolve(api.auth);
    if (anonAttempted) return authReady;
    anonAttempted = true;
    return auth.signInAnonymously().then(function () { return api.auth; })
      .catch(function (e) {
        console.warn("[TalqaFirebase] anonymous sign-in failed:",
          e && e.code, authErrorArabic(e && e.code));
        return api.auth; /* يكمل محليًا؛ القواعد الحالية مفتوحة */
      });
  }
  /* قبل أي كتابة: لو لا مستخدم وعلى صفحة عميل، جرّب الدخول المجهول
     حتى لا تُرفض كتابة الطلبات بعد قفل القواعد. */
  function ensureAuthForWrite() {
    if (!auth) return Promise.resolve(api.auth);
    return authReady.then(function () { return ensureAnonymous(); });
  }
  api.ensureAuthForWrite = ensureAuthForWrite;
  api.signIn = function (email, password) {
    return authReady.then(function () {
      if (!auth) {
        var err = new Error("فاير بيز لسه بيتحمّل، استنى ثواني وحاول تاني.");
        err.code = "auth/not-ready"; throw err;
      }
      return auth.signInWithEmailAndPassword(
        String(email || "").trim(), String(password || ""));
    }).then(function (cred) {
      setAuthUser(cred.user);
      return api.auth;
    }).catch(function (e) {
      var err = new Error(authErrorArabic(e && e.code));
      err.code = (e && e.code) || "auth/unknown";
      throw err;
    });
  };
  api.signOut = function () {
    if (!auth) return Promise.resolve(api.auth);
    anonAttempted = false;
    return auth.signOut().then(function () {
      /* onAuthStateChanged قد يكون رجّعنا زائرًا مجهولًا خلاص؛
         لا نمسحه. على صفحة العميل نرجع مجهولين حتى تستمر الطلبات */
      if (!api.auth.isAnonymous) setAuthUser(null);
      return ensureAnonymous();
    }).catch(function () { return api.auth; });
  };

  var origSet = Storage.prototype.setItem;
  var origGet = Storage.prototype.getItem;
  function lsGet(k) { try { return origGet.call(localStorage, k); } catch (e) { return null; } }
  function lsSet(k, v) { try { origSet.call(localStorage, k, v); } catch (e) { /* ممتلئ */ } }

  var deviceId = lsGet(DEVICE_KEY);
  if (!deviceId) {
    deviceId = "dev-" + Math.random().toString(36).slice(2, 10) +
               Date.now().toString(36);
    lsSet(DEVICE_KEY, deviceId);
  }
  function loadMeta() {
    try { return JSON.parse(lsGet(META_KEY) || "{}") || {}; }
    catch (e) { return {}; }
  }
  function saveMeta(m) { lsSet(META_KEY, JSON.stringify(m)); }

  /* ---------- شارة الحالة في لوحة التحكم فقط ---------- */
  var pill = null;
  function renderPill() {
    if (!/admin/.test(location.pathname)) return;
    if (!pill) {
      pill = document.createElement("div");
      pill.id = "talqaFbPill";
      pill.setAttribute("dir", "rtl");
      pill.style.cssText = "position:fixed;bottom:12px;inset-inline-start:12px;" +
        "z-index:9999;padding:5px 12px;border-radius:999px;font-size:12.5px;" +
        "font-weight:700;font-family:inherit;box-shadow:0 2px 8px rgba(0,0,0,.18);" +
        "background:#868e96;color:#fff;pointer-events:none";
      (document.body || document.documentElement).appendChild(pill);
    }
    var map = {
      synced:     ["متصل بفاير بيز", "#2b8a3e"],
      connecting: ["جارٍ الاتصال بفاير بيز…", "#e67700"],
      denied:     ["غير متصل", "#c92a2a"],
      offline:    ["غير متصل", "#868e96"],
      error:      ["غير متصل", "#c92a2a"]
    };
    var m = map[api.status] || map.offline;
    pill.textContent = "● " + m[0] +
      (api.skipped.length ? " (مفتاح كبير لم يُزامَن)" : "");
    pill.style.background = m[1];
    pill.title = "Firebase: " + (api.projectId || "") +
      " — " + authLabel() +
      (api.lastSync ? " — آخر مزامنة " + new Date(api.lastSync).toLocaleTimeString("ar-EG") : "") +
      (api.error ? " — " + api.error : "");
  }
  function setStatus(s, err) {
    api.status = s;
    if (err) api.error = String(err && err.message || err);
    if (s === "synced") { api.lastSync = Date.now(); api.error = null; }
    renderPill();
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", renderPill);
  else renderPill();

  if (!config) { setStatus("error", "firebase-config.js غير محمّل"); return; }

  /* ---------- اعتراض الكتابة المحلية ---------- */
  var pending = {};       /* key -> true بانتظار الرفع */
  var pushTimer = null;
  var initialDone = false;
  var db = null;

  Storage.prototype.setItem = function (k, v) {
    origSet.call(this, k, v);
    if (this === localStorage && SYNC_KEYS.indexOf(k) !== -1) {
      pending[k] = true;
      schedulePush();
    }
  };
  function schedulePush() {
    if (!initialDone) return; /* لا نرفع قبل فحص البعيد أولًا */
    clearTimeout(pushTimer);
    pushTimer = setTimeout(flushPush, 2000);
  }
  function flushPush() {
    if (!db) return;
    var keys = Object.keys(pending);
    keys.forEach(function (k) { delete pending[k]; pushKey(k); });
  }
  function pushKey(key) {
    var raw = lsGet(key);
    if (raw == null) return Promise.resolve(false);
    return ensureAuthForWrite().then(function () {
      return encodeValue(raw);
    }).then(function (enc) {
      if (!enc) {
        if (api.skipped.indexOf(key) === -1) api.skipped.push(key);
        console.warn("[TalqaFirebase] تخطي " + key + ": أكبر من حد Firestore");
        renderPill();
        return false;
      }
      var now = Date.now();
      return db.collection(COLLECTION).doc(key).set({
        value: enc.value,
        encoding: enc.encoding,
        bytes: enc.bytes,
        updatedAt: now,
        serverUpdatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        source: deviceId
      }).then(function () {
        var meta = loadMeta();
        meta[key] = { ts: now, hash: hashStr(raw) };
        saveMeta(meta);
        api.skipped = api.skipped.filter(function (x) { return x !== key; });
        setStatus("synced");
        return true;
      });
    }).catch(function (e) { handleError(e); pending[key] = true; return false; });
  }
  function handleError(e) {
    var code = e && e.code || "";
    if (code === "permission-denied") setStatus("denied", e);
    else if (!navigator.onLine) setStatus("offline", e);
    else setStatus("error", e);
    console.warn("[TalqaFirebase]", code, e && e.message);
  }

  /* ---------- تطبيق بيانات بعيدة محليًا ---------- */
  function applyRemote(key, raw, remoteTs) {
    lsSet(key, raw);
    if (key === "talqa_state_v1" || key === "talqa_restaurants")
      SEED_FLAGS.forEach(function (f) { lsSet(f, "1"); });
    if (key === "talqa_restaurants") {
      /* لو النسخة البعيدة لسه من قبل مطاعم الخرج، اسمح بزرعها بعد إعادة التحميل
         بدل ما تضيع؛ ولو موجودة أصلًا يفضل علم الزرع مضبوطًا. */
      var hasAlKharj = false;
      try {
        var remoteRests = JSON.parse(raw);
        hasAlKharj = Array.isArray(remoteRests) && remoteRests.some(function (r) {
          return r && /^KHJ-\d{3}$/.test(String(r.code || ""));
        });
      } catch (e) {}
      if (!hasAlKharj) {
        try { localStorage.removeItem("talqa_seed_alkharj_restaurants_v1"); } catch (e) {}
      }
    }
    var meta = loadMeta();
    meta[key] = { ts: remoteTs, hash: hashStr(raw) };
    saveMeta(meta);
    delete pending[key];
  }
  function maybeReload() {
    var flagged = false;
    try { flagged = !!sessionStorage.getItem(RELOAD_FLAG); } catch (e) {}
    if (flagged) return; /* منع حلقة إعادة التحميل */
    try { sessionStorage.setItem(RELOAD_FLAG, "1"); } catch (e) {}
    location.reload();
  }
  function userIsEditing() {
    var el = document.activeElement;
    return el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
  }

  /* ---------- تحميل SDK ثم المزامنة الأولى ---------- */
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = src; s.onload = resolve; s.onerror = reject;
      document.head.appendChild(s);
    });
  }
  var sdkReady = (typeof firebase !== "undefined" && firebase.firestore && firebase.auth)
    ? Promise.resolve()
    : loadScript(SDK_BASE + "firebase-app-compat.js")
        .then(function () {
          return Promise.all([
            loadScript(SDK_BASE + "firebase-firestore-compat.js"),
            loadScript(SDK_BASE + "firebase-auth-compat.js")
          ]);
        });

  var timeout = new Promise(function (_, reject) {
    setTimeout(function () { reject(new Error("timeout")); }, 12000);
  });

  Promise.race([sdkReady, timeout]).then(function () {
    if (!firebase.apps.length) firebase.initializeApp(config);
    db = firebase.firestore();
    try {
      auth = firebase.auth();
      auth.onAuthStateChanged(function (user) {
        setAuthUser(user);
        if (!user) ensureAnonymous();
      });
    } catch (e) {
      console.warn("[TalqaFirebase] auth init failed", e);
      setAuthUser(null);
    }
    /* جلب كل مستند لوحده: قواعد الأمان تسمح بقراءة مفاتيح محددة
       ولا تسمح بسرد المجموعة كلها */
    return Promise.race([
      Promise.all(SYNC_KEYS.map(function (key) {
        return db.collection(COLLECTION).doc(key).get();
      })), timeout
    ]);
  }).then(function (snap) {
    var remote = {};
    snap.forEach(function (doc) { if (doc.exists) remote[doc.id] = doc.data(); });
    var meta = loadMeta();
    var applied = false;
    var jobs = SYNC_KEYS.map(function (key) {
      var doc = remote[key];
      var local = lsGet(key);
      var m = meta[key] || {};
      /* بصمة البعيد تُحسب بعد فك الضغط فقط عند الحاجة للمقارنة */
      var decide = function (remoteRaw) {
        return decideSync({
          hasRemote: !!doc, hasLocal: local != null,
          remoteTs: doc ? (doc.updatedAt || 0) : 0,
          remoteSource: doc ? doc.source : null,
          deviceId: deviceId, markerTs: m.ts || 0,
          markerHash: m.hash || null,
          localHash: local != null ? hashStr(local) : null,
          remoteHash: remoteRaw != null ? hashStr(remoteRaw) : null
        });
      };
      if (!doc) {
        return decide(null) === "push-local" ? pushKey(key) : null;
      }
      return decodeValue(doc.value, doc.encoding).then(function (raw) {
        var action = decide(raw);
        if (action === "apply-remote" && raw !== local) {
          applyRemote(key, raw, doc.updatedAt || Date.now());
          applied = true;
        } else if (action === "push-local") {
          return pushKey(key);
        } else if (doc.source === deviceId || raw === local) {
          var mm = loadMeta();
          mm[key] = { ts: doc.updatedAt || m.ts || 0, hash: hashStr(raw) };
          saveMeta(mm);
        }
        return null;
      }).catch(function (e) { console.warn("[TalqaFirebase] decode", key, e); });
    });
    return Promise.all(jobs).then(function () { return applied; });
  }).then(function (applied) {
    initialDone = true;
    setStatus("synced");
    if (applied) { maybeReload(); return; }
    try { sessionStorage.removeItem(RELOAD_FLAG); } catch (e) {}
    flushPush();
    listenLive();
  }).catch(function (e) {
    initialDone = true; /* النموذج يكمل محليًا؛ الرفع يُعاد عند عودة الاتصال */
    if (!api.auth.ready) setAuthUser(null);
    handleError(e);
  });

  /* ---------- تحديثات حية من أجهزة أخرى ---------- */
  function listenLive() {
    try {
      SYNC_KEYS.forEach(function (key) {
       db.collection(COLLECTION).doc(key).onSnapshot(function (snap) {
          if (!snap.exists) return;
          var doc = snap.data();
          if (!doc || doc.source === deviceId) return; /* صدى كتابتنا */
          var meta = loadMeta(), m = meta[key] || {};
          if ((doc.updatedAt || 0) <= (m.ts || 0)) return;
          decodeValue(doc.value, doc.encoding).then(function (raw) {
            if (raw === lsGet(key)) return;
            applyRemote(key, raw, doc.updatedAt || Date.now());
            setStatus("synced");
            if (!userIsEditing()) maybeReload();
            /* لو المستخدم يكتب في نموذج، البيانات محفوظة وتظهر
               عند تحديث الصفحة يدويًا حتى لا يضيع ما كتبه. */
          }).catch(function (e) { console.warn("[TalqaFirebase] live", e); });
       }, handleError);
      });
    } catch (e) { handleError(e); }
  }

  window.addEventListener("online", function () {
    if (db && Object.keys(pending).length) flushPush();
  });
})();
