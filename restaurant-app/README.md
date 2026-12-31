# طلقة مطعم — Android

تطبيق أندرويد بـ Capacitor حول `restaurant.html` نفسه، بنفس بيانات Firebase `talqa-6b8ab`.

- اسم التطبيق: **طلقة مطعم**
- Package id: `com.talqa.egypt.restaurant`
- الحالة: **محلي فقط — لم يُنشر** (لا Google Play ولا رفع خارجي).
- لا مفتاح توقيع Release هنا؛ البناء Debug للتجربة.

## بناء محلي

```bash
cd restaurant-app
npm ci
npm run sync   # يبني www/ من restaurant.html + assets ثم cap sync android
cd android && ./gradlew assembleDebug
```

يتطلب JDK 21 وAndroid SDK. `www/` و`node_modules/` ومخرجات البناء لا تُرفع (في `.gitignore`).
