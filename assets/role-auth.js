/* طلقة Talqa — تسجيل دخول الكاشير والسائق باسم مستخدم وكلمة سر
   الكاشير: اسم مستخدم + كلمة سر من بيانات المطعم (username/passwordHash
   اللي الأدمن بيحددهم في لوحة التحكم لكل مطعم).
   السائق: اسم مستخدم + كود موظف + كلمة سر، والحسابات بتتدار من
   الأدمن (قسم «حسابات السائقين») وتتخزن محليًا في talqa_drivers —
   مش بتتزامن فاير بيز عشان بصمات كلمات السر ما تتنشرش.
   كلمات السر ما بتتخزنش صريحة أبدًا: بصمة SHA-256 بس (نفس أسلوب الأدمن). */
(function (global) {
  "use strict";
  var DRIVERS_KEY = "talqa_drivers";
  var CASHIER_SESSION_KEY = "talqa_cashier_session";
  var DRIVER_SESSION_KEY = "talqa_driver_session";
  var USERNAME_RE = /^[\u0600-\u06FFA-Za-z0-9._-]+$/;
  var EMPLOYEE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  var VEHICLE_TYPES = { car: "سيارة", motorcycle: "موتوسيكل", bicycle: "عجلة", scooter: "سكوتر" };
  /* صورة السائق: data URL صغيرة (بعد التصغير) محفوظة مع حسابه المحلي بس */
  var PHOTO_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
  var PHOTO_MAX_CHARS = 300000;
  function validDriverPhoto(photo) {
    return photo === "" || (typeof photo === "string" && photo.length <= PHOTO_MAX_CHARS && PHOTO_RE.test(photo));
  }
  /* تصغير صورة مرفوعة لمربع 256×256 JPEG عشان ما تملاش التخزين المحلي */
  function processDriverPhoto(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !/^image\//.test(file.type || "")) { reject(new Error("اختار ملف صورة للسائق.")); return; }
      if (file.size > 8 * 1024 * 1024) { reject(new Error("الصورة كبيرة أوي (أكتر من 8 ميجا) — اختار صورة أصغر.")); return; }
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        try {
          var size = 256, side = Math.min(img.naturalWidth, img.naturalHeight);
          var canvas = document.createElement("canvas"); canvas.width = size; canvas.height = size;
          var ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, size, size);
          ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
          URL.revokeObjectURL(url);
          resolve(canvas.toDataURL("image/jpeg", 0.82));
        } catch (e) { URL.revokeObjectURL(url); reject(new Error("ما قدرناش نقرا الصورة دي — جرّب صورة تانية.")); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("ما قدرناش نقرا الصورة دي — جرّب صورة تانية.")); };
      img.src = url;
    });
  }
  /* تحديث صورة سائق موجود (السائق نفسه من تطبيقه أو الأدمن) */
  function updateDriverPhoto(drivers, id, photo) {
    if (!validDriverPhoto(photo)) throw new Error("صورة السائق غير صالحة.");
    var list = (drivers || []).slice();
    var i = list.findIndex(function (d) { return String(d.id) === String(id); });
    if (i < 0) throw new Error("حساب السائق غير موجود.");
    list[i] = Object.assign({}, list[i], { photo: photo, updatedAt: new Date().toISOString() });
    return { drivers: list, driver: list[i] };
  }
  function vehicleLabel(type) { return VEHICLE_TYPES[type] || ""; }

  function djb2Hash(pw) {
    var h = 5381;
    for (var i = 0; i < pw.length; i++) h = ((h << 5) + h + pw.charCodeAt(i)) >>> 0;
    return "djb2:" + h.toString(16);
  }
  async function hashPassword(pw) {
    try {
      var buf = await global.crypto.subtle.digest("SHA-256", new TextEncoder().encode(pw));
      return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    } catch (e) { return djb2Hash(pw); }
  }
  async function verifyPassword(pw, stored) {
    if (!stored || !pw) return false;
    if (stored === await hashPassword(pw)) return true;
    return stored === djb2Hash(pw); // اتعملت في بيئة من غير SubtleCrypto
  }

  function normalizeUsername(u) { return String(u || "").trim().toLowerCase(); }
  function normalizeEmployeeCode(c) { return String(c || "").trim().toUpperCase(); }
  function fingerprint(passwordHash) { return String(passwordHash || "").slice(0, 16); }

  /* ---- الكاشير: حسابه هو حساب مطعمه ---- */
  function findCashierRestaurant(restaurants, username) {
    var u = normalizeUsername(username);
    if (!u) return null;
    return (restaurants || []).find(function (r) {
      return r && r.username && r.passwordHash && normalizeUsername(r.username) === u;
    }) || null;
  }
  async function authenticateCashier(restaurants, username, password) {
    var rest = findCashierRestaurant(restaurants, username);
    if (!rest) return null;
    return (await verifyPassword(password, rest.passwordHash)) ? rest : null;
  }
  function cashierSessionFor(rest) {
    return { restaurantId: String(rest.id), username: rest.username,
             restaurantName: rest.name || "", v: fingerprint(rest.passwordHash),
             loginAt: new Date().toISOString() };
  }
  /* الجلسة لسه صالحة؟ المطعم موجود، نفس اسم المستخدم، وكلمة السر ما اتغيرتش */
  function validCashierSession(restaurants, session) {
    if (!session || !session.restaurantId) return null;
    var rest = (restaurants || []).find(function (r) { return String(r.id) === String(session.restaurantId); });
    if (!rest || !rest.username || !rest.passwordHash) return null;
    if (normalizeUsername(rest.username) !== normalizeUsername(session.username)) return null;
    if (fingerprint(rest.passwordHash) !== session.v) return null;
    return rest;
  }

  /* ---- السائق: اسم مستخدم + كود موظف + كلمة سر ---- */
  function loadDrivers(storage) {
    try {
      var a = JSON.parse((storage || global.localStorage).getItem(DRIVERS_KEY) || "[]");
      return Array.isArray(a) ? a.filter(function (d) { return d && d.username && d.employeeCode; }) : [];
    } catch (e) { return []; }
  }
  function saveDrivers(drivers, storage) {
    (storage || global.localStorage).setItem(DRIVERS_KEY, JSON.stringify(drivers));
  }
  function nextEmployeeCode(drivers) {
    var max = 0;
    (drivers || []).forEach(function (d) {
      var m = /^DRV-(\d+)$/.exec(normalizeEmployeeCode(d.employeeCode));
      if (m) max = Math.max(max, parseInt(m[1], 10));
    });
    return "DRV-" + String(max + 1).padStart(3, "0");
  }
  /* إضافة/تعديل حساب سائق. passwordHash فاضية عند التعديل = كلمة السر زي ما هي.
     بيرمي Error برسالة عربي جاهزة للعرض لو البيانات ناقصة/مكررة. */
  function upsertDriver(drivers, input, passwordHash) {
    var list = (drivers || []).slice();
    var displayName = String(input.displayName || "").trim();
    var username = String(input.username || "").trim();
    var employeeCode = normalizeEmployeeCode(input.employeeCode);
    var phone = String(input.phone || "").trim();
    var vehicleType = String(input.vehicleType || "").trim().toLowerCase();
    if (vehicleType && !VEHICLE_TYPES[vehicleType])
      throw new Error("نوع المركبة لازم يكون: سيارة أو موتوسيكل أو عجلة أو سكوتر.");
    var active = input.active !== false;
    /* photo: undefined = سيب الصورة زي ما هي عند التعديل، "" = احذفها، data URL = صورة جديدة */
    var photo = input.photo === undefined ? undefined : String(input.photo || "");
    if (photo !== undefined && !validDriverPhoto(photo)) throw new Error("صورة السائق غير صالحة.");
    if (!displayName) throw new Error("اكتب اسم السائق.");
    if (!username) throw new Error("اكتب اسم مستخدم السائق.");
    if (!USERNAME_RE.test(username)) throw new Error("اسم المستخدم عربي أو إنجليزي وأرقام و . _ - بس، من غير مسافات.");
    if (!employeeCode) throw new Error("اكتب كود الموظف للسائق.");
    if (!EMPLOYEE_CODE_RE.test(employeeCode)) throw new Error("كود الموظف حروف إنجليزي وأرقام و . _ - بس، مثال: DRV-001.");
    var existing = input.id ? list.find(function (d) { return String(d.id) === String(input.id); }) : null;
    if (input.id && !existing) throw new Error("حساب السائق غير موجود.");
    if (!existing && !passwordHash) throw new Error("اكتب كلمة سر السائق الجديد.");
    if (list.some(function (d) { return d !== existing && normalizeUsername(d.username) === normalizeUsername(username); }))
      throw new Error("اسم المستخدم ده موجود بالفعل لسائق تاني.");
    if (list.some(function (d) { return d !== existing && normalizeEmployeeCode(d.employeeCode) === employeeCode; }))
      throw new Error("كود الموظف ده موجود بالفعل لسائق تاني.");
    var driver;
    if (existing) {
      driver = Object.assign({}, existing, { displayName: displayName, username: username,
        employeeCode: employeeCode, phone: phone, vehicleType: vehicleType || existing.vehicleType || "", active: active,
        photo: photo === undefined ? (existing.photo || "") : photo,
        passwordHash: passwordHash || existing.passwordHash, updatedAt: new Date().toISOString() });
      list[list.indexOf(existing)] = driver;
    } else {
      driver = { id: "drv" + Date.now(), displayName: displayName, username: username,
        employeeCode: employeeCode, phone: phone, vehicleType: vehicleType, active: active, photo: photo || "",
        passwordHash: passwordHash, createdAt: new Date().toISOString() };
      list.push(driver);
    }
    return { drivers: list, driver: driver };
  }
  async function authenticateDriver(drivers, username, employeeCode, password) {
    var u = normalizeUsername(username), code = normalizeEmployeeCode(employeeCode);
    if (!u || !code) return null;
    var driver = (drivers || []).find(function (d) {
      return d && d.active !== false && normalizeUsername(d.username) === u &&
             normalizeEmployeeCode(d.employeeCode) === code;
    });
    if (!driver) return null;
    return (await verifyPassword(password, driver.passwordHash)) ? driver : null;
  }
  function driverSessionFor(driver) {
    return { driverId: String(driver.id), username: driver.username,
             employeeCode: normalizeEmployeeCode(driver.employeeCode),
             displayName: driver.displayName || "", vehicleType: driver.vehicleType || "", v: fingerprint(driver.passwordHash),
             loginAt: new Date().toISOString() };
  }
  function validDriverSession(drivers, session) {
    if (!session || !session.driverId) return null;
    var driver = (drivers || []).find(function (d) { return String(d.id) === String(session.driverId); });
    if (!driver || driver.active === false) return null;
    if (normalizeUsername(driver.username) !== normalizeUsername(session.username)) return null;
    if (normalizeEmployeeCode(driver.employeeCode) !== normalizeEmployeeCode(session.employeeCode)) return null;
    if (fingerprint(driver.passwordHash) !== session.v) return null;
    return driver;
  }
  /* الطلب ده بتاع السائق ده؟ بالكود/اسم المستخدم، والطلبات القديمة بالاسم */
  function orderBelongsToDriver(order, driver) {
    if (!order || !driver) return false;
    if (order.courierCode) return normalizeEmployeeCode(order.courierCode) === normalizeEmployeeCode(driver.employeeCode);
    if (order.courierUsername) return normalizeUsername(order.courierUsername) === normalizeUsername(driver.username);
    return !!order.courier && order.courier === driver.displayName;
  }

  function readSession(key, storage) {
    try { return JSON.parse((storage || global.sessionStorage).getItem(key) || "null"); }
    catch (e) { return null; }
  }
  function writeSession(key, session, storage) {
    try { (storage || global.sessionStorage).setItem(key, JSON.stringify(session)); } catch (e) {}
  }
  function clearSession(key, storage) {
    try { (storage || global.sessionStorage).removeItem(key); } catch (e) {}
  }

  var api = {
    DRIVERS_KEY: DRIVERS_KEY, CASHIER_SESSION_KEY: CASHIER_SESSION_KEY,
    DRIVER_SESSION_KEY: DRIVER_SESSION_KEY, VEHICLE_TYPES: VEHICLE_TYPES, vehicleLabel: vehicleLabel,
    hashPassword: hashPassword, verifyPassword: verifyPassword,
    normalizeUsername: normalizeUsername, normalizeEmployeeCode: normalizeEmployeeCode,
    findCashierRestaurant: findCashierRestaurant, authenticateCashier: authenticateCashier,
    cashierSessionFor: cashierSessionFor, validCashierSession: validCashierSession,
    loadDrivers: loadDrivers, saveDrivers: saveDrivers, nextEmployeeCode: nextEmployeeCode,
    validDriverPhoto: validDriverPhoto, processDriverPhoto: processDriverPhoto, updateDriverPhoto: updateDriverPhoto,
    upsertDriver: upsertDriver, authenticateDriver: authenticateDriver,
    driverSessionFor: driverSessionFor, validDriverSession: validDriverSession,
    orderBelongsToDriver: orderBelongsToDriver,
    readSession: readSession, writeSession: writeSession, clearSession: clearSession
  };
  global.TalqaRoleAuth = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
