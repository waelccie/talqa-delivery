/* طلقة Talqa — تسجيل دخول المطعم والكاشير والسائق باسم مستخدم وكلمة سر
   المطعم (صفحة المطعم): username/passwordHash اللي الأدمن بيحددهم لكل مطعم.
   الكاشير: حساب منفصل cashierUsername/cashierPasswordHash من بيانات المطعم،
   ولو الأدمن ما حددهمش بيرجع لبيانات المطعم نفسها (fallback) عشان الحسابات
   القديمة تفضل شغالة. جلسة المطعم وجلسة الكاشير منفصلين تمامًا.
   السائق: اسم مستخدم + كود موظف + كلمة سر، والحسابات بتتدار من
   الأدمن (قسم «حسابات السائقين») وتتخزن محليًا في talqa_drivers —
   مش بتتزامن فاير بيز عشان بصمات كلمات السر ما تتنشرش.
   كلمات السر ما بتتخزنش صريحة أبدًا: بصمة SHA-256 بس (نفس أسلوب الأدمن).
   موظفو المطعم: أدمن المطعم (حساب المطعم نفسه) يعمل أسماء مستخدمين
   لموظفيه من صفحة المطعم ويعطي كل واحد صلاحياته قسم قسم:
   مشاهدة / إضافة / تعديل / حذف. الموظف بيدخل من نفس دخول المطعم
   وبيشوف صفحة المطعم بالصلاحيات اللي اتحددت له بس. الكاشير منفصل. */
