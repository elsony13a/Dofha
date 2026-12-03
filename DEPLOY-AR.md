# دليل النشر بالعربي — السيرفر الوسيط على Vercel

## إيه ده؟

ده سيرفر صغير في النص بين التطبيق والـ AI. الطالب يسأل في التطبيق،
السيرفر ياخد السؤال، يبعته لنموذج AI (Groq / Gemini / غيره) بشخصية
حماده، ويرجّع الإجابة للتطبيق. وكمان فيه الـ Community المشتركة لكل
الدفعة، ولوحة أدمن تضيف فيها مفاتيح الـ AI.

> **نقطة مهمة بصراحة:** السيرفر ده **مش بيكلم Muse** — مفيش طريقة
> تربط Vercel بحساب Muse من برّه. الـ AI اللي هيرد هو Groq / Gemini
> وغيرهم، بس بأسلوب حماده (مصري، من الدرس، بسؤال في الآخر). ده اللي
> اتفقنا عليه بعد ما وضّحنا الغلط الأولاني.

## الخطوة 1: Supabase (قاعدة البيانات المجانية)

1. ادخل على https://supabase.com واعمل حساب مجاني.
2. اعمل مشروع جديد (New project) — اختار أي اسم، واكتب باسورد واحفظه.
3. استنى المشروع يجهز، وبعدين ادخل على **SQL Editor** من الشمال.
4. افتح ملف `supabase/schema.sql` من المشروع ده، انسخ كل اللي فيه،
   الصقه في الـ SQL Editor، ودوس **Run**.
5. روح على **Settings → API**، انسخ حاجتين واحفظهم في ورقة:
   - **Project URL** (مثال: `https://xyz.supabase.co`)
   - **service_role key** (المفتاح السري — متديهوش لحد، ومتنشروش)

## الخطوة 2: مفاتيح الـ AI (اعمل واحد على الأقل)

- **Groq (الأساسي):** ادخل https://console.groq.com → اعمل حساب →
  API Keys → Create API Key → انسخه (بيبدأ بـ `gsk_`).
- **Gemini (اختياري):** ادخل https://aistudio.google.com → Get API key →
  انسخه (بيبدأ بـ `AIza`).
- كل ما تضيف مفاتيح أكتر، الحصة اليومية تكبر.

## الخطوة 3: ارفع المشروع على GitHub (من المتصفح، من غير أوامر)

1. ادخل على https://github.com واعمل حساب لو معندكش، ودوس **New repository**.
2. سمّي الريبو `mdhakara-proxy`، وخلّيه **Public** أو **Private** زي ما تحب، ودوس Create.
3. في صفحة الريبو دوس **uploading an existing file** (أو Add file → Upload files).
4. اسحب ملفات المشروع كلها من ملف الـ ZIP (فك الضغط الأول) وارفعها.
   **متنساش:** ارفع كل الملفات والمجلدات (`api/` و `lib/` و `public/` و
   `supabase/` و `package.json` و `vercel.json` و `README.md`...).
   **مترفعش** ملف `.env` لو عملته — هو أصلاً مش موجود في الـ ZIP.
5. دوس **Commit changes**.

## الخطوة 4: انشر على Vercel

1. ادخل على https://vercel.com (حسابك جاهز) → **Add New → Project**.
2. اختار **Import** جنب ريبو `mdhakara-proxy` من GitHub.
3. دوس **Deploy** الأول؟ لا — الأول دوس على **Environment Variables**
   وضيف التلاتة دول (من غير علامات تنصيص):
   - `SUPABASE_URL` = الـ Project URL بتاع Supabase
   - `SUPABASE_SERVICE_KEY` = الـ service_role key
   - `ADMIN_TOKEN` = باسورد طويل من اختراعك (مثال: `hamadeh-admin-2026-xyz`)
4. دوس **Deploy** واستنى دقيقة. هيطلعلك لينك زي:
   `https://mdhakara-proxy.vercel.app` — احفظه، ده لينك السيرفر.

## الخطوة 5: ضيف مفاتيح الـ AI من لوحة الأدمن

1. افتح: `https://mdhakara-proxy.vercel.app/admin.html`
   (حط لينك السيرفر بتاعك بدل `mdhakara-proxy`).
2. اكتب لينك السيرفر + الـ `ADMIN_TOKEN` اللي حطيته في الخطوة 4.
3. دوس "عرض المفاتيح والاستخدام" — لازم يطلع "مفيش مفاتيح لسه".
4. في "إضافة مفتاح جديد": اختار Groq، الموديل
   `llama-3.1-8b-instant`، الصق المفتاح، ودوس إضافة.
5. كرر مع Gemini لو عندك مفتاح (الموديل `gemini-2.0-flash`).

## الخطوة 6: جرّب السيرفر

من المتصفح افتح: `https://<لينك-السيرفر>/api/`
لازم يطلع JSON فيه `"ok": true`.

ولو عندك كمبيوتر وعليه `curl`، جرّب الشات:

```bash
curl -X POST https://<لينك-السيرفر>/api/chat \
  -H "Content-Type: application/json" \
  -d '{"studentId":"test1","group":"1","lessonTitle":"Propositions","lessonText":"الـ Proposition جملة خبرية ليها قيمة حقيقة واحدة: True أو False.","message":"يعني إيه Proposition؟"}'
```

لازم يرجع إجابة بالمصري من الدرس.

## الخطوة 7: وصّل التطبيق بالسيرفر

- في الـ APK الجاي، لينك السيرفر ده هو اللي التطبيق هيكلمه عشان
  الـ AI والـ Community.
- الحدود اليومية لكل طالب: شات 30، شرح سؤال 20، تلخيص 10، توليد أسئلة 10.
- الجروبات 4 بس (1-4) — أي جروب تاني السيرفر بيرفضه.

## لو حاجة باظت

- **"No AI keys configured"** → ضيف مفتاح من لوحة الأدمن.
- **"Supabase is not configured"** → راجع الـ Environment Variables في
  Vercel (اسم المفتاح لازم يبقى بالظبط `SUPABASE_URL` و
  `SUPABASE_SERVICE_KEY`)، وبعدين اعمل Redeploy.
- **"Admin token required"** → الـ `ADMIN_TOKEN` اللي في المتصفح لازم
  يبقى نفس اللي في Vercel.
- **كل المفاتيح خلصت حصتها** → ضيف مفتاح جديد من لوحة الأدمن، أو
  استنى اليوم اللي بعده (الحصة بتتجدد يومياً).
