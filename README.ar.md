<div dir="rtl">

# tagteam (tagteam-ai)

[English](README.md) · العربية

**لما وكيل البرمجة بالذكاء الاصطناعي يقف في نص المهمة، الوكيل اللي بعده يكمّل من الخطوة الصح بالظبط، ويعرف إيه اللي اتغيّر في الكود من ساعتها. والقواعد اللي بتحطها بتتنفّذ: أثناء الجلسة، وعند التسليم، وفي الـ CI.**

خلّص رصيد Claude Code؟ tagteam بيحفظ handoff منظّم: المهمة، اللي اتعمل، الخطوة الجاية بالتحديد، القواعد، وحالة الاختبارات. وبيختمه بحالة git، وبعدين يشغّل الوكيل التالي بيه: Claude Code على حساب أو مزوّد تاني زي DeepSeek، أو Codex، أو Gemini CLI، أو أي أداة. ولو الكود اتغيّر في النص، الوكيل الجديد بيتنبّه قبل ما يصدّق الـ handoff.

مناسب لو عندك اشتراك Claude بـ 20 دولار ومعاه اشتراك ChatGPT، أو حسابين، أو بتستخدم موديلات صينية رخيصة زي DeepSeek وQwen. بتستخدم مفاتيحك وحساباتك أنت بس، وtagteam عمره ما بيخزّن أو يشارك أو يبدّل بيانات دخول الاشتراكات.

## التثبيت

| | |
|---|---|
| npm (أي نظام، Node 20 أو أحدث) | `npm i -g tagteam-ai` |
| Homebrew (ماك ولينكس) | `brew tap MHRabea/tagteam-ai https://github.com/MHRabea/tagteam-ai` وبعدها `brew install tagteam` |
| Scoop (ويندوز) | `scoop bucket add tagteam https://github.com/MHRabea/tagteam-ai` وبعدها `scoop install tagteam` |

## البداية السريعة

</div>

```powershell
tagteam profile add claude
tagteam profile add deepseek --key      # أو أي مزوّد بتدفع له أصلاً
tagteam --auto-switch                   # لو الرصيد خلص، يكمّل على البروفايل اللي بعده لوحده
```

<div dir="rtl">

**عايز بس تمنع Claude Code إنه يعدّل ملفات مهمة؟** تلات أوامر من غير بروفايلات:

</div>

```powershell
npm i -g tagteam-ai
tagteam install claude
tagteam constraint "Don't change the payment gateway" --paths "src/payments/**"
```

<div dir="rtl">

بعد كده أي تعديل على `src/payments/**` بيترفض قبل ما يحصل، سواء بأدوات الملفات أو بأوامر الـ shell (`sed -i`، `>`، `rm`، `mv`، `Set-Content`…)، والوكيل بيعرف أنهي قاعدة منعته.

## بيشتغل مع الوكيل بتاعك

`tagteam install <agent>` بيجهّز الريبو مرة واحدة:

| الوكيل | السياق في أول الجلسة | حفظ الـ handoff | منع التعديل |
|---|:-:|:-:|:-:|
| Claude Code | ✅ hook | ✅ hook + MCP | ✅ ملفات + shell |
| Gemini CLI | ✅ hook | ✅ hook + MCP | ✅ ملفات + shell |
| Antigravity | ✅ hook | ✅ hook + MCP | ✅ ملفات + shell |
| Codex | ملف قواعد | MCP / CLI | CI + status |
| OpenCode | ملف قواعد | ✅ MCP | CI + status |
| Cursor | ملف قواعد | MCP / CLI | CI + status |
| Cline | ملف قواعد | MCP / CLI | CI + status |
| Aider | `/run tagteam resume` | `/run tagteam capture` | CI + status |

و[إضافة VS Code](vscode/) بتوريك في شريط الحالة: الـ handoff جديد، ولا قديم، ولا فيه قاعدة اتكسرت.

## إيه اللي بيميّزه

- **كشف التغيير (drift):** كل handoff بيسجّل الفرع والـ commit والملفات المعدّلة. أول ما الجلسة الجديدة تبدأ، tagteam بيقارن ويقول مثلاً: «2 commit جداد من ساعة الـ handoff، لمسوا 3 ملفات».
- **قواعد مربوطة بمسارات:** بتتمنع أثناء الجلسة، وبتتعلّم عند التسليم، وبتفشّل الـ pull request في GitHub Actions.
- **مراجعة الـ handoff نفسه:** لو الخطوة الجاية مبهمة («كمّل») أو مفيش حالة اختبارات، الوكيل بيتقال له وهو لسه يقدر يصلّح.
- **المُدّعى مقابل الحقيقي:** `tagteam verify` بيعيد تشغيل أمر الاختبارات اللي في الـ handoff، ويقول للوكيل اللي بعده لو «pass» كانت غلط.
- **handoff حتى لو الوكيل وقع:** لو الجلسة خلصت من غير حفظ، موديل رخيص من بروفايلاتك التانية بيكتبه من الـ transcript بعد إخفاء الأسرار.

## للفرق: كمّل جلسة زميلك

</div>

```powershell
tagteam share on      # كل handoff بيتكتب كمان في .tagteam/handoff.json
git add .tagteam && git commit -m "handoff"
```

<div dir="rtl">

زميلك يعمل pull ويفتح أي وكيل، فيبدأ من الـ handoff بتاعك. رسايلك ومسار الـ transcript بيفضلوا على جهازك. وفي الـ pull request، الـ GitHub Action ممكن يكتب تعليق فيه الـ handoff واللي اتغيّر بعده وأي ملف محمي اتلمس (`comment: true`).

## مقياس الأداء (benchmark)

السؤال: هل الوكيل اللي بعده بيكمّل من الخطوة الصح؟ في [bench/](bench/) ريبوهات واقفة في نص مهمة، والوكيل الجديد بيتسأل هيعدّل أنهي ملف الأول: مرة بعنوان المهمة بس، ومرة بسياق tagteam.

</div>

```powershell
node bench/run.mjs --agent claude     # أو codex أو gemini
```

<div dir="rtl">

## الأمان والخصوصية

- كل البيانات في `~/.tagteam/` على جهازك، ومفيش حاجة بتدخل الريبو إلا اللي أنت بتختاره (`--shared` و`tagteam share`).
- المفاتيح في مخزن مفاتيح النظام (DPAPI على ويندوز، Keychain على ماك، Secret Service على لينكس).
- المفاتيح والتوكنات وكلمات السر بتتشال قبل أي حفظ.
- الاتصال الوحيد بالشبكة هو الـ summarizer، وتقدر تقفله بـ `--no-summary`.

التفاصيل الكاملة والأوامر كلها في [README بالإنجليزي](README.md).

## الترخيص

Apache-2.0 © 2026 [محمود ربيع](https://mahmoudrabea96.com) · [GitHub](https://github.com/MHRabea) · [LinkedIn](https://www.linkedin.com/in/mahmoud-rabea-5b7875285)

</div>