(function (global) {
  "use strict";
  var DRIVERS_KEY = "talqa_drivers";
  var RESTAURANT_SESSION_KEY = "talqa_restaurant_session";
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

  /* ---- المطعم: صفحة المطعم بحساب المطعم نفسه بس ---- */
  function findRestaurantAccount(restaurants, username) {
    var u = normalizeUsername(username);
    if (!u) return null;
    return (restaurants || []).find(function (r) {
      return r && r.username && r.passwordHash && normalizeUsername(r.username) === u;
    }) || null;
  }
  async function authenticateRestaurant(restaurants, username, password) {
    var rest = findRestaurantAccount(restaurants, username);
    if (!rest) return null;
    return (await verifyPassword(password, rest.passwordHash)) ? rest : null;
  }
  function restaurantSessionFor(rest) {
    return { restaurantId: String(rest.id), username: rest.username, role: "restaurant",
             restaurantName: rest.name || "", v: fingerprint(rest.passwordHash),
             loginAt: new Date().toISOString() };
  }
  /* الجلسة لسه صالحة؟ المطعم موجود، نفس اسم المستخدم، وكلمة السر ما اتغيرتش */
  function validRestaurantSession(restaurants, session) {
    if (!session || !session.restaurantId) return null;
    var rest = (restaurants || []).find(function (r) { return String(r.id) === String(session.restaurantId); });
    if (!rest || !rest.username || !rest.passwordHash) return null;
    if (normalizeUsername(rest.username) !== normalizeUsername(session.username)) return null;
    if (fingerprint(rest.passwordHash) !== session.v) return null;
    return rest;
  }


  /* ---- موظفو المطعم وصلاحياتهم قسم قسم ---- */
  /* أقسام صفحة المطعم اللي الموظف ممكن ياخد صلاحيات عليها.
     قسم «الموظفون والصلاحيات» نفسه لأدمن المطعم بس ومش بيتمنح لموظف. */
  var EMPLOYEE_SECTIONS = [
    { key: "stats", label: "ملخص اليوم" },
    { key: "orders", label: "الطلبات" },
    { key: "menu", label: "منيو المطعم (الأصناف)" },
    { key: "info", label: "بيانات المطعم" }
  ];
  var EMPLOYEE_ACTIONS = [
    { key: "view", label: "مشاهدة" },
    { key: "add", label: "إضافة" },
    { key: "edit", label: "تعديل" },
    { key: "delete", label: "حذف" }
  ];
  /* صلاحيات نضيفة: كل قسم × كل إجراء true/false، وأي إجراء غير المشاهدة
     بيفرض المشاهدة (ما ينفعش يضيف/يعدّل/يحذف في قسم مش شايفه). */
  function normalizeEmployeePermissions(perms) {
    var out = {};
    EMPLOYEE_SECTIONS.forEach(function (sec) {
      var src = (perms && perms[sec.key]) || {};
      out[sec.key] = {
        view: src.view === true || src.add === true || src.edit === true || src.delete === true,
        add: src.add === true, edit: src.edit === true, delete: src.delete === true
      };
    });
    return out;
  }
  function normalizeEmployee(emp) {
    if (!emp || !emp.username) return null;
    return {
      id: String(emp.id || ""), displayName: String(emp.displayName || "").trim(),
      username: String(emp.username).trim(), passwordHash: String(emp.passwordHash || ""),
      active: emp.active !== false,
      permissions: normalizeEmployeePermissions(emp.permissions),
      createdAt: String(emp.createdAt || ""), updatedAt: String(emp.updatedAt || "")
    };
  }
  function restaurantEmployees(rest) {
    return (rest && Array.isArray(rest.employees) ? rest.employees : [])
      .map(normalizeEmployee).filter(function (e) { return e && e.id; });
  }
  /* الموظف يقدر يعمل الإجراء ده في القسم ده؟ employee=null يعني أدمن
     المطعم نفسه، وده يقدر يعمل كل حاجة في كل الأقسام. */
  function employeeCan(employee, section, action) {
    if (!employee) return true;
    var perms = normalizeEmployeePermissions(employee.permissions);
    return !!(perms[section] && perms[section][action]);
  }
  /* إضافة/تعديل موظف في مطعم. passwordHash فاضية عند التعديل = كلمة السر
     زي ما هي. اسم المستخدم لازم يكون فريد على مستوى الكل (مطاعم وكاشير
     وموظفين) عشان دخول الموظف من صفحة المطعم ما يتلخبطش مع حساب تاني.
     بيرجع قائمة الموظفين الجديدة للمطعم ده، وبيرمي Error عربي جاهز للعرض. */
  function upsertRestaurantEmployee(restaurants, restId, input, passwordHash) {
    var rest = (restaurants || []).find(function (r) { return String(r.id) === String(restId); });
    if (!rest) throw new Error("المطعم غير موجود.");
    var list = restaurantEmployees(rest);
    var displayName = String(input.displayName || "").trim();
    var username = String(input.username || "").trim();
    if (!displayName) throw new Error("اكتب اسم الموظف.");
    if (!username) throw new Error("اكتب اسم مستخدم الموظف.");
    if (!USERNAME_RE.test(username)) throw new Error("اسم المستخدم عربي أو إنجليزي وأرقام و . _ - بس، من غير مسافات.");
    var existing = input.id ? list.find(function (e) { return String(e.id) === String(input.id); }) : null;
    if (input.id && !existing) throw new Error("حساب الموظف غير موجود.");
    if (!existing && !passwordHash) throw new Error("اكتب كلمة سر الموظف الجديد.");
    var u = normalizeUsername(username);
    var taken = (restaurants || []).some(function (r) {
      if (normalizeUsername(r.username) === u || normalizeUsername(r.cashierUsername) === u) return true;
      return restaurantEmployees(r).some(function (e) {
        return !(String(r.id) === String(restId) && existing && String(e.id) === String(existing.id)) &&
               normalizeUsername(e.username) === u;
      });
    });
    if (taken) throw new Error("اسم المستخدم ده موجود بالفعل (مطعم أو كاشير أو موظف تاني) — اختار اسم تاني.");
    var employee;
    if (existing) {
      employee = Object.assign({}, existing, { displayName: displayName, username: username,
        active: input.active !== false,
        permissions: normalizeEmployeePermissions(input.permissions),
        passwordHash: passwordHash || existing.passwordHash, updatedAt: new Date().toISOString() });
      list[list.indexOf(existing)] = employee;
    } else {
      employee = { id: "emp" + Date.now(), displayName: displayName, username: username,
        passwordHash: passwordHash, active: input.active !== false,
        permissions: normalizeEmployeePermissions(input.permissions),
        createdAt: new Date().toISOString(), updatedAt: "" };
      list.push(employee);
    }
    return { employees: list, employee: employee };
  }
  function deleteRestaurantEmployee(rest, employeeId) {
    var list = restaurantEmployees(rest);
    var next = list.filter(function (e) { return String(e.id) !== String(employeeId); });
    if (next.length === list.length) throw new Error("حساب الموظف غير موجود.");
    return next;
  }
  /* دخول موظف: بيدوّر في موظفي كل المطاعم (اسم المستخدم فريد على الكل).
     بيرجع { rest, employee } أو null. الموظف الموقوف ما بيدخلش. */
  async function authenticateRestaurantEmployee(restaurants, username, password) {
    var u = normalizeUsername(username);
    if (!u) return null;
    for (var i = 0; i < (restaurants || []).length; i++) {
      var rest = restaurants[i];
      var employee = restaurantEmployees(rest).find(function (e) {
        return e.active !== false && e.passwordHash && normalizeUsername(e.username) === u;
      });
      if (employee) return (await verifyPassword(password, employee.passwordHash))
        ? { rest: rest, employee: employee } : null;
    }
    return null;
  }
  function employeeSessionFor(rest, employee) {
    return { restaurantId: String(rest.id), employeeId: String(employee.id),
             username: employee.username, displayName: employee.displayName || "",
             role: "restaurant-employee", restaurantName: rest.name || "",
             v: fingerprint(employee.passwordHash), loginAt: new Date().toISOString() };
  }
  /* مين داخل صفحة المطعم؟ أدمن المطعم أو موظف عنده.
     بيرجع { rest, employee, isAdmin } — employee=null للأدمن.
     الصلاحيات بتتقرا حيّة من سجل الموظف، فتعديلها/إيقافه/حذفه
     بيطبّق على جلسته على طول، وتغيير كلمة سره بيبطل الجلسة. */
  function validRestaurantAccess(restaurants, session) {
    if (!session || !session.restaurantId) return null;
    var rest = (restaurants || []).find(function (r) { return String(r.id) === String(session.restaurantId); });
    if (!rest) return null;
    if (session.role === "restaurant-employee" || session.employeeId) {
      var employee = restaurantEmployees(rest).find(function (e) {
        return String(e.id) === String(session.employeeId);
      });
      if (!employee || employee.active === false || !employee.passwordHash) return null;
      if (normalizeUsername(employee.username) !== normalizeUsername(session.username)) return null;
      if (fingerprint(employee.passwordHash) !== session.v) return null;
      return { rest: rest, employee: employee, isAdmin: false };
    }
    var adminRest = validRestaurantSession(restaurants, session);
    return adminRest ? { rest: adminRest, employee: null, isAdmin: true } : null;
  }

  /* ---- الكاشير: حساب منفصل، وfallback لبيانات المطعم لو مش متحدد ---- */
  /* بيانات دخول الكاشير الفعلية: cashierUsername/cashierPasswordHash لو
     الاتنين متحددين، غير كده بيانات المطعم (username/passwordHash). */
  function cashierCredentials(rest) {
    if (!rest) return null;
    if (rest.cashierUsername && rest.cashierPasswordHash)
      return { username: rest.cashierUsername, passwordHash: rest.cashierPasswordHash, fallback: false };
    if (rest.username && rest.passwordHash)
      return { username: rest.username, passwordHash: rest.passwordHash, fallback: true };
    return null;
  }
  function findCashierRestaurant(restaurants, username) {
    var u = normalizeUsername(username);
    if (!u) return null;
    return (restaurants || []).find(function (r) {
      var creds = cashierCredentials(r);
      return creds && normalizeUsername(creds.username) === u;
    }) || null;
  }
  async function authenticateCashier(restaurants, username, password) {
    var rest = findCashierRestaurant(restaurants, username);
    if (!rest) return null;
    var creds = cashierCredentials(rest);
    return (await verifyPassword(password, creds.passwordHash)) ? rest : null;
  }
  function cashierSessionFor(rest) {
    var creds = cashierCredentials(rest) || {};
    return { restaurantId: String(rest.id), username: creds.username, role: "cashier",
             restaurantName: rest.name || "", v: fingerprint(creds.passwordHash),
             loginAt: new Date().toISOString() };
  }
  /* الجلسة لسه صالحة؟ المطعم موجود، نفس اسم مستخدم الكاشير، وكلمة سره ما اتغيرتش */
  function validCashierSession(restaurants, session) {
    if (!session || !session.restaurantId) return null;
    var rest = (restaurants || []).find(function (r) { return String(r.id) === String(session.restaurantId); });
    var creds = cashierCredentials(rest);
    if (!rest || !creds) return null;
    if (normalizeUsername(creds.username) !== normalizeUsername(session.username)) return null;
    if (fingerprint(creds.passwordHash) !== session.v) return null;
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
    DRIVERS_KEY: DRIVERS_KEY, RESTAURANT_SESSION_KEY: RESTAURANT_SESSION_KEY,
    CASHIER_SESSION_KEY: CASHIER_SESSION_KEY,
    DRIVER_SESSION_KEY: DRIVER_SESSION_KEY, VEHICLE_TYPES: VEHICLE_TYPES, vehicleLabel: vehicleLabel,
    hashPassword: hashPassword, verifyPassword: verifyPassword,
    normalizeUsername: normalizeUsername, normalizeEmployeeCode: normalizeEmployeeCode,
    findRestaurantAccount: findRestaurantAccount, authenticateRestaurant: authenticateRestaurant,
    restaurantSessionFor: restaurantSessionFor, validRestaurantSession: validRestaurantSession,
    EMPLOYEE_SECTIONS: EMPLOYEE_SECTIONS, EMPLOYEE_ACTIONS: EMPLOYEE_ACTIONS,
    normalizeEmployeePermissions: normalizeEmployeePermissions, normalizeEmployee: normalizeEmployee,
    restaurantEmployees: restaurantEmployees, employeeCan: employeeCan,
    upsertRestaurantEmployee: upsertRestaurantEmployee, deleteRestaurantEmployee: deleteRestaurantEmployee,
    authenticateRestaurantEmployee: authenticateRestaurantEmployee,
    employeeSessionFor: employeeSessionFor, validRestaurantAccess: validRestaurantAccess,
    cashierCredentials: cashierCredentials,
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
