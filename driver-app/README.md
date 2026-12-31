# طلقة سائق — Android

تطبيق أندرويد بـ Capacitor حول `delivery.html` نفسه، بنفس بيانات Firebase `talqa-6b8ab`.

- اسم التطبيق: **طلقة سائق**
- Package id: `com.talqa.egypt.driver`
- الحالة: **محلي فقط — لم يُنشر** (لا Google Play ولا رفع خارجي).
- لا مفتاح توقيع Release هنا؛ البناء Debug للتجربة.

## بناء محلي

```bash
cd driver-app
npm ci
npm run sync   # يبني www/ من delivery.html + assets ثم cap sync android
cd android && ./gradlew assembleDebug
```

يتطلب JDK 21 وAndroid SDK. `www/` و`node_modules/` ومخرجات البناء لا تُرفع (في `.gitignore`).
