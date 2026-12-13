'use strict';

/* ============================================================
   API - one client for every model key you own.
   Static, no framework. Keys are stored encrypted on this
   device only, and sent only as authentication to the address
   configured for that key. Never to us, never to a third party.

   v3: guided key setup, conversations with titles and an
   archive, recoverable failed sends, favourites, Arabic/RTL.
   ============================================================ */

const SCHEMA = 3;
const LS_LEGACY = 'api.v1.state';
const DB_NAME = 'api-app';
const DB_STORE = 'vault';
const DB_KEY = 'state';
const KDF_ITER = 310000;
const IDLE_LOCK_MS = 5 * 60 * 1000;
const HIDDEN_LOCK_MS = 60 * 1000;
const CONNECT_TIMEOUT_MS = 20000;
const IDLE_TIMEOUT_MS = 45000;
const MAX_MODELS_PER_KEY = 2000;
const MAX_JSON_BODY = 8 * 1024 * 1024;
const TILES_PER_GROUP = 60;
const RECENT_COUNT = 6;
const TITLE_MAX = 46;

const KINDS = ['chat', 'image', 'video', 'audio', 'other'];

/* ---------------- providers ---------------- */

const PROVIDERS = {
  openai: {
    label: 'OpenAI-compatible',
    short: 'OpenAI / Groq / DeepSeek',
    base: 'https://api.openai.com/v1',
    hint: 'Any endpoint that speaks /chat/completions and /models: OpenAI, Groq, DeepSeek, xAI, Together, Mistral, OpenRouter, Numes, Agnes, one-api panels. Change the base URL to switch.',
    hintAr: "أي عنوان كيفهم /chat/completions و/models: OpenAI، Groq، DeepSeek، xAI، Together، Mistral، OpenRouter، Numes، Agnes، ولوحات one-api. بدّل العنوان باش تبدل المزوّد.",
    discover: discoverOpenAI,
    chat: chatOpenAI
  },
  gemini: {
    label: 'Google Gemini',
    short: 'Google Gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    hint: 'A key from Google AI Studio. Lists chat, image and video models from the key itself.',
    hintAr: "مفتاح من Google AI Studio. كيجيب موديلات المحادثة والصور والفيديو من المفتاح نفسه.",
    discover: discoverGemini,
    chat: chatGemini
  },
  anthropic: {
    label: 'Anthropic Claude',
    short: 'Anthropic Claude',
    base: 'https://api.anthropic.com',
    hint: 'A Claude API key. Browser calls need the opt-in header, which this app sends for you.',
    hintAr: "مفتاح Claude. المتصفح خاصو هيدر خاص، والتطبيق كيصيفطو بوحدو.",
    discover: discoverAnthropic,
    chat: chatAnthropic
  },
  byteplus: {
    label: 'BytePlus ModelArk',
    short: 'BytePlus',
    base: 'https://ark.ap-southeast.bytepluses.com/api/v3',
    hint: 'BytePlus ModelArk key. One list covers chat, image and video models.',
    hintAr: "مفتاح BytePlus ModelArk. لائحة وحدة فيها المحادثة والصور والفيديو.",
    discover: discoverByteplus,
    chat: chatOpenAI
  },
  wavespeed: {
    label: 'WaveSpeed (image + video)',
    short: 'WaveSpeed',
    base: 'https://api.wavespeed.ai/api/v3',
    hint: 'WaveSpeed key. Lists image and video models with their prices.',
    hintAr: "مفتاح WaveSpeed. لائحة فيها موديلات الصور والفيديو مع الأثمنة.",
    discover: discoverWaveSpeed,
    chat: chatTask
  },
  wavespeed_llm: {
    label: 'WaveSpeed LLM (chat)',
    short: 'WaveSpeed LLM',
    base: 'https://llm.wavespeed.ai/v1',
    hint: 'WaveSpeed language models, OpenAI-compatible.',
    hintAr: "موديلات WaveSpeed للمحادثة، متوافقة مع OpenAI.",
    discover: discoverOpenAI,
    chat: chatOpenAI
  },
  runware: {
    label: 'Runware (image + video)',
    short: 'Runware',
    base: 'https://api.runware.ai/v1',
    hint: 'Runware key. Its catalogue is searched with a POST, not a models list.',
    hintAr: "مفتاح Runware. الكاطالوغ كيتقلب بـ POST، ماشي بلائحة models.",
    discover: discoverRunware,
    chat: chatTask
  },
  custom: {
    label: 'Something else (models by hand)',
    short: 'Something else',
    base: '',
    hint: 'For a provider with no list endpoint: give the https base URL and type the model id yourself.',
    hintAr: "لمزوّد ما عندوش لائحة: حط عنوان https واكتب id الموديل بيدك.",
    discover: discoverNone,
    chat: chatOpenAI
  }
};

const KNOWN_HOSTS = {
  openai: ['api.openai.com', 'api.groq.com', 'api.deepseek.com', 'api.x.ai', 'api.together.xyz', 'api.mistral.ai', 'openrouter.ai', 'api.numes.ai', 'apihub.agnes-ai.com'],
  gemini: ['generativelanguage.googleapis.com'],
  anthropic: ['api.anthropic.com'],
  byteplus: ['ark.ap-southeast.bytepluses.com'],
  wavespeed: ['api.wavespeed.ai'],
  wavespeed_llm: ['llm.wavespeed.ai'],
  runware: ['api.runware.ai']
};

/* ---------------- state ---------------- */

let state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
let dataKey = null;          // non-extractable CryptoKey, memory only
let dataKeyRaw = null;       // Uint8Array, memory only, used to rewrap
let vault = null;            // {salt, iterations, kekIv, wrappedKey}
let saveTimer = null;
let controller = null;
let pendingAtts = [];
let recorder = null, recTimer = null, recStart = 0, recChunks = [];
let locked = true;
let idleTimer = null, hiddenAt = 0;
let searchTimer = null;
let chatSearchTimer = null;
let draftTimer = null;
let mediaJob = null;         // {convId, keyId, model, kind, taskId, provider, startedAt, origin}
let filterKind = 'all';
let lockMode = 'unlock';
let lockMessage = '';
let lang = 'ar';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

/* ---------------- language ---------------- */

const I18N = {
  ar: {
    'tab.keys': 'المفاتيح',
    'tab.models': 'الموديلات',
    'tab.chats': 'المحادثات',
    'tab.chat': 'محادثة',
    'common.back': 'رجوع',
    'common.close': 'سد',
    'common.cancel': 'إلغاء',
    'common.next': 'التالي',
    'common.save': 'سجل',
    'common.show': 'بين',
    'common.hide': 'خبي',
    'common.retry': 'عاود جرب',
    'common.copied': 'تنسخ',
    'common.copyFail': 'ما قدرتش ننسخ',
    'keys.hero.title': 'مفاتيحك',
    'keys.hero.text': 'ألصق مفتاح أي مزوّد، وكل ما كيوصل ليه كيبان فالشاشة الموالية. المفاتيح كتتسجل غير فهاد الجهاز، مشفّرة بكلمة سر، وكتتصيفط غير كمصادقة للعنوان اللي كتحدد لكل مفتاح.',
    'keys.hero.relay': 'الريلاي',
    'keys.hero.storage': 'التخزين',
    'keys.hero.lock': 'اقفل الآن',
    'keys.empty.title': 'ما كاين حتى مفتاح',
    'keys.empty.text': 'زيد أول مفتاح، والموديلات ديالو غادي تتحمل بوحدها.',
    'keys.add': 'زيد مفتاح',
    'keys.status.live': 'موديل',
    'keys.status.loading': 'كيتحملو الموديلات...',
    'keys.status.error': 'ما تحملوش',
    'keys.status.none': 'ما تحملش',
    'keys.edit': 'تعديل',
    'keys.delete': 'حذف',
    'keys.deleted': 'تحذف',
    'keys.deleteAsk': 'نحذف هاد المفتاح والمحادثات ديالو؟ ما تقدرش ترجع.',
    'models.search': 'قلب على موديل',
    'models.refresh': 'حدّث الموديلات',
    'models.filter.all': 'الكل',
    'models.filter.chat': 'محادثة',
    'models.filter.image': 'صور',
    'models.filter.video': 'فيديو',
    'models.fav': 'المفضلة',
    'models.recent': 'الأخيرة',
    'models.empty.title': 'ما كاين حتى شي حاجة هنا',
    'models.empty.text': 'زيد مفتاح، ومن بعد الموديلات كيبانو بوحدهم.',
    'models.empty.search': 'ما كاين حتى موديل كيوافق هاد البحث.',
    'models.loading': 'كنسولو المزوّد شنو كيوصل ليه هاد المفتاح...',
    'models.refreshing': 'كنحدث المفاتيح',
    'models.refreshed': 'تحدثو الموديلات',
    'models.addFirst': 'زيد مفتاح',
    'models.noModels': 'ما رجع حتى موديل',
    'models.useRelay': 'خدم الريلاي',
    'models.addManual': 'زيد موديل بيدك',
    'models.manualPrompt': 'الموديل من عند المزوّد (زيد :image ولا :video فالآخر إلا بغيتي)',
    'models.manualExists': 'هاد الموديل كاين من قبل',
    'models.manualLong': 'الاسم طويل بزاف',
    'models.favOn': 'تزاد فالمفضلة',
    'models.favOff': 'تحيد من المفضلة',
    'chats.new': 'محادثة جديدة',
    'chats.search': 'قلب فالمحادثات',
    'chats.empty.title': 'ما كاين حتى محادثة',
    'chats.empty.text': 'كل محادثة كتبدا كتبان هنا بعنوان، باش ترجع ليها من بعد.',
    'chats.today': 'اليوم',
    'chats.yesterday': 'البارح',
    'chats.earlier': 'قبل',
    'chats.rename': 'بدل العنوان',
    'chats.renamePrompt': 'عنوان المحادثة',
    'chats.renamed': 'تبدل العنوان',
    'chats.none': 'ما كاين حتى محادثة كتوافق هاد البحث.',
    'chat.new': 'محادثة جديدة',
    'chat.ph': 'الرسالة',
    'chat.attach': 'زيد ملف',
    'chat.mic': 'سجل رسالة صوتية',
    'chat.send': 'صيفط',
    'chat.stop': 'وقف',
    'chat.recStop': 'وقف وأرفق',
    'chat.recCancel': 'إلغاء',
    'chat.pickModel': 'ختار موديل أولا',
    'chat.keyGone': 'هاد المفتاح تحذف',
    'chat.originChanged': 'هاد المفتاح ولا كيشير لبلاصة أخرى، هاد المحادثة كتبقى مع العنوان القديم. حل الموديل من جديد باش تبدا محادثة جديدة.',
    'chat.empty.pick': 'ختار موديل',
    'chat.empty.pickText': 'من شاشة الموديلات، ختار موديل وابدا تهضر.',
    'chat.empty.addKey': 'زيد مفتاح',
    'chat.empty.addKeyText': 'ما كاين حتى مفتاح. زيد واحد، ومن بعد الموديلات كيبانو.',
    'chat.empty.say': 'هضر',
    'chat.empty.sayText': 'الرسائل كتتسجل غير فهاد الجهاز. ضغط على الجواب باش تنسخو.',
    'chat.empty.media': 'وصف شنو بغيتي يتصنع',
    'chat.empty.mediaText': 'هاد الموديل كيرجع ملف، ماشي محادثة.',
    'chat.ph.video': 'وصف الفيديو',
    'chat.ph.image': 'وصف التصويرة',
    'chat.chip.sending': 'كيتصيفط...',
    'chat.chip.failed': 'ما مشاش',
    'chat.chip.offline': 'ما كاينش اتصال',
    'chat.chip.stopped': 'توقف',
    'chat.retry': 'عاود جرب',
    'chat.interrupted': 'تقطع الاتصال قبل ما يكمل الجواب. ما تعاود صيفط حتى شي حاجة بوحدها.',
    'chat.offlineNow': 'ما كاينش اتصال. ما تصيفط حتى شي حاجة.',
    'chat.stopped': '(توقف)',
    'chat.noText': 'المزوّد سالا بلا ما يصيفط شي نص. غالبا الموديل ماشي متاح لهاد المفتاح، ولا المزوّد باغي شكل طلب آخر.',
    'chat.failedTitle': 'ما وصلناش للموديل.',
    'chat.nothingResent': 'ما تعاود صيفط حتى شي حاجة بوحدها.',
    'chat.relayHint': 'هاد المزوّد كيرفض الطلبات اللي كتجي من المتصفح مباشرة. الريلاي كيحلها.',
    'chat.relayBtn': 'خدم الريلاي',
    'chat.stoppedMsg': 'توقف',
    'chat.retryHint': 'ولا عندك مشكل فالاتصال، عاود جرب من هنا.',
    'chat.draftKept': 'الرسالة اللي كتبتيها بقات هنا.',
    'chat.untitled': 'محادثة بلا عنوان',
    'chat.messages': 'رسالة',
    'chat.modelGone': 'الموديل اللي كان فهاد المحادثة ما بقاش.',
    'wiz.add.title': 'زيد مفتاح',
    'wiz.edit.title': 'عدّل المفتاح',
    'wiz.provider.title': 'منين جا المفتاح؟',
    'wiz.provider.hint': 'ختار المزوّد. إلا ما لقيتيهش، ختار «شي حاجة أخرى» واكتب العنوان بيدك.',
    'wiz.address.title': 'فين يمشي المفتاح؟',
    'wiz.address.label': 'عنوان المزوّد (Base URL)',
    'wiz.relay.title': 'الريلاي',
    'wiz.relay.hint': 'بعض المزوّدين كيرفضو الطلبات اللي كتجي من المتصفح، ولا كيحجبو عليك إلا كنتي كتخدم بـ VPN. شعل الريلاي وكيدوز عليهم: الطلبات كتخرج من الريلاي ماشي من عندك.',
    'wiz.relay.label': 'عنوان الريلاي',
    'wiz.relay.note': 'منين يكون الريلاي شاعل، المفتاح والرسائل كيدوزو عليه قبل ما يوصلو للمزوّد. راجع الكود ديال الوركر إلا بغيتي تعرف شنو كيدير بالضبط.',
    'wiz.key.title': 'المفتاح',
    'wiz.key.name': 'الاسم',
    'wiz.key.namePh': 'Google، Numes، WaveSpeed...',
    'wiz.key.key': 'مفتاح API',
    'wiz.key.ph': 'لصق المفتاح هنا',
    'wiz.key.note': 'المفتاح كيتسجل مشفّر فهاد الجهاز، وكيتصيفط غير للعنوان اللي فوق.',
    'wiz.review.title': 'قبل ما نسجل',
    'wiz.review.where': 'فين غادي يمشي المفتاح',
    'wiz.review.relayOn': 'كيدوز عبر الريلاي',
    'wiz.review.relayOff': 'مطفي، كيمشي نيشان للمزوّد',
    'wiz.review.name': 'الاسم',
    'wiz.review.provider': 'المزوّد',
    'wiz.review.relay': 'الريلاي',
    'wiz.review.save': 'سجل ووصل',
    'wiz.step': 'خطوة',
    'wiz.connecting': 'كنجرب المفتاح...',
    'wiz.connected': 'توصّل، لقيت %s موديل',
    'wiz.connectedOne': 'توصّل، لقيت موديل واحد',
    'wiz.connectedNone': 'توصّل، ولكن ما لقيت حتى موديل',
    'wiz.seeModels': 'شوف الموديلات',
    'wiz.openChat': 'ابدا محادثة',
    'wiz.retry': 'عاود جرب',
    'wiz.fixRelay': 'شعل الريلاي',
    'wiz.fixAddress': 'صلح العنوان',
    'wiz.fixKey': 'عاود لصق المفتاح',
    'wiz.err.relay': 'هاد المزوّد كيرفض الطلبات من المتصفح. شعل الريلاي ومن بعد عاود جرب.',
    'wiz.err.key': 'المزوّد رفض المفتاح. عاود نسخو من لوحة المزوّد وتأكد بلي مازال خدام.',
    'wiz.err.address': 'العنوان ما كيبانش صحيح. تأكد منو وعاود.',
    'wiz.err.net': 'ما قدرناش نوصلو. تأكد من الاتصال، ولا إلا المزوّد كيرفض المتصفح، شعل الريلاي.',
    'wiz.err.other': 'ما قدرناش نكملو. شوف الرسالة اللي تحت.',
    'wiz.saved': 'تسجل المفتاح',
    'wiz.baseRequired': 'كتب عنوان المزوّد',
    'wiz.nameRequired': 'عطي المفتاح اسم',
    'wiz.keyRequired': 'لصق المفتاح',
    'wiz.relayRequired': 'كتب عنوان الريلاي، ولا طفي الريلاي',
    'relay.title': 'الريلاي',
    'relay.hint': 'بعض المزوّدين كيرفضو الطلبات اللي كتجي من المتصفح، ولا كيحجبو عليك إلا كنتي كتخدم بـ VPN. حط عنوان الريلاي ديالك وكل الطلبات غادي تدوز عليه قبل ما توصل للمزوّد، وكتخرج من الريلاي ماشي من عندك.',
    'relay.off': 'طفيه',
    'relay.on': 'الريلاي شاعل: ',
    'relay.offMsg': 'الريلاي مطفي: الطلبات كتمشي نيشان للمزوّد',
    'relay.paste': 'لصق عنوان الريلاي، ولا ضغط طفيه',
    'lock.title.welcome': 'API',
    'lock.title.create': 'حط كلمة سر',
    'lock.title.unlock': 'حل التطبيق',
    'lock.intro1': 'كتاخد مفتاح من أي مزوّد (OpenAI، Gemini، Claude...) وكتبين ليك الموديلات اللي كيوصل ليها.',
    'lock.intro2': 'كتهضر مع أي موديل من داخل التطبيق، وكل محادثة كتبقى محفوظة بعنوانها فالأرشيف.',
    'lock.intro3': 'المفاتيح كتتسجل فتيليفونك مشفّرة بكلمة سر، وكتتصيفط غير للمزوّد اللي كتختار.',
    'lock.text.welcome': 'التطبيق كيخدم بوحدو فهاد الجهاز.',
    'lock.text.create': 'المفاتيح كتتشفر بكلمة سر كتختارها نتا. ما كاين حتى استرجاع: إلا نسيتيها، غادي تعاود تلصق المفاتيح.',
    'lock.text.unlock': 'كتب كلمة السر باش تفتح المفاتيح ديالك.',
    'lock.ph.pass': 'كلمة السر',
    'lock.ph.pass2': 'كلمة السر مرة أخرى',
    'lock.btn.create': 'أنشئ وحل',
    'lock.btn.unlock': 'حل',
    'lock.btn.continue': 'يلا نبداو',
    'lock.match.ok': 'كلمتين السر بحال بحال',
    'lock.match.no': 'مازال ما متطابقينش',
    'lock.match.short': 'خاصها 8 حروف على الأقل',
    'lock.err.short': 'خاصها 8 حروف على الأقل.',
    'lock.err.mismatch': 'كلمتين السر ما متطابقينش.',
    'lock.err.wrong': 'هاد كلمة السر ما كتحلش هاد الخزانة.',
    'lock.err.storage': 'المتصفح ما قدرش يسجل المعطيات المشفرة. عادة كيكون السبب التصفح الخفي ولا التخزين مسدود.',
    'lock.note': 'المفاتيح كتتسجل غير فهاد الجهاز، مشفّرة بهاد كلمة السر، وكتتصيفط غير كمصادقة للعنوان اللي كتحدد لكل مفتاح. ما كاين حتى استرجاع إلا نسيتيها.',
    'lock.legacy': 'لقينا مفاتيح مسجلة بلا تشفير. حط كلمة سر وغادي يتحولو للخزانة المشفرة.',
    'lock.legacyDone': 'نقلنا المفاتيح ديالك للخزانة المشفرة',
    'storage.title': 'التخزين',
    'storage.report': 'مسجل فهاد الجهاز: %k مفتاح، %c محادثة، حوالي %s كيلوبايت.\n\nكتب عدد المحادثات القديمة اللي بغيتي تحذف، ولا خليه خاوي باش تلغي.',
    'storage.deleted': 'تحذف %s محادثة قديمة',
    'storage.bad': 'ما كاين حتى شي رقم صحيح',
    'lock.ask': 'نقفل دابا؟ غادي تحتاج كلمة السر باش ترجع.',
    'lock.changed': 'تبدلت كلمة السر',
    'lock.changeAsk': 'كلمة السر الجديدة لهاد الجهاز (8 حروف على الأقل)',
    'lock.changeAgain': 'عاود كتبها',
    'lock.saveFail': 'ما قدرناش نسجلو: ',
    'err.reach': "ما قدرناش نوصلو لـ %s. يمكن العنوان غالط، ولا ما كاينش اتصال، ولا هاد المزوّد كيرفض الطلبات من المتصفح.",
    'err.reachRelay': "ما قدرناش نوصلو للريلاي فـ %s. تأكد من العنوان وبلي الوركر منشور.",
    'err.timeout': "المزوّد ما جاوبش ف %s ثانية.",
    'err.quiet': "الستريم سكت %s ثانية وتوقف.",
    'err.https': "خدم عنوان https. على http المفتاح غادي يدوز بلا تشفير.",
    'err.warnHttp': "هاد العنوان http ماشي https: المفتاح والرسائل كيدوزو بلا تشفير.",
    'err.warnPriv': "هاد عنوان محلي ولا فشبكة خاصة.",
    'err.warnHost': "العنوان %s ماشي من العناوين اللي كيعرفها التطبيق لهاد المزوّد.",
    'err.urlUser': "العنوان فيه اسم مستخدم ولا كلمة سر. حيدهم وحط المفتاح فخانة المفتاح.",
    'err.urlQuery': "العنوان فيه query string. حط غير العنوان الخالي.",
    'err.urlHash': "العنوان فيه fragment. حط غير العنوان الخالي.",
    'err.urlFull': "هادشي ماشي عنوان كامل، خاصو يبدا بـ https://",
    'err.urlBad': "هادشي ماشي عنوان صحيح",
    'err.relayFull': "هادشي ماشي عنوان ريلاي كامل، خاصو يبدا بـ https://",
    'err.relayUser': "عنوان الريلاي فيه اسم مستخدم ولا كلمة سر",
    'err.relayQuery': "حط عنوان الريلاي خالي، بلا query ولا fragment",
    'err.relayHttps': "خدم عنوان الريلاي https",
    'err.sameOrigin': "توقفنا: هاد العنوان ماشي هو المزوّد اللي عزلتيه (%s). ما تصيفط حتى شي حاجة.",
    'common.search.clear': 'مسح البحث'
  },
  en: {
    'tab.keys': 'Keys',
    'tab.models': 'Models',
    'tab.chats': 'Chats',
    'tab.chat': 'Chat',
    'common.back': 'Back',
    'common.close': 'Close',
    'common.cancel': 'Cancel',
    'common.next': 'Next',
    'common.save': 'Save',
    'common.show': 'show',
    'common.hide': 'hide',
    'common.retry': 'Retry',
    'common.copied': 'Copied',
    'common.copyFail': 'Could not copy',
    'keys.hero.title': 'Your keys',
    'keys.hero.text': 'Paste a key from any provider. Everything it can reach shows up on the next screen. Keys are stored on this device only, encrypted with your passphrase, and sent only as authentication to the address you configure for each key.',
    'keys.hero.relay': 'Relay',
    'keys.hero.storage': 'Storage',
    'keys.hero.lock': 'Lock now',
    'keys.empty.title': 'No keys yet',
    'keys.empty.text': 'Add your first key and its models load by themselves.',
    'keys.add': 'Add key',
    'keys.status.live': 'models',
    'keys.status.loading': 'loading models...',
    'keys.status.error': 'could not load',
    'keys.status.none': 'not loaded',
    'keys.edit': 'Edit',
    'keys.delete': 'Delete',
    'keys.deleted': 'Deleted',
    'keys.deleteAsk': 'Delete this key and its conversations? This cannot be undone.',
    'models.search': 'Search models',
    'models.refresh': 'Refresh models',
    'models.filter.all': 'All',
    'models.filter.chat': 'Chat',
    'models.filter.image': 'Image',
    'models.filter.video': 'Video',
    'models.fav': 'Favourites',
    'models.recent': 'Recent',
    'models.empty.title': 'Nothing here yet',
    'models.empty.text': 'Add a key first, then its models appear automatically.',
    'models.empty.search': 'No model matches that search.',
    'models.loading': 'Asking the provider what this key reaches...',
    'models.refreshing': 'Refreshing keys',
    'models.refreshed': 'Models refreshed',
    'models.addFirst': 'Add a key',
    'models.noModels': 'No models returned',
    'models.useRelay': 'Use the relay',
    'models.addManual': 'Add a model by hand',
    'models.manualPrompt': 'Model id from the provider (add :image or :video at the end to tag it)',
    'models.manualExists': 'That model is already there',
    'models.manualLong': 'That id is too long',
    'models.favOn': 'Added to favourites',
    'models.favOff': 'Removed from favourites',
    'chats.new': 'New chat',
    'chats.search': 'Search conversations',
    'chats.empty.title': 'No conversations yet',
    'chats.empty.text': 'Every conversation you start lands here with a title, so you can find it later.',
    'chats.today': 'Today',
    'chats.yesterday': 'Yesterday',
    'chats.earlier': 'Earlier',
    'chats.rename': 'Rename',
    'chats.renamePrompt': 'Conversation title',
    'chats.renamed': 'Title changed',
    'chats.none': 'No conversation matches that search.',
    'chat.new': 'New chat',
    'chat.ph': 'Message',
    'chat.attach': 'Attach a file',
    'chat.mic': 'Record a voice note',
    'chat.send': 'Send',
    'chat.stop': 'Stop',
    'chat.recStop': 'Stop and attach',
    'chat.recCancel': 'Cancel',
    'chat.pickModel': 'Pick a model first',
    'chat.keyGone': 'That key was deleted',
    'chat.originChanged': 'This key now points somewhere else, so this conversation stays with the old address. Open the model again to start a new one.',
    'chat.empty.pick': 'Choose a model',
    'chat.empty.pickText': 'Pick a model on the Models screen and start talking.',
    'chat.empty.addKey': 'Add a key',
    'chat.empty.addKeyText': 'There is no key yet. Add one, then its models appear.',
    'chat.empty.say': 'Say something',
    'chat.empty.sayText': 'Messages are stored only on this device. Tap a reply to copy it.',
    'chat.empty.media': 'Describe what to make',
    'chat.empty.mediaText': 'This model returns a file, not a conversation.',
    'chat.ph.video': 'Describe the video',
    'chat.ph.image': 'Describe the image',
    'chat.chip.sending': 'sending...',
    'chat.chip.failed': 'failed',
    'chat.chip.offline': 'disconnected',
    'chat.chip.stopped': 'stopped',
    'chat.retry': 'Retry',
    'chat.interrupted': 'The connection dropped before the reply finished. Nothing was resent automatically.',
    'chat.offlineNow': 'You are offline. Nothing was sent.',
    'chat.stopped': '(stopped)',
    'chat.noText': 'The provider finished without sending any text. That usually means the model id is not available to this key, or the provider wants a different request shape.',
    'chat.failedTitle': 'Could not reach the model.',
    'chat.nothingResent': 'Nothing was resent automatically.',
    'chat.relayHint': 'This provider refuses calls straight from a browser. A relay fixes it, and takes one line to set up.',
    'chat.relayBtn': 'Use the relay',
    'chat.stoppedMsg': 'stopped',
    'chat.retryHint': 'If the connection was the problem, retry from here.',
    'chat.draftKept': 'Your message is still in the box.',
    'chat.untitled': 'Untitled chat',
    'chat.messages': 'messages',
    'chat.modelGone': 'The model this conversation used is gone.',
    'wiz.add.title': 'Add a key',
    'wiz.edit.title': 'Edit key',
    'wiz.provider.title': 'Where is the key from?',
    'wiz.provider.hint': 'Pick the provider. If it is not listed, choose Something else and type the address yourself.',
    'wiz.address.title': 'Where should the key go?',
    'wiz.address.label': 'Provider address (Base URL)',
    'wiz.relay.title': 'Relay',
    'wiz.relay.hint': 'Some providers refuse calls from a browser, or block you when you are on a VPN. Turn the relay on and they go through it instead: requests leave from the relay, not from your address.',
    'wiz.relay.label': 'Relay address',
    'wiz.relay.note': 'With the relay on, your key and messages pass through it on the way to the provider. Read the worker code if you want to know exactly what it does.',
    'wiz.key.title': 'The key itself',
    'wiz.key.name': 'Name',
    'wiz.key.namePh': 'Google, Numes, WaveSpeed...',
    'wiz.key.key': 'API key',
    'wiz.key.ph': 'paste the key',
    'wiz.key.note': 'The key is stored encrypted on this device, and sent only to the address above.',
    'wiz.review.title': 'Before saving',
    'wiz.review.where': 'Where the key goes',
    'wiz.review.relayOn': 'Passes through the relay',
    'wiz.review.relayOff': 'Off, straight to the provider',
    'wiz.review.name': 'Name',
    'wiz.review.provider': 'Provider',
    'wiz.review.relay': 'Relay',
    'wiz.review.save': 'Save and connect',
    'wiz.step': 'Step',
    'wiz.connecting': 'Testing the key...',
    'wiz.connected': 'Connected, %s models found',
    'wiz.connectedOne': 'Connected, 1 model found',
    'wiz.connectedNone': 'Connected, but no models came back',
    'wiz.seeModels': 'See the models',
    'wiz.openChat': 'Start a chat',
    'wiz.retry': 'Try again',
    'wiz.fixRelay': 'Turn on the relay',
    'wiz.fixAddress': 'Fix the address',
    'wiz.fixKey': 'Paste the key again',
    'wiz.err.relay': 'This provider refuses calls from a browser. Turn on the relay and try again.',
    'wiz.err.key': 'The provider rejected the key. Copy it again from the provider dashboard and check it still works.',
    'wiz.err.address': 'The address does not look right. Check it and try again.',
    'wiz.err.net': 'Could not connect. Check your connection, or turn on the relay if the provider refuses browsers.',
    'wiz.err.other': 'Could not finish. See the message below.',
    'wiz.saved': 'Key saved',
    'wiz.baseRequired': 'Type the provider address',
    'wiz.nameRequired': 'Give the key a name',
    'wiz.keyRequired': 'Paste the key',
    'wiz.relayRequired': 'Type the relay address, or turn the relay off',
    'relay.title': 'Relay',
    'relay.hint': 'Some providers refuse calls from a browser, or block you when you are on a VPN. Put your relay worker address here and every request goes through it before it reaches the provider, leaving from the relay instead of your address.',
    'relay.off': 'Turn off',
    'relay.on': 'Relay on: ',
    'relay.offMsg': 'Relay off: requests go straight to each provider',
    'relay.paste': 'Paste the relay address, or press Turn off',
    'lock.title.welcome': 'API',
    'lock.title.create': 'Set a passphrase',
    'lock.title.unlock': 'Unlock',
    'lock.intro1': 'Take a key from any provider (OpenAI, Gemini, Claude...) and the app shows every model it reaches.',
    'lock.intro2': 'Talk to any of those models here. Every conversation is kept with its own title in the archive.',
    'lock.intro3': 'Keys are stored on this phone, encrypted with your passphrase, and sent only to the provider you choose.',
    'lock.text.welcome': 'The app runs on its own, on this device.',
    'lock.text.create': 'Your keys are encrypted on this device with a passphrase you choose. There is no recovery: if you forget it, you paste your keys in again.',
    'lock.text.unlock': 'Enter your passphrase to open your keys.',
    'lock.ph.pass': 'Passphrase',
    'lock.ph.pass2': 'Passphrase again',
    'lock.btn.create': 'Create and open',
    'lock.btn.unlock': 'Unlock',
    'lock.btn.continue': 'Let us start',
    'lock.match.ok': 'The two passphrases match',
    'lock.match.no': 'They do not match yet',
    'lock.match.short': 'At least 8 characters',
    'lock.err.short': 'Use at least 8 characters.',
    'lock.err.mismatch': 'The two passphrases do not match.',
    'lock.err.wrong': 'That passphrase does not open this store.',
    'lock.err.storage': 'This browser would not store the encrypted data. Private mode or blocked storage usually causes it.',
    'lock.note': 'Keys are stored on this device only, encrypted with this passphrase, and sent only as authentication to the address you configure for each key. There is no recovery for a forgotten passphrase.',
    'lock.legacy': 'Your saved keys were found in plain storage. Set a passphrase and they move into the encrypted store.',
    'lock.legacyDone': 'Moved your saved keys into the encrypted store',
    'storage.title': 'Storage',
    'storage.report': 'Stored on this device: %k keys, %c conversations, about %s KB.\n\nType a number of the oldest conversations to delete, or leave it empty to cancel.',
    'storage.deleted': 'Deleted %s old conversation(s)',
    'storage.bad': 'That was not a number',
    'lock.ask': 'Lock now? You will need your passphrase to get back in.',
    'lock.changed': 'Passphrase changed',
    'lock.changeAsk': 'New passphrase for this device (at least 8 characters)',
    'lock.changeAgain': 'Type it again',
    'lock.saveFail': 'Could not save: ',
    'err.reach': "Could not reach %s. The address may be wrong, the network may be down, or this provider may refuse calls from a browser.",
    'err.reachRelay': "Could not reach the relay at %s. Check the relay address and that the worker is deployed.",
    'err.timeout': "The provider did not answer within %s seconds.",
    'err.quiet': "The stream went quiet for %s seconds and was stopped.",
    'err.https': "Use the https address. On http your key would travel in clear text.",
    'err.warnHttp': "This is http, not https: the key and your messages travel unencrypted.",
    'err.warnPriv': "This is a local or private network address.",
    'err.warnHost': "The address %s is not a host this app knows for this provider.",
    'err.urlUser': "The address carries a username or password. Remove it and put the key in the key field.",
    'err.urlQuery': "The address carries a query string. Give the plain base URL only.",
    'err.urlHash': "The address carries a fragment. Give the plain base URL only.",
    'err.urlFull': "That is not a full address. It must start with https://",
    'err.urlBad': "That is not a full address",
    'err.relayFull': "That is not a full relay address. It must start with https://",
    'err.relayUser': "The relay address carries a username or password",
    'err.relayQuery': "Give the plain relay address, without a query or fragment",
    'err.relayHttps': "Use the https relay address",
    'err.sameOrigin': "Stopped: that address is not the provider you configured (%s). Nothing was sent.",
    'common.search.clear': 'Clear search'
  }
};

function t(key) {
  const table = I18N[lang] || I18N.ar;
  const v = table[key];
  if (v != null) return v;
  const en = I18N.en[key];
  return en != null ? en : key;
}

function tf(key) {
  let out = t(key);
  const args = Array.prototype.slice.call(arguments, 1);
  args.forEach(a => { out = out.replace('%s', a).replace('%k', a).replace('%c', a); });
  return out;
}

function applyI18n() {
  $$('[data-i18n]').forEach(n => { const v = t(n.dataset.i18n); if (v) n.textContent = v; });
  $$('[data-i18n-ph]').forEach(n => { n.placeholder = t(n.dataset.i18nPh); });
  $$('[data-i18n-aria]').forEach(n => { n.setAttribute('aria-label', t(n.dataset.i18nAria)); });
}

function setLang(next, persist) {
  lang = next === 'en' ? 'en' : 'ar';
  if (persist) { state.lang = lang; save(); }
  const root = document.documentElement;
  root.lang = lang;
  root.dir = lang === 'ar' ? 'rtl' : 'ltr';
  const lb = $('#langBtn');
  if (lb) lb.textContent = lang === 'ar' ? 'EN' : 'ع';
  $$('#lockLang button').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === lang ? 'true' : 'false'));
  applyI18n();
  refreshLockText();
  if (!locked) {
    renderKeys();
    renderModels();
    renderChats();
    renderChatTop();
    renderChat();
    if (wiz && !$('#wiz').hidden) renderWizard();
  }
}

/* ---------------- small helpers ---------------- */

function uid() {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}

function hueOf(str) { return hash(str) % 360; }

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg, ms = 2600) {
  const el0 = $('#toast');
  el0.textContent = String(msg).slice(0, 300);
  el0.hidden = false;
  clearTimeout(el0._t);
  el0._t = setTimeout(() => { el0.hidden = true; }, ms);
}

function initials(name) {
  const clean = String(name).replace(/^[A-Za-z0-9]+:\s*/, ' ');
  const tokens = clean.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!tokens.length) return '?';
  if (tokens.length === 1) {
    const w = tokens[0];
    const digit = w.match(/\d/);
    if (digit && w.length > 2) return (w[0] + digit[0]).toUpperCase();
    return w.slice(0, 2).toUpperCase();
  }
  const first = tokens[0][0], last = tokens[tokens.length - 1][0];
  return (first !== last ? first + last : first + tokens[1][0]).toUpperCase();
}

let iconSeq = 0;
function iconSVG(seed, name) {
  const h = hueOf(seed);
  const h2 = (h + 44) % 360;
  const id = 'g' + (++iconSeq);
  const letters = initials(name);
  const fs = letters.length > 1 ? 15.5 : 19;
  const variant = hash(seed) % 4;
  let deco;
  if (variant === 0) deco = '<circle cx="35" cy="9" r="15" fill="#fff" opacity=".14"/>';
  else if (variant === 1) deco = '<path d="M-6 32 L22 46 L50 28 L50 50 L-6 50 Z" fill="#000" opacity=".13"/>';
  else if (variant === 2) deco = '<rect x="27" y="-7" width="24" height="24" rx="7" fill="#fff" opacity=".13" transform="rotate(20 39 5)"/>';
  else deco = '<circle cx="8" cy="40" r="17" fill="#000" opacity=".10"/>';
  return '<svg viewBox="0 0 44 44" aria-hidden="true"><defs><linearGradient id="' + id + '" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="hsl(' + h + ' 78% 63%)"/><stop offset="1" stop-color="hsl(' + h2 + ' 72% 47%)"/>' +
    '</linearGradient></defs><rect width="44" height="44" rx="13" fill="url(#' + id + ')"/>' + deco +
    '<text x="22" y="22" text-anchor="middle" dominant-baseline="central" font-family="-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif" font-size="' + fs + '" font-weight="800" fill="#0b0d12" opacity=".92">' + esc(letters) + '</text></svg>';
}

function keyById(id) { return state.keys.find(k => k.id === id); }

function shortLabel(k) {
  const map = { openai: 'OpenAI-compatible', gemini: 'Gemini', anthropic: 'Claude', byteplus: 'BytePlus', wavespeed: 'WaveSpeed', wavespeed_llm: 'WaveSpeed LLM', runware: 'Runware', custom: 'Custom' };
  return map[k.provider] || k.provider;
}

function safeKind(k) { return KINDS.includes(k) ? k : 'other'; }

function originOf(base) {
  try { return new URL(base).origin; } catch (e) { return ''; }
}

function modelRef(keyId, modelId) { return keyId + '::' + modelId; }

/* ---------------- conversations ---------------- */

function currentConv() {
  if (!state.active || !state.active.convId) return null;
  return state.chats[state.active.convId] || null;
}

function convById(id) { return (id && state.chats[id]) || null; }

function clipTitle(text) {
  const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > TITLE_MAX ? clean.slice(0, TITLE_MAX).trim() + '\u2026' : clean;
}

function convTitle(conv) {
  if (!conv) return '';
  if (conv.title) return conv.title;
  const first = (conv.messages || []).find(m => m.role === 'user' && m.text);
  return first ? clipTitle(first.text) : t('chat.untitled');
}

function sortedConvs() {
  return Object.keys(state.chats)
    .map(id => state.chats[id])
    .filter(c => c && Array.isArray(c.messages))
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
}

function newestConv() {
  const all = sortedConvs();
  return all.length ? all[0] : null;
}

function convCountLabel(conv) {
  const n = (conv.messages || []).filter(m => m.role === 'user').length;
  return n + ' ' + t('chat.messages');
}

function modelKeyOf(conv) { return conv ? modelRef(conv.keyId, conv.modelId) : ''; }

/* ---------------- favourites ---------------- */

function isFav(keyId, modelId) {
  return state.favs.indexOf(modelRef(keyId, modelId)) >= 0;
}

function toggleFav(keyId, modelId) {
  const ref = modelRef(keyId, modelId);
  const at = state.favs.indexOf(ref);
  if (at >= 0) state.favs.splice(at, 1); else state.favs.push(ref);
  save();
  renderModels();
  toast(at >= 0 ? t('models.favOff') : t('models.favOn'));
}

/* ---------------- encrypted store ---------------- */

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(DB_STORE)) r.result.createObjectStore(DB_STORE); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function idbGet(k) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(k);
    tx.onsuccess = () => res(tx.result);
    tx.onerror = () => rej(tx.error);
  });
}

async function idbSet(k, v) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).put(v, k);
    tx.onsuccess = () => res(true);
    tx.onerror = () => rej(tx.error);
  });
}

async function deriveKek(passphrase, salt, iterations) {
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

async function newVaultKeys(passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const kek = await deriveKek(passphrase, salt, KDF_ITER);
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const kekIv = crypto.getRandomValues(new Uint8Array(12));
  const wrappedKey = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: kekIv }, kek, raw);
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  return { vault: { salt, iterations: KDF_ITER, kekIv, wrappedKey }, key, raw };
}

async function encryptState(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, dataKey, bytes);
  return { v: SCHEMA, iv, ct, kdf: { salt: vault.salt, iterations: vault.iterations, kekIv: vault.kekIv, wrappedKey: vault.wrappedKey } };
}

async function decryptState(rec, passphrase) {
  const kek = await deriveKek(passphrase, rec.kdf.salt, rec.kdf.iterations);
  const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.kdf.kekIv }, kek, rec.kdf.wrappedKey));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, key, rec.ct);
  return { key, raw, vault: { salt: rec.kdf.salt, iterations: rec.kdf.iterations, kekIv: rec.kdf.kekIv, wrappedKey: rec.kdf.wrappedKey }, data: JSON.parse(new TextDecoder().decode(bytes)) };
}

let activePass = null;

function validateState(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('not an object');
  if (!Array.isArray(obj.keys)) obj.keys = [];
  if (!obj.models || typeof obj.models !== 'object') obj.models = {};
  if (!obj.chats || typeof obj.chats !== 'object') obj.chats = {};
  obj.relay = typeof obj.relay === 'string' ? obj.relay : '';
  obj.lang = (obj.lang === 'ar' || obj.lang === 'en') ? obj.lang : '';
  obj.favs = Array.isArray(obj.favs) ? obj.favs.filter(x => typeof x === 'string').slice(0, 500) : [];
  obj.keys = obj.keys.filter(k => k && typeof k.id === 'string' && typeof k.name === 'string' && typeof k.key === 'string' && PROVIDERS[k.provider]);
  Object.keys(obj.chats).forEach(id => {
    const c = obj.chats[id];
    if (!c || !Array.isArray(c.messages)) { delete obj.chats[id]; return; }
    c.messages = c.messages.filter(m => m && typeof m.text === 'string' && (m.role === 'user' || m.role === 'assistant'));
    c.messages.forEach(m => { if (!m.id) m.id = uid(); });
    if (!c.id) c.id = id;                            // v2 conversations were keyed by key+model
    if (typeof c.title !== 'string') c.title = '';
    if (!c.created) c.created = c.ts || Date.now();
    if (!c.ts) c.ts = c.created;
    if (!c.modelName) c.modelName = c.modelId || '';
    c.kind = safeKind(c.kind);
    if (c.draft == null) c.draft = '';
    if (typeof c.draft !== 'string') c.draft = '';
    // a reply left mid-stream by a closed tab is not streaming any more
    const last = c.messages[c.messages.length - 1];
    if (last && last.role === 'assistant' && last.streaming) {
      last.streaming = false;
      last.chip = 'failed';
      last.retryable = true;
      if (!last.text) last.text = t('chat.interrupted');
    }
  });
  if (obj.active && (!obj.active.convId || !obj.chats[obj.active.convId])) obj.active = null;
  if (!obj.tab || ['keys', 'models', 'chats', 'chat'].indexOf(obj.tab) < 0) obj.tab = 'keys';
  obj.v = SCHEMA;
  return obj;
}

async function save() {
  if (locked || !dataKey) return false;
  clearTimeout(saveTimer);
  return new Promise(resolve => {
    saveTimer = setTimeout(async () => {
      try {
        const rec = await encryptState(state);
        await idbSet(DB_KEY, rec);
        resolve(true);
      } catch (e) {
        toast(t('lock.saveFail') + (e.message || e), 5000);
        resolve(false);
      }
    }, 220);
  });
}

async function saveNow() {
  if (locked || !dataKey) return false;
  try { await idbSet(DB_KEY, await encryptState(state)); return true; }
  catch (e) { toast(t('lock.saveFail') + (e.message || e), 5000); return false; }
}

/* ---------------- destination validation ---------------- */

function privateHost(host) {
  const h = host.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  return false;
}

function validateBase(raw, provider) {
  const text = String(raw || '').trim();
  if (!text) throw new Error(t('wiz.baseRequired'));
  let u;
  try { u = new URL(text); } catch (e) { throw new Error(t('err.urlFull')); }
  if (!u.protocol || !u.host) throw new Error(t('err.urlBad'));
  if (u.username || u.password) throw new Error(t('err.urlUser'));
  if (u.search) throw new Error(t('err.urlQuery'));
  if (u.hash) throw new Error(t('err.urlHash'));
  const warnings = [];
  const priv = privateHost(u.hostname);
  if (u.protocol !== 'https:' && !priv) throw new Error(t('err.https'));
  if (u.protocol === 'http:') warnings.push(t('err.warnHttp'));
  if (priv) warnings.push(t('err.warnPriv'));
  const known = (KNOWN_HOSTS[provider] || []).includes(u.hostname.toLowerCase());
  if (!known && provider !== 'custom' && provider !== 'openai') {
    warnings.push(tf('err.warnHost', u.hostname));
  }
  return { url: u.origin + u.pathname.replace(/\/+$/, ''), origin: u.origin, host: u.host, warnings };
}

function baseOf(key) {
  const b = validateBase(key.base || (PROVIDERS[key.provider] && PROVIDERS[key.provider].base), key.provider);
  return b.url;
}

function sameOriginUrl(url, base) {
  let target, b;
  try { b = new URL(base); target = new URL(url, base); } catch (e) { throw new Error('Could not build the request address'); }
  if (target.origin !== b.origin) throw new Error(tf('err.sameOrigin', b.origin));
  return target.toString();
}

function safeModelId(id) {
  const s = String(id == null ? '' : id);
  if (!s || s.length > 200) throw new Error('That model id is not usable');
  if (s.includes('..') || s.includes('//') || s.startsWith('/') || s.includes('\\')) throw new Error('That model id is not a plain id');
  if (!/^[A-Za-z0-9._:\/-]+$/.test(s)) throw new Error('That model id has characters the app will not send');
  return s.split('/').map(encodeURIComponent).join('/');
}

function safeTaskId(id) {
  const s = String(id == null ? '' : id);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(s)) throw new Error('The provider returned a task id the app will not use');
  return s;
}

/* ---------------- requests ---------------- */

function sleep(ms, signal) {
  return new Promise((res, rej) => {
    const timer = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(timer); rej(domAbort()); }, { once: true });
  });
}

function domAbort() { return new DOMException('Aborted', 'AbortError'); }

const RELAY_HEADERS = new Set(['authorization', 'x-api-key', 'x-goog-api-key', 'anthropic-version', 'anthropic-dangerous-direct-browser-access', 'content-type', 'accept']);

function validateRelay(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error(t('wiz.relayRequired'));
  let u;
  try { u = new URL(text); } catch (e) { throw new Error(t('err.relayFull')); }
  if (u.username || u.password) throw new Error(t('err.relayUser'));
  if (u.search || u.hash) throw new Error(t('err.relayQuery'));
  if (u.protocol !== 'https:' && !privateHost(u.hostname)) throw new Error(t('err.relayHttps'));
  return { url: u.origin + u.pathname.replace(/\/+$/, ''), host: u.host };
}

async function apiFetch(url, opts, base, cfg) {
  const safe = sameOriginUrl(url, base);
  const common = { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
  let target = safe;
  let o = Object.assign({}, opts, common);

  if (state.relay) {
    const relay = validateRelay(state.relay);
    const headers = {};
    Object.entries(opts.headers || {}).forEach(([k, v]) => {
      if (RELAY_HEADERS.has(String(k).toLowerCase()) && typeof v === 'string') headers[k] = v;
    });
    o = Object.assign({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: safe,
        method: String(opts.method || 'GET').toUpperCase(),
        headers,
        body: typeof opts.body === 'string' ? opts.body : null
      })
    }, common);
    target = relay.url + '/relay';
  }
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (cfg && cfg.signal) {
    if (cfg.signal.aborted) throw domAbort();
    cfg.signal.addEventListener('abort', onAbort, { once: true });
  }
  const connectMs = (cfg && cfg.connectMs) || CONNECT_TIMEOUT_MS;
  let timer = setTimeout(() => ac.abort(new DOMException('Timed out connecting', 'TimeoutError')), connectMs);
  try {
    const res = await fetch(target, Object.assign({}, o, { signal: ac.signal }));
    clearTimeout(timer); timer = null;
    return res;
  } catch (e) {
    if (e && e.name === 'TypeError') {
      const err = new Error(state.relay
        ? tf('err.reachRelay', validateRelay(state.relay).host)
        : tf('err.reach', originOf(safe)));
      err.corsHint = !state.relay;
      err.network = true;
      throw err;
    }
    if (e && e.name === 'TimeoutError') {
      const err = new Error(tf('err.timeout', Math.round(connectMs / 1000)));
      err.network = true;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
    if (cfg && cfg.signal) cfg.signal.removeEventListener('abort', onAbort);
  }
}

async function readTextCapped(res, cap) {
  const buf = await res.arrayBuffer();
  if (buf.byteLength > cap) throw new Error('The provider sent more data than the app will read in one response.');
  return new TextDecoder().decode(buf);
}

async function readJson(res, cap) {
  const text = await readTextCapped(res, cap || MAX_JSON_BODY);
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) { throw new Error('The provider sent something that is not JSON.'); }
}

function errorFrom(body, status, fallback) {
  if (body && body.error) {
    const e = body.error;
    if (typeof e === 'string') return e;
    if (e.message) return String(e.message);
  }
  if (body && body.message) return String(body.message);
  return fallback || ('HTTP ' + status);
}

async function jfetch(url, opts, base, cfg) {
  const res = await apiFetch(url, opts, base, cfg);
  const body = await readJson(res);
  if (!res.ok) {
    const err = new Error(errorFrom(body, res.status));
    err.status = res.status;
    throw err;
  }
  return body;
}

async function getWithRetry(url, opts, base, cfg) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await apiFetch(url, opts, base, cfg);
      if (res.status === 429 || res.status >= 500) {
        last = new Error('The provider answered HTTP ' + res.status + '.');
        last.status = res.status;
        if (i < 2) { await sleep(600 * Math.pow(2, i) + Math.random() * 300, cfg && cfg.signal); continue; }
        throw last;
      }
      const body = await readJson(res);
      if (!res.ok) {
        const err = new Error(errorFrom(body, res.status));
        err.status = res.status;
        throw err;
      }
      return body;
    } catch (e) {
      last = e;
      if (e.name === 'AbortError') throw e;
      if (e.status && e.status < 500 && e.status !== 429) throw e;
      if (i < 2) { await sleep(600 * Math.pow(2, i) + Math.random() * 300, cfg && cfg.signal); continue; }
      throw e;
    }
  }
  throw last;
}

/* ---------------- SSE ---------------- */

async function sseStream(res, onEvent, cfg) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/json')) {
    const body = await readJson(res);
    onEvent({ __whole: body });
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const idleMs = (cfg && cfg.idleMs) || IDLE_TIMEOUT_MS;
  const signal = cfg && cfg.signal;

  const readWithIdle = () => new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { reader.cancel(); } catch (e) {}
      reject(new Error(tf('err.quiet', Math.round(idleMs / 1000))));
    }, idleMs);
    const onAb = () => {
      if (done) return;
      done = true; clearTimeout(timer);
      try { reader.cancel(); } catch (e) {}
      reject(domAbort());
    };
    if (signal) signal.addEventListener('abort', onAb, { once: true });
    reader.read().then(r => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAb);
      resolve(r);
    }, e => { if (done) return; done = true; clearTimeout(timer); reject(e); });
  });

  const dispatch = chunk => {
    for (const line of chunk.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { onEvent(JSON.parse(data)); } catch (e) { /* keep-alive or partial frame */ }
    }
  };

  while (true) {
    const r = await readWithIdle();
    if (r.done) break;
    buf += dec.decode(r.value, { stream: true }).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      dispatch(buf.slice(0, idx));
      buf = buf.slice(idx + 2);
    }
  }
  buf += dec.decode();
  if (buf.trim()) dispatch(buf.replace(/\r\n/g, '\n'));
}

/* ---------------- discovery ---------------- */

function guessKind(id) {
  const s = String(id).toLowerCase();
  if (/(sora|veo|kling|seedance|hunyuan-video|wan-?2|wan2|pika|luma|video|t2v|i2v|omni-1)/.test(s)) return 'video';
  if (/(dall-e|dalle|flux|sdxl|sd3|stable-diffusion|imagen|nano-banana|image|midjourney|ideogram|recraft|z-image|photo)/.test(s)) return 'image';
  return 'chat';
}

function normModels(rows, mapper) {
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    if (out.length >= MAX_MODELS_PER_KEY) break;
    let m;
    try { m = mapper(row); } catch (e) { continue; }
    if (!m || !m.id || typeof m.id !== 'string') continue;
    const id = m.id.slice(0, 200);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: String(m.name || id).slice(0, 120), kind: safeKind(m.kind) });
  }
  return out;
}

async function discoverOpenAI(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  const list = Array.isArray(body) ? body : (body && (body.data || body.models)) || [];
  return normModels(Array.isArray(list) ? list : [], m => {
    const id = m.id || m.name;
    let kind = guessKind(id);
    const arch = m.architecture;
    if (arch && Array.isArray(arch.output_modalities) && arch.output_modalities.length) {
      const out = arch.output_modalities;
      kind = out.includes('video') ? 'video' : out.includes('image') ? 'image' : out.includes('audio') ? 'audio' : 'chat';
    }
    return { id, name: m.name && m.name !== id ? m.name : id, kind };
  });
}

async function discoverGemini(key, cfg) {
  const base = baseOf(key);
  const rows = [];
  let page = '';
  for (let i = 0; i < 4; i++) {
    const url = base + '/models?pageSize=200' + (page ? '&pageToken=' + encodeURIComponent(page) : '');
    const body = await getWithRetry(url, { headers: { 'x-goog-api-key': key.key } }, base, cfg);
    (Array.isArray(body && body.models) ? body.models : []).forEach(m => rows.push(m));
    page = body && body.nextPageToken;
    if (!page || rows.length >= MAX_MODELS_PER_KEY) break;
  }
  return normModels(rows, m => {
    const id = String(m.name || '').replace(/^models\//, '');
    const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
    let kind = 'chat';
    if (methods.includes('predictLongRunning') || /veo|omni-1|video/.test(id)) kind = 'video';
    else if (/-image|imagen|image-preview/.test(id)) kind = 'image';
    else if (!methods.includes('generateContent')) kind = 'other';
    return { id, name: m.displayName || id, kind };
  });
}

async function discoverAnthropic(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/v1/models?limit=100', {
    headers: {
      'x-api-key': key.key,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true'
    }
  }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => ({ id: m.id, name: m.display_name || m.id, kind: 'chat' }));
}

async function discoverByteplus(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => {
    const d = String(m.domain || '').toLowerCase();
    const kind = d.includes('video') ? 'video' : d.includes('image') ? 'image' : d.includes('audio') ? 'audio'
      : (d.includes('embedding') || d.includes('3d')) ? 'other' : 'chat';
    return { id: m.id || m.name, name: m.name || m.id, kind };
  });
}

async function discoverWaveSpeed(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => {
    const kind0 = String(m.type || '').toLowerCase();
    const kind = kind0.includes('video') ? 'video' : kind0.includes('image') ? 'image' : kind0.includes('audio') ? 'audio' : 'chat';
    return { id: m.model_id || m.name, name: m.model_id || m.name, kind };
  });
}

async function discoverRunware(key, cfg) {
  const base = baseOf(key);
  const res = await apiFetch(base, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify([{ taskType: 'modelSearch', taskUUID: uuid(), limit: 100, offset: 0 }])
  }, base, cfg);
  const body = await readJson(res);
  if (!res.ok) throw new Error(errorFrom(body, res.status));
  const rows = Array.isArray(body && body.data) ? body.data : [];
  return normModels(rows, m => {
    const id = m.air || m.model || m.id;
    const cat = String(m.category || m.type || '').toLowerCase();
    const kind = cat.includes('video') ? 'video' : (cat.includes('text') || cat.includes('llm')) ? 'chat' : 'image';
    return { id, name: m.name || id, kind };
  });
}

async function discoverNone() { return []; }

async function loadModels(key, quiet) {
  key.status = 'loading';
  key.error = '';
  key.hint = '';
  renderKeys();
  if (!quiet) renderModels();
  try {
    const list = await PROVIDERS[key.provider].discover(key, {});
    state.models[key.id] = { ts: Date.now(), list };
    key.status = 'live';
    key.count = list.length;
    key.error = '';
    await save();
    renderKeys();
    renderModels();
    if (!quiet) toast(list.length + ' ' + t('keys.status.live') + ' \u00b7 ' + key.name);
    return { ok: true, count: list.length };
  } catch (e) {
    const msg = (e.message || String(e)).slice(0, 300);
    key.status = 'error';
    key.hint = (e.corsHint && !state.relay) ? 'relay' : '';
    key.error = msg;
    state.models[key.id] = state.models[key.id] || { ts: 0, list: [] };
    await save();
    renderKeys();
    renderModels();
    if (!quiet && key.hint) toast(key.name + ': ' + t('wiz.err.relay'), 5200);
    else if (!quiet) toast(t('keys.status.error') + ': ' + msg, 5200);
    return { ok: false, message: msg, corsHint: !!e.corsHint, status: e.status || 0, network: !!e.network };
  }
}

/* ---------------- chat ---------------- */

function buildOpenAIContent(m) {
  const atts = m.atts || [];
  const imgs = atts.filter(a => a.kind === 'image');
  if (!imgs.length) return m.text || '';
  const parts = [];
  if (m.text) parts.push({ type: 'text', text: m.text });
  imgs.forEach(a => parts.push({ type: 'image_url', image_url: { url: a.dataUrl } }));
  return parts;
}

function geminiParts(m) {
  const parts = [];
  if (m.text) parts.push({ text: m.text });
  (m.atts || []).forEach(a => {
    if (a.kind === 'image' || a.kind === 'audio') parts.push({ inline_data: { mime_type: a.mime, data: a.b64 } });
    else if (a.kind === 'text') parts.push({ text: '\n\n[file ' + a.name + ']\n' + a.text });
  });
  return parts.length ? parts : [{ text: '' }];
}

function contentText(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(p => (typeof p === 'string' ? p : (p && p.text) || '')).join('');
  return '';
}

function openaiDelta(ev) {
  if (ev.__whole) {
    const ch = ev.__whole.choices && ev.__whole.choices[0];
    const content = ch && ((ch.message && ch.message.content) || ch.text);
    return contentText(content);
  }
  const ch = ev.choices && ev.choices[0];
  if (!ch) return '';
  const d = ch.delta || ch.message;
  return contentText(d && d.content);
}

async function chatOpenAI(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = { model, stream: true, messages: msgs.map(m => ({ role: m.role, content: buildOpenAIContent(m) })) };
  const res = await apiFetch(base + '/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  await sseStream(res, ev => { const txt = openaiDelta(ev); if (txt) onDelta(txt); }, { signal });
}

async function chatGemini(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = { contents: msgs.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: geminiParts(m) })) };
  const res = await apiFetch(base + '/models/' + safeModelId(model) + ':streamGenerateContent?alt=sse', {
    method: 'POST',
    headers: { 'x-goog-api-key': key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  let blocked = '';
  await sseStream(res, ev => {
    if (ev.__whole) {
      const w = ev.__whole;
      if (w.promptFeedback && w.promptFeedback.blockReason) blocked = 'Gemini blocked this prompt: ' + w.promptFeedback.blockReason;
      const c = w.candidates && w.candidates[0];
      if (c) {
        if (c.finishReason && c.finishReason !== 'STOP' && c.finishReason !== 'MAX_TOKENS' && !c.content) blocked = 'Gemini stopped: ' + c.finishReason;
        (c.content && c.content.parts || []).forEach(p => { if (p.text) onDelta(p.text); });
      }
      return;
    }
    if (ev.promptFeedback && ev.promptFeedback.blockReason) { blocked = 'Gemini blocked this prompt: ' + ev.promptFeedback.blockReason; return; }
    const c = ev.candidates && ev.candidates[0];
    if (!c) return;
    (c.content && c.content.parts || []).forEach(p => { if (p.text) onDelta(p.text); });
  }, { signal });
  if (blocked) throw new Error(blocked);
}

async function chatAnthropic(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = {
    model, max_tokens: 4096, stream: true,
    messages: msgs.map(m => {
      const imgs = (m.atts || []).filter(a => a.kind === 'image');
      if (!imgs.length) return { role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text || '' };
      return {
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: [{ type: 'text', text: m.text || '' }].concat(imgs.map(a => ({
          type: 'image', source: { type: 'base64', media_type: a.mime, data: a.b64 }
        })))
      };
    })
  };
  const res = await apiFetch(base + '/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': key.key,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  let midError = '';
  await sseStream(res, ev => {
    if (ev.__whole) {
      (ev.__whole.content || []).forEach(b => { if (b.type === 'text' && b.text) onDelta(b.text); });
      return;
    }
    if (ev.type === 'error') { midError = (ev.error && ev.error.message) || 'the stream reported an error'; return; }
    if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta.text === 'string') onDelta(ev.delta.text);
  }, { signal });
  if (midError) throw new Error('Anthropic stopped mid-reply: ' + midError);
}

/* ---------------- image and video jobs ---------------- */

function setMediaJob(job) { state.mediaJob = job; save(); }

async function pollUntil(fetchStep, signal, onStatus, label) {
  for (let i = 0; i < 140; i++) {
    await sleep(3000, signal);
    onStatus && onStatus('working... ' + Math.round((i + 1) * 3) + 's');
    const r = await fetchStep(signal);
    if (r && r.done) return r.value;
    if (r && r.failed) throw new Error(label + ' ' + r.failed);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function chatTask(key, model, msgs, onDelta, signal, onStatus, kind) {
  const last = msgs[msgs.length - 1];
  const prompt = (last && last.text) || '';
  kind = kind || 'video';
  const base = baseOf(key);
  const convId = state.active ? state.active.convId : null;

  if (key.provider === 'wavespeed') {
    const sub = await jfetch(base + '/' + safeModelId(model), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, size: kind === 'video' ? '720*1280' : '1024*1024' })
    }, base, { signal });
    const id = safeTaskId(sub && sub.data && (sub.data.id || sub.data.taskId));
    setMediaJob({ convId, keyId: key.id, provider: 'wavespeed', model, kind, taskId: id, origin: originOf(base), startedAt: Date.now() });
    const url = base + '/predictions/' + encodeURIComponent(id) + '/result';
    const out = await pollUntil(async s => {
      const r = await getWithRetry(url, { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      const d = (r && r.data) || {};
      if (d.status === 'completed') return { done: true, value: (d.outputs || [])[0] };
      if (['failed', 'cancelled', 'timeout', 'deleted'].includes(d.status)) return { failed: d.status + (d.error ? ': ' + d.error : '') };
      return {};
    }, signal, onStatus, 'the task');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no output');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'runware') {
    const task = {
      taskType: kind === 'video' ? 'videoInference' : 'imageInference',
      taskUUID: uuid(),
      model: safeModelId(model),
      positivePrompt: prompt,
      numberResults: 1,
      outputFormat: kind === 'video' ? 'MP4' : 'WEBP',
      width: 1024,
      height: kind === 'video' ? 576 : 1024
    };
    onStatus && onStatus('working...');
    const r = await jfetch(base, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify([task])
    }, base, { signal });
    const d = (r && r.data && r.data[0]) || {};
    const out = d.videoURL || d.imageURL || (d.imageURLs && d.imageURLs[0]) || (d.videoURLs && d.videoURLs[0]);
    if (!out) throw new Error('No output URL in the response');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'gemini') {
    const sub = await jfetch(base + '/models/' + safeModelId(model) + ':predictLongRunning', {
      method: 'POST',
      headers: { 'x-goog-api-key': key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ instances: [{ prompt }], parameters: { aspectRatio: '9:16', sampleCount: 1 } })
    }, base, { signal });
    const name = safeModelId(sub && sub.name);
    setMediaJob({ convId, keyId: key.id, provider: 'gemini', model, kind, taskId: name, origin: originOf(base), startedAt: Date.now() });
    const out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/' + name, { headers: { 'x-goog-api-key': key.key } }, base, { signal: s });
      if (r && r.done) {
        const resp = r.response || {};
        const sample = ((resp.generateVideoResponse || {}).generatedSamples || resp.predictions || [])[0] || {};
        return { done: true, value: (sample.video && sample.video.uri) || sample.videoUri || sample.uri };
      }
      return {};
    }, signal, onStatus, 'the video');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no video link');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'byteplus') {
    const sub = await jfetch(base + '/contents/generations/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: safeModelId(model), content: [{ type: 'text', text: prompt }] })
    }, base, { signal });
    const id = safeTaskId(sub && sub.id);
    setMediaJob({ convId, keyId: key.id, provider: 'byteplus', model, kind, taskId: id, origin: originOf(base), startedAt: Date.now() });
    const out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/contents/generations/tasks/' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      if (r && r.status === 'succeeded') return { done: true, value: r.content && r.content.video_url };
      if (r && r.status === 'failed') return { failed: (r.error && (r.error.message || r.error)) || 'with an error' };
      return {};
    }, signal, onStatus, 'the video');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no video link');
    onDelta(String(out));
    return;
  }

  throw new Error('This provider needs a model id typed by hand before it can generate');
}

async function resumeJob(conv, replyMsg) {
  const job = state.mediaJob;
  if (!job || !state.active || job.convId !== state.active.convId) return false;
  const key = keyById(job.keyId);
  if (!key) { setMediaJob(null); return false; }
  const base = baseOf(key);
  if (originOf(base) !== job.origin) { setMediaJob(null); throw new Error('The base URL for this key changed, so the old job cannot be collected.'); }
  replyMsg.status = 'resuming the job started at ' + new Date(job.startedAt).toLocaleTimeString();
  renderChat();
  const onStatus = s => { replyMsg.status = s; renderChat(); };
  let out;
  if (job.provider === 'wavespeed') {
    const url = base + '/predictions/' + encodeURIComponent(safeTaskId(job.taskId)) + '/result';
    out = await pollUntil(async s => {
      const r = await getWithRetry(url, { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      const d = (r && r.data) || {};
      if (d.status === 'completed') return { done: true, value: (d.outputs || [])[0] };
      if (['failed', 'cancelled', 'timeout', 'deleted'].includes(d.status)) return { failed: d.status };
      return {};
    }, null, onStatus, 'the task');
  } else if (job.provider === 'gemini') {
    const name = safeModelId(job.taskId);
    out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/' + name, { headers: { 'x-goog-api-key': key.key } }, base, { signal: s });
      if (r && r.done) {
        const resp = r.response || {};
        const sample = ((resp.generateVideoResponse || {}).generatedSamples || resp.predictions || [])[0] || {};
        return { done: true, value: (sample.video && sample.video.uri) || sample.uri };
      }
      return {};
    }, null, onStatus, 'the video');
  } else if (job.provider === 'byteplus') {
    out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/contents/generations/tasks/' + encodeURIComponent(safeTaskId(job.taskId)), { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      if (r && r.status === 'succeeded') return { done: true, value: r.content && r.content.video_url };
      if (r && r.status === 'failed') return { failed: 'failed' };
      return {};
    }, null, onStatus, 'the video');
  } else {
    setMediaJob(null);
    return false;
  }
  setMediaJob(null);
  replyMsg.status = '';
  replyMsg.text = out ? String(out) : 'Finished with no output';
  await save();
  renderChat();
  return true;
}

/* ---------------- rendering ---------------- */

let showAll = {};        // keyId -> bool, for the tile cap
let renderQueued = false;

function scheduleRender(fn) {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; try { fn(); } catch (e) { console.error(e); } });
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) { n.textContent = text; n.dir = 'auto'; }
  return n;
}

function renderKeys() {
  const list = $('#keyList');
  list.textContent = '';
  $('#keysEmpty').hidden = state.keys.length > 0;
  $('#tbSub').textContent = state.keys.length ? state.keys.length + ' ' + t('tab.keys').toLowerCase() : '';

  state.keys.forEach(k => {
    const h = hueOf(k.name + k.provider);
    const models = (state.models[k.id] && state.models[k.id].list) || [];
    const status = k.status === 'live' ? models.length + ' ' + t('keys.status.live')
      : k.status === 'loading' ? t('keys.status.loading')
      : k.status === 'error' ? t('keys.status.error') : t('keys.status.none');

    const card = el('div', 'keycard');
    const dot = el('div', 'kc-dot', initials(k.name));
    dot.style.background = 'linear-gradient(135deg,hsl(' + h + ' 78% 63%),hsl(' + ((h + 38) % 360) + ' 72% 47%))';
    const body = el('div', 'kc-body');
    body.appendChild(el('div', 'kc-name', k.name));
    body.appendChild(el('div', 'kc-meta', status + ' \u00b7 ' + shortLabel(k)));
    const edit = el('button', 'kc-act');
    edit.setAttribute('aria-label', t('keys.edit'));
    edit.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z"/></svg>';
    const del = el('button', 'kc-act');
    del.setAttribute('aria-label', t('keys.delete'));
    del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>';
    card.append(dot, body, edit, del);
    card.addEventListener('click', ev => {
      if (ev.target.closest('button') === edit) { openWizard(k.id); return; }
      if (ev.target.closest('button') === del) { deleteKey(k.id); return; }
      setTab('models');
    });
    list.appendChild(card);
  });
}

function modelTile(keyId, m, keyName) {
  const tile = el('div', 'tile');
  tile.setAttribute('role', 'button');
  tile.setAttribute('tabindex', '0');
  const icon = el('span', 'tile-icon');
  icon.innerHTML = iconSVG(m.id, m.name);
  tile.appendChild(icon);
  tile.appendChild(el('span', 'tile-name', m.name));
  const tags = el('span', 'tile-tags');
  tags.appendChild(el('span', 'tag ' + safeKind(m.kind), safeKind(m.kind)));
  if (keyName && filterKind === 'all' && !$('#modelSearch').value.trim()) tags.appendChild(el('span', 'tag', keyName));
  tile.appendChild(tags);

  const star = el('button', 'tile-star');
  star.setAttribute('aria-pressed', isFav(keyId, m.id) ? 'true' : 'false');
  star.setAttribute('aria-label', t('models.fav'));
  star.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 4l2.5 5.2 5.7.8-4.1 4 1 5.7L12 17l-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/></svg>';
  star.addEventListener('click', ev => { ev.stopPropagation(); toggleFav(keyId, m.id); });
  tile.appendChild(star);

  const open = () => startChat(keyId, m);
  tile.addEventListener('click', ev => { if (ev.target.closest('.tile-star')) return; open(); });
  tile.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } });
  return tile;
}

function recentModels() {
  const seen = new Set();
  const out = [];
  sortedConvs().forEach(c => {
    const ref = modelRef(c.keyId, c.modelId);
    if (seen.has(ref)) return;
    if (isFav(c.keyId, c.modelId)) return;
    const key = keyById(c.keyId);
    const entry = key && state.models[c.keyId];
    const found = entry && entry.list.find(m => m.id === c.modelId);
    if (!key || !found) return;
    seen.add(ref);
    out.push({ keyId: c.keyId, model: found, keyName: key.name });
  });
  return out.slice(0, RECENT_COUNT);
}

function favModels() {
  const out = [];
  state.favs.forEach(ref => {
    const at = ref.indexOf('::');
    if (at < 0) return;
    const keyId = ref.slice(0, at), modelId = ref.slice(at + 2);
    const key = keyById(keyId);
    const entry = state.models[keyId];
    const found = entry && entry.list.find(m => m.id === modelId);
    if (!key || !found) return;
    out.push({ keyId, model: found, keyName: key.name });
  });
  return out;
}

function modelMatches(m, q, kind) {
  if (kind !== 'all' && safeKind(m.kind) !== kind) return false;
  if (!q) return true;
  return m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q);
}

function renderModels() {
  const wrap = $('#modelGroups');
  const q = ($('#modelSearch').value || '').trim().toLowerCase();
  const frag = document.createDocumentFragment();
  let total = 0;
  let loading = state.keys.some(k => k.status === 'loading');

  const oldBar = $('#modelsLoadBar');
  if (oldBar) oldBar.remove();
  if (loading) {
    const bar = el('div', 'loadbar');
    bar.id = 'modelsLoadBar';
    bar.appendChild(el('i'));
    wrap.parentNode.insertBefore(bar, wrap);
  }

  const grid = items => {
    const g = el('div', 'grid');
    items.forEach(it => g.appendChild(modelTile(it.keyId, it.model, it.keyName)));
    return g;
  };

  if (!q) {
    const favs = favModels().filter(it => modelMatches(it.model, q, filterKind));
    if (favs.length) {
      const sec = el('div', 'mgroup');
      sec.appendChild(el('div', 'sec-head', t('models.fav')));
      sec.appendChild(grid(favs));
      frag.appendChild(sec);
      total += favs.length;
    }
    const recents = recentModels().filter(it => modelMatches(it.model, q, filterKind));
    if (recents.length) {
      const sec = el('div', 'mgroup');
      sec.appendChild(el('div', 'sec-head', t('models.recent')));
      sec.appendChild(grid(recents));
      frag.appendChild(sec);
      total += recents.length;
    }
  }

  state.keys.forEach(k => {
    const entry = state.models[k.id] || { list: [] };
    const models = entry.list.filter(m => modelMatches(m, q, filterKind));
    if (q && !models.length) return;
    if (filterKind !== 'all' && !models.length) return;
    total += models.length;

    const group = el('div', 'mgroup');
    const head = el('div', 'mgroup-head');
    const dot = el('span', 'mgroup-dot');
    dot.style.background = 'hsl(' + hueOf(k.name + k.provider) + ' 75% 60%)';
    head.appendChild(dot);
    head.appendChild(el('span', 'mgroup-name', k.name));
    head.appendChild(el('span', 'mgroup-count', models.length ? String(models.length) : ''));
    const addBtn = el('button', 'mgroup-add', '+');
    addBtn.setAttribute('aria-label', t('models.addManual'));
    addBtn.addEventListener('click', () => addManualModel(k.id));
    head.appendChild(addBtn);
    group.appendChild(head);

    if (!models.length && k.status === 'loading') {
      const p = el('div', 'mgroup-err');
      p.innerHTML = '<span class="spin"></span> ' + esc(t('models.loading'));
      group.appendChild(p);
      frag.appendChild(group);
      return;
    }
    if (!models.length && k.status === 'error') {
      const errBox = el('div', 'mgroup-err');
      errBox.appendChild(el('div', null, k.error || t('models.noModels')));
      if (k.hint === 'relay') {
        const b = el('button', 'hint-btn', t('models.useRelay'));
        b.style.marginTop = '8px';
        b.addEventListener('click', openRelaySheet);
        errBox.appendChild(b);
      }
      group.appendChild(errBox);
    }

    if (models.length) {
      const cap = showAll[k.id] ? models.length : Math.min(models.length, TILES_PER_GROUP);
      const g = el('div', 'grid');
      for (let i = 0; i < cap; i++) g.appendChild(modelTile(k.id, models[i], null));
      if (models.length > cap) {
        const more = el('button', 'tile tile-add');
        more.appendChild(el('span', 'tile-name', 'Show ' + (models.length - cap) + ' more'));
        more.addEventListener('click', () => { showAll[k.id] = true; renderModels(); });
        g.appendChild(more);
      }
      if (!q && filterKind === 'all') {
        const add = el('button', 'tile tile-add');
        add.innerHTML = '<span class="tile-icon tile-icon-add"><svg viewBox="0 0 44 44"><path d="M22 14v16M14 22h16"/></svg></span>';
        add.appendChild(el('span', 'tile-name', t('models.addManual')));
        const tg = el('span', 'tile-tags');
        tg.appendChild(el('span', 'tag', 'fallback'));
        add.appendChild(tg);
        add.addEventListener('click', () => addManualModel(k.id));
        g.appendChild(add);
      }
      group.appendChild(g);
    }
    frag.appendChild(group);
  });

  wrap.textContent = '';
  wrap.appendChild(frag);

  const nothing = total === 0;
  $('#modelsEmpty').hidden = !nothing;
  const title = $('#modelsEmptyTitle');
  const text = $('#modelsEmptyText');
  const btn = $('#modelsEmptyBtn');
  if (nothing) {
    if (q) {
      title.textContent = t('models.empty.search');
      text.textContent = '';
      btn.hidden = true;
    } else if (!state.keys.length) {
      title.textContent = t('models.empty.title');
      text.textContent = t('models.empty.text');
      btn.hidden = false;
      btn.textContent = t('models.addFirst');
      btn.onclick = () => openWizard(null);
    } else if (filterKind !== 'all') {
      title.textContent = t('models.empty.search');
      text.textContent = '';
      btn.hidden = true;
    } else {
      title.textContent = t('models.empty.title');
      text.textContent = t('models.loading');
      btn.hidden = true;
    }
  }
}

function chatRow(conv) {
  const row = el('div', 'chat-row');
  if (state.active && state.active.convId === conv.id) row.classList.add('current');
  const icon = el('div', 'cr-icon');
  icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"/></svg>';
  const body = el('div', 'cr-body');
  body.appendChild(el('div', 'cr-title', convTitle(conv)));
  const when = new Date(conv.ts || conv.created || Date.now());
  const meta = (conv.modelName || '') + ' \u00b7 ' +
    when.toLocaleTimeString(lang === 'ar' ? 'ar-MA' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  body.appendChild(el('div', 'cr-meta', meta));
  const ren = el('button', 'cr-act');
  ren.setAttribute('aria-label', t('chats.rename'));
  ren.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z"/></svg>';
  ren.addEventListener('click', ev => { ev.stopPropagation(); renameConv(conv.id); });
  row.append(icon, body, ren);
  row.addEventListener('click', () => openConv(conv.id));
  return row;
}

function dayBucket(ts) {
  const d = new Date(ts || 0);
  const now = new Date();
  const startOf = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return 'earlier';
}

function renderChats() {
  const list = $('#chatList');
  const q = ($('#chatSearch').value || '').trim().toLowerCase();
  const all = sortedConvs();
  const shown = all.filter(c => {
    if (!q) return true;
    return convTitle(c).toLowerCase().includes(q) || String(c.modelName || '').toLowerCase().includes(q);
  });
  list.textContent = '';
  const frag = document.createDocumentFragment();
  const groups = { today: [], yesterday: [], earlier: [] };
  shown.forEach(c => groups[dayBucket(c.ts || c.created)].push(c));
  ['today', 'yesterday', 'earlier'].forEach(b => {
    if (!groups[b].length) return;
    const sec = el('div', 'mgroup');
    sec.appendChild(el('div', 'sec-head', t('chats.' + b)));
    groups[b].forEach(c => sec.appendChild(chatRow(c)));
    frag.appendChild(sec);
  });
  list.appendChild(frag);
  $('#chatsEmpty').hidden = shown.length > 0;
  const empty = $('#chatsEmpty');
  if (!shown.length) {
    const title = empty.querySelector('.empty-title');
    const text = empty.querySelector('.empty-text');
    if (q) { title.textContent = t('chats.none'); text.textContent = ''; }
    else { title.textContent = t('chats.empty.title'); text.textContent = t('chats.empty.text'); }
  }
}

function safeAttSrc(a) {
  const u = String(a.dataUrl || '');
  if (a.kind === 'image' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(u)) return u;
  if (a.kind === 'audio' && /^(data:audio\/[a-z0-9.+-]+;base64,|blob:)/.test(u)) return u;
  return '';
}

function bubble(m, convId) {
  const cls = m.role === 'user' ? 'msg user' : m.error ? 'msg err' : 'msg bot';
  const node = el('div', cls);
  node.dataset.mid = m.id || '';

  if (m.error) {
    node.appendChild(el('strong', null, t('chat.failedTitle')));
    node.appendChild(el('div', null, m.text || ''));
  } else {
    node.appendChild(el('div', 'msg-text', m.text || ''));
  }
  (m.atts || []).forEach(a => {
    const wrap = el('span', 'att');
    if (a.kind === 'image') {
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.decoding = 'async';
      const src = safeAttSrc(a);
      if (src) img.src = src;
      img.alt = a.name || 'image';
      wrap.appendChild(img);
    } else if (a.kind === 'audio') {
      const au = document.createElement('audio');
      au.controls = true;
      au.preload = 'none';
      const src = safeAttSrc(a);
      if (src) au.src = src;
      wrap.appendChild(au);
    } else if (a.kind === 'text') {
      wrap.appendChild(el('span', 'fileline', (a.name || 'file') + ' \u00b7 ' + (a.text ? a.text.length : 0) + ' chars'));
    }
    if (wrap.childNodes.length) node.appendChild(wrap);
  });

  if (m.hint === 'relay') {
    const box = el('div', 'hintbox');
    box.appendChild(el('div', 'hint-text', t('chat.relayHint')));
    const b = el('button', 'hint-btn', t('chat.relayBtn'));
    b.addEventListener('click', openRelaySheet);
    box.appendChild(b);
    node.appendChild(box);
  }
  if (m.chip) {
    const chipCls = m.chip === 'offline' ? 'offline' : m.chip === 'failed' ? 'failed' : m.chip === 'stopped' ? 'stopped' : 'sending';
    const chip = el('span', 'msg-chip ' + chipCls, t('chat.chip.' + m.chip));
    node.appendChild(chip);
  }
  if (m.status) node.appendChild(el('div', 'msg-status', m.status));
  if (m.streaming) node.classList.add('caret');
  if (m.retryable && convId) {
    const btn = el('button', 'retry');
    btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4"/></svg>';
    btn.appendChild(el('span', null, t('chat.retry')));
    btn.addEventListener('click', ev => { ev.stopPropagation(); retryReply(convId, m.id); });
    node.appendChild(btn);
  }

  if (m.role === 'assistant' && !m.streaming && m.text) {
    node.addEventListener('click', ev => {
      if (ev.target.closest('a') || ev.target.closest('button')) return;
      if (window.getSelection && String(window.getSelection()).length) return;
      navigator.clipboard.writeText(m.text).then(() => toast(t('common.copied')), () => toast(t('common.copyFail')));
    });
  }
  return node;
}

function renderChatTop() {
  const conv = currentConv();
  if (conv) {
    $('#tbTitle').textContent = convTitle(conv);
    const k = keyById(conv.keyId);
    $('#tbSub').textContent = conv.modelName + (k ? ' \u00b7 ' + k.name : '');
  } else {
    $('#tbTitle').textContent = t('tab.chat');
    $('#tbSub').textContent = '';
  }
}

function renderChat() {
  const box = $('#messages');
  const conv = currentConv();
  const atBottom = isAtBottom();
  box.textContent = '';
  $('#chatEmpty').hidden = !!(conv && conv.messages.length);

  if (state.tab === 'chat') renderChatTop();
  const emptyBtn = $('#chatEmptyBtn');
  const title = $('#chatEmptyTitle');
  const text = $('#chatEmptyText');
  const input = $('#input');

  if (!conv) {
    if (!state.keys.length) {
      title.textContent = t('chat.empty.addKey');
      text.textContent = t('chat.empty.addKeyText');
      emptyBtn.textContent = t('chat.empty.addKey');
      emptyBtn.onclick = () => openWizard(null);
    } else {
      title.textContent = t('chat.empty.pick');
      text.textContent = t('chat.empty.pickText');
      emptyBtn.textContent = t('chat.empty.pick');
      emptyBtn.onclick = () => setTab('models');
    }
    emptyBtn.hidden = false;
    input.placeholder = t('chat.ph');
    return;
  }
  emptyBtn.hidden = true;
  const isMedia = conv.kind === 'video' || conv.kind === 'image';
  title.textContent = isMedia ? t('chat.empty.media') : t('chat.empty.say');
  text.textContent = isMedia ? t('chat.empty.mediaText') : t('chat.empty.sayText');
  input.placeholder = isMedia ? t('chat.ph.' + conv.kind) : t('chat.ph');

  const frag = document.createDocumentFragment();
  conv.messages.forEach(m => frag.appendChild(bubble(m, conv.id)));
  box.appendChild(frag);
  if (atBottom) scrollChat();
}

function updateBubble(m) {
  const conv = currentConv();
  const old = document.querySelector('.msg[data-mid="' + m.id + '"]');
  if (!old) { renderChat(); return; }
  const atBottom = isAtBottom();
  const fresh = bubble(m, conv ? conv.id : null);
  old.replaceWith(fresh);
  if (atBottom) scrollChat();
}

function isAtBottom() {
  const sc = $('#chatScroll');
  return sc.scrollHeight - sc.scrollTop - sc.clientHeight < 90;
}

function scrollChat() {
  const sc = $('#chatScroll');
  requestAnimationFrame(() => { sc.scrollTop = sc.scrollHeight; });
}

/* ---------------- navigation ---------------- */

const TABS = ['keys', 'models', 'chats', 'chat'];

function setTab(tab) {
  state.tab = tab;
  TABS.forEach(x => { $('#screen-' + x).hidden = x !== tab; });
  $$('.tab').forEach(b => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  const conv = currentConv();
  $('#backBtn').hidden = tab !== 'chat' || !conv;
  $('#refreshBtn').hidden = tab !== 'models';
  $('#chatNewBtn').hidden = tab !== 'chat' || !conv;
  if (tab === 'keys') { $('#tbTitle').textContent = 'API'; $('#tbSub').textContent = state.keys.length ? state.keys.length + ' ' + t('tab.keys').toLowerCase() : ''; }
  if (tab === 'models') { $('#tbTitle').textContent = t('tab.models'); $('#tbSub').textContent = ''; renderModels(); }
  if (tab === 'chats') { $('#tbTitle').textContent = t('tab.chats'); $('#tbSub').textContent = ''; renderChats(); }
  if (tab === 'chat') { renderChat(); renderChatTop(); }
  window.scrollTo(0, 0);
  save();
}

/* ---------------- guided key setup ---------------- */

let wiz = { editId: null, step: 'A', provider: 'openai', base: '', relayOn: false, relay: '', name: '', key: '', result: null, savedKeyId: null };

function wizOrder() { return ['A', 'B', 'C', 'D']; }

function stepLabel() {
  const order = wizOrder();
  const at = order.indexOf(wiz.step);
  if (at < 0) return '';
  return t('wiz.step') + ' ' + (at + 1) + '/' + order.length;
}

function openWizard(keyId) {
  const k = keyId ? keyById(keyId) : null;
  wiz = {
    editId: keyId || null,
    step: 'A',
    provider: k ? k.provider : 'openai',
    base: k ? k.base : PROVIDERS[k ? k.provider : 'openai'].base,
    relayOn: !!state.relay,
    relay: state.relay || '',
    name: k ? k.name : '',
    key: k ? k.key : '',
    result: null,
    savedKeyId: null
  };
  $('#wiz').hidden = false;
  document.body.style.overflow = 'hidden';
  renderWizard();
}

function closeWizard() {
  $('#wiz').hidden = true;
  document.body.style.overflow = '';
  wiz.result = null;
  renderKeys();
  renderModels();
}

function renderProvGrid() {
  const grid = $('#provGrid');
  grid.textContent = '';
  Object.keys(PROVIDERS).forEach(id => {
    const p = PROVIDERS[id];
    const b = el('button', 'prov');
    b.setAttribute('aria-pressed', wiz.provider === id ? 'true' : 'false');
    b.appendChild(el('span', 'prov-name', p.short || p.label));
    b.appendChild(el('span', 'prov-host', p.base ? originOf(p.base).replace(/^https?:\/\//, '') : t('wiz.key.namePh')));
    b.addEventListener('click', () => {
      wiz.provider = id;
      wiz.base = p.base || '';
      renderProvGrid();
      updateDest();
    });
    grid.appendChild(b);
  });
}

function updateDest() {
  const box = $('#destBox');
  box.textContent = '';
  let info;
  try { info = validateBase(wiz.base || (PROVIDERS[wiz.provider] && PROVIDERS[wiz.provider].base), wiz.provider); }
  catch (e) {
    box.className = 'dest bad';
    box.textContent = e.message;
    return;
  }
  box.className = 'dest' + (info.warnings.length ? ' warn' : '');
  box.appendChild(el('div', 'dest-label', t('wiz.review.where')));
  const line = el('div', 'dest-host');
  const strong = el('strong', null, info.host);
  strong.dir = 'ltr';
  line.appendChild(strong);
  box.appendChild(line);
  if (wiz.relayOn) {
    let relayHost = wiz.relay;
    try { relayHost = validateRelay(wiz.relay).host; } catch (e) {}
    box.appendChild(el('div', 'dest-warn', t('wiz.review.relayOn') + (relayHost && relayHost !== wiz.relay ? ' (' + relayHost + ')' : '') + '. ' + t('wiz.relay.note')));
  }
  info.warnings.forEach(w => box.appendChild(el('div', 'dest-warn', w)));
}

function syncRelayToggle() {
  const sw = $('#relayToggle');
  sw.setAttribute('aria-checked', wiz.relayOn ? 'true' : 'false');
  $('#relayBlock').hidden = !wiz.relayOn;
}

function renderWizard() {
  ['A', 'B', 'C', 'D', 'E'].forEach(s => { $('#wiz' + s).hidden = s !== wiz.step; });
  $('#wizTitle').textContent = wiz.editId ? t('wiz.edit.title') : t('wiz.add.title');
  $('#wizStep').textContent = stepLabel();
  $('#wizBack').hidden = wiz.step === 'A' || wiz.step === 'E';
  $('#wizFoot').hidden = wiz.step === 'E';
  $('#wizNext').textContent = wiz.step === 'D' ? t('wiz.review.save') : t('common.next');

  if (wiz.step === 'A') renderProvGrid();

  if (wiz.step === 'B') {
    $('#fBase').value = wiz.base;
    const pv = PROVIDERS[wiz.provider];
    $('#providerHint').textContent = pv ? (lang === 'ar' && pv.hintAr ? pv.hintAr : pv.hint) : '';
    $('#fRelay').value = wiz.relay;
    syncRelayToggle();
    updateDest();
  }

  if (wiz.step === 'C') {
    $('#fName').value = wiz.name;
    $('#fKey').value = wiz.key;
    $('#fKey').type = 'password';
    $('#revealBtn').textContent = t('common.show');
    let host = '';
    try { host = validateBase(wiz.base, wiz.provider).host; } catch (e) {}
    $('#keyNote').textContent = t('wiz.key.note') + (host ? ' (' + host + ')' : '');
  }

  if (wiz.step === 'D') renderReview();
  if (wiz.step === 'E') renderResult();
}

function renderReview() {
  const box = $('#reviewBox');
  box.textContent = '';
  let info = null;
  try { info = validateBase(wiz.base, wiz.provider); } catch (e) {}
  const rows = [
    [t('wiz.review.name'), wiz.name || '\u2014', false],
    [t('wiz.review.provider'), (PROVIDERS[wiz.provider] && PROVIDERS[wiz.provider].label) || wiz.provider, false],
    [t('wiz.review.where'), info ? info.host : (wiz.base || '\u2014'), true],
    [t('wiz.review.relay'), wiz.relayOn ? (t('wiz.review.relayOn') + ' (' + (wiz.relay || '') + ')') : t('wiz.review.relayOff'), true]
  ];
  rows.forEach(r => {
    const row = el('div', 'rev-row');
    row.appendChild(el('div', 'rev-k', r[0]));
    row.appendChild(el('div', 'rev-v' + (r[2] ? ' mono' : ''), r[1]));
    box.appendChild(row);
  });
  if (info) info.warnings.forEach(w => box.appendChild(el('div', 'rev-warn', w)));
  if (wiz.relayOn) box.appendChild(el('div', 'rev-warn', t('wiz.relay.note')));
}

function diagnose(r) {
  if (r.status === 401 || r.status === 403) return { key: 'wiz.err.key', fix: 'key' };
  if (r.corsHint) return { key: 'wiz.err.relay', fix: 'relay' };
  const m = String(r.message || '').toLowerCase();
  if (/401|403|unauthor|invalid.*(key|token)|api[ _-]?key|forbidden|authenticat/.test(m)) return { key: 'wiz.err.key', fix: 'key' };
  if (r.network || /could not reach|timed out|network|fetch/.test(m)) return { key: 'wiz.err.net', fix: 'relay' };
  if (/400|404|address|not a full|https|url/.test(m)) return { key: 'wiz.err.address', fix: 'address' };
  return { key: 'wiz.err.other', fix: null };
}

function renderResult() {
  const box = $('#resultBox');
  box.textContent = '';
  const r = wiz.result;

  if (!r) {
    const icon = el('div', 'result-icon load');
    icon.innerHTML = '<span class="spin"></span>';
    box.appendChild(icon);
    box.appendChild(el('h2', null, t('wiz.connecting')));
    box.appendChild(el('p', null, (wiz.base ? originOf(wiz.base).replace(/^https?:\/\//, '') : '')));
    return;
  }

  if (r.ok) {
    const icon = el('div', 'result-icon ok');
    icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>';
    box.appendChild(icon);
    box.appendChild(el('h2', null, r.count === 1 ? t('wiz.connectedOne') : r.count === 0 ? t('wiz.connectedNone') : tf('wiz.connected', r.count)));
    box.appendChild(el('p', null, wiz.name || ''));
    const actions = el('div', 'result-actions');
    const go = el('button', 'btn primary', t('wiz.seeModels'));
    go.addEventListener('click', () => { closeWizard(); setTab('models'); });
    const done = el('button', 'btn ghost', t('common.close'));
    done.style.flex = '1';
    done.addEventListener('click', closeWizard);
    actions.append(go, done);
    box.appendChild(actions);
    return;
  }

  const d = diagnose(r);
  const icon = el('div', 'result-icon bad');
  icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 8v6M12 17.5v.5"/><circle cx="12" cy="12" r="9"/></svg>';
  box.appendChild(icon);
  box.appendChild(el('h2', null, t('keys.status.error')));
  box.appendChild(el('p', null, t(d.key)));
  const err = el('div', 'err-text', r.message || '');
  box.appendChild(err);

  const actions = el('div', 'result-actions');
  const again = el('button', 'btn primary', t('wiz.retry'));
  again.addEventListener('click', () => connectKey());
  actions.appendChild(again);
  if (d.fix === 'relay') {
    const fix = el('button', 'btn ghost', t('wiz.fixRelay'));
    fix.style.flex = '1';
    fix.addEventListener('click', () => { wiz.relayOn = true; wiz.step = 'B'; renderWizard(); });
    actions.appendChild(fix);
  } else if (d.fix === 'key') {
    const fix = el('button', 'btn ghost', t('wiz.fixKey'));
    fix.style.flex = '1';
    fix.addEventListener('click', () => { wiz.step = 'C'; renderWizard(); });
    actions.appendChild(fix);
  } else if (d.fix === 'address') {
    const fix = el('button', 'btn ghost', t('wiz.fixAddress'));
    fix.style.flex = '1';
    fix.addEventListener('click', () => { wiz.step = 'B'; renderWizard(); });
    actions.appendChild(fix);
  }
  const close = el('button', 'btn ghost', t('common.close'));
  close.style.flex = '1';
  close.addEventListener('click', closeWizard);
  actions.appendChild(close);
  box.appendChild(actions);
}

function wizStepNext() {
  if (wiz.step === 'A') {
    wiz.step = 'B';
    renderWizard();
    setTimeout(() => { const f = $('#fBase'); if (f) f.focus(); }, 60);
    return;
  }
  if (wiz.step === 'B') {
    try { validateBase(wiz.base, wiz.provider); } catch (e) { toast(e.message, 5000); return; }
    if (wiz.relayOn) {
      try { validateRelay(wiz.relay); } catch (e) { toast(e.message, 5000); return; }
    }
    wiz.step = 'C';
    renderWizard();
    setTimeout(() => { const f = wiz.name ? $('#fKey') : $('#fName'); if (f) f.focus(); }, 60);
    return;
  }
  if (wiz.step === 'C') {
    if (!wiz.name.trim()) { toast(t('wiz.nameRequired')); return; }
    if (!wiz.key.trim()) { toast(t('wiz.keyRequired')); return; }
    wiz.step = 'D';
    renderWizard();
    return;
  }
  if (wiz.step === 'D') { connectKey(); }
}

function wizStepBack() {
  const order = wizOrder();
  const at = order.indexOf(wiz.step);
  if (at <= 0) return;
  wiz.step = order[at - 1];
  renderWizard();
}

async function connectKey() {
  let info;
  try { info = validateBase(wiz.base, wiz.provider); } catch (e) { toast(e.message, 5000); wiz.step = 'B'; renderWizard(); return; }
  if (wiz.relayOn) {
    try { state.relay = validateRelay(wiz.relay).url; } catch (e) { toast(e.message, 5000); wiz.step = 'B'; renderWizard(); return; }
  }

  let k;
  if (wiz.editId) {
    k = keyById(wiz.editId);
    if (!k) { closeWizard(); return; }
    const originChanged = originOf(k.base) !== info.origin;
    Object.assign(k, { name: wiz.name.trim(), provider: wiz.provider, base: info.url, key: wiz.key.trim(), status: '' });
    if (originChanged) toast(t('chat.originChanged'), 4600);
  } else {
    k = { id: uid(), name: wiz.name.trim(), provider: wiz.provider, base: info.url, key: wiz.key.trim(), ts: Date.now(), status: '' };
    state.keys.push(k);
  }
  wiz.savedKeyId = k.id;
  await saveNow();
  renderKeys();
  wiz.step = 'E';
  wiz.result = null;
  renderWizard();
  const res = await loadModels(k, true);
  wiz.result = res;
  if ($('#wiz').hidden) return;
  renderWizard();
}

/* ---------------- relay sheet ---------------- */

function openRelaySheet() {
  $('#fRelay2').value = state.relay || '';
  updateRelayDest();
  $('#relayBackdrop').hidden = false;
  $('#relaySheet').hidden = false;
  setTimeout(() => $('#fRelay2').focus(), 60);
}

function closeRelaySheet() {
  $('#relayBackdrop').hidden = true;
  $('#relaySheet').hidden = true;
}

function updateRelayDest() {
  const box = $('#relayDest');
  box.textContent = '';
  const raw = $('#fRelay2').value.trim();
  if (!raw) { box.className = 'dest'; return; }
  try {
    const r = validateRelay(raw);
    box.className = 'dest';
    box.appendChild(el('div', 'dest-label', t('wiz.relay.label')));
    const line = el('div', 'dest-host');
    const strong = el('strong', null, r.host);
    strong.dir = 'ltr';
    line.appendChild(strong);
    box.appendChild(line);
    box.appendChild(el('div', 'dest-warn', t('wiz.relay.note')));
  } catch (e) {
    box.className = 'dest bad';
    box.textContent = e.message;
  }
}

async function saveRelay(off) {
  if (off) {
    state.relay = '';
    await saveNow();
    closeRelaySheet();
    renderKeys();
    renderHeroText();
    toast(t('relay.offMsg'));
    return;
  }
  const raw = $('#fRelay2').value.trim();
  if (!raw) { toast(t('relay.paste')); return; }
  let r;
  try { r = validateRelay(raw); } catch (e) { toast(e.message, 5000); return; }
  state.relay = r.url;
  await saveNow();
  closeRelaySheet();
  renderKeys();
  renderHeroText();
  toast(t('relay.on') + r.host);
}

/* ---------------- keys: delete, manual model ---------------- */

async function deleteKey(id) {
  const k = keyById(id);
  if (!k) return;
  if (!confirm(t('keys.deleteAsk'))) return;
  state.keys = state.keys.filter(x => x.id !== id);
  delete state.models[id];
  Object.keys(state.chats).forEach(cid => { if (state.chats[cid].keyId === id) delete state.chats[cid]; });
  if (state.active && !state.chats[state.active.convId]) state.active = null;
  if (state.mediaJob && state.mediaJob.keyId === id) state.mediaJob = null;
  state.favs = state.favs.filter(ref => ref.indexOf(id + '::') !== 0);
  await saveNow();
  renderKeys();
  renderModels();
  renderChats();
  renderChat();
  toast(t('keys.deleted'));
}

function addManualModel(keyId) {
  const id = prompt(t('models.manualPrompt'));
  if (!id || !id.trim()) return;
  let name = id.trim(), kind = '';
  const m = name.match(/^(.*):(chat|image|video|audio)$/i);
  if (m) { name = m[1]; kind = m[2].toLowerCase(); }
  if (name.length > 200) { toast(t('models.manualLong')); return; }
  const entry = state.models[keyId] || (state.models[keyId] = { ts: Date.now(), list: [] });
  if (entry.list.some(x => x.id === name)) { toast(t('models.manualExists')); return; }
  entry.list.push({ id: name, name, kind: safeKind(kind || guessKind(name)) });
  const k = keyById(keyId);
  if (k) { k.status = 'live'; k.count = entry.list.length; }
  save();
  renderKeys();
  renderModels();
}

/* ---------------- conversations: open, new, rename ---------------- */

function newConv(keyId, model) {
  const key = keyById(keyId);
  if (!key) return null;
  const conv = {
    id: uid(), keyId, modelId: model.id, modelName: model.name, kind: safeKind(model.kind),
    origin: originOf(key.base), provider: key.provider, title: '', messages: [], draft: '',
    created: Date.now(), ts: Date.now()
  };
  state.chats[conv.id] = conv;
  return conv;
}

function startChat(keyId, model) {
  const key = keyById(keyId);
  if (!key) return;
  const reuse = sortedConvs().find(c => c.keyId === keyId && c.modelId === model.id && !c.messages.length);
  const conv = reuse || newConv(keyId, model);
  if (conv) openConv(conv.id);
}

function openConv(id) {
  const conv = convById(id);
  if (!conv) return;
  state.active = { convId: id };
  save();
  setTab('chat');
  const input = $('#input');
  input.value = conv.draft || '';
  autoGrow(input);
  pendingAtts = [];
  renderAttachStrip();
  renderChat();
  renderChatTop();
  $('#backBtn').hidden = false;
  $('#chatNewBtn').hidden = false;
}

function newChatFromCurrent() {
  const conv = currentConv();
  if (!conv) { setTab('models'); return; }
  startChat(conv.keyId, { id: conv.modelId, name: conv.modelName, kind: conv.kind });
}

function renameConv(id) {
  const conv = convById(id);
  if (!conv) return;
  const next = prompt(t('chats.renamePrompt'), convTitle(conv));
  if (next == null) return;
  conv.title = clipTitle(next) || '';
  save();
  renderChats();
  renderChatTop();
  if (next.trim()) toast(t('chats.renamed'));
}

/* ---------------- send ---------------- */

function implFor(key, conv) {
  const kind = conv.kind || 'chat';
  if ((kind === 'video' || kind === 'image') && ['wavespeed', 'runware', 'gemini', 'byteplus'].includes(key.provider)) return chatTask;
  return PROVIDERS[key.provider].chat;
}

async function send() {
  const conv = currentConv();
  if (!conv) { toast(t('chat.pickModel')); return; }
  if (controller) return;
  const input = $('#input');
  const text = input.value.trim();
  if (!text && !pendingAtts.length) return;

  const key = keyById(conv.keyId);
  if (!key) { toast(t('chat.keyGone')); return; }
  if (originOf(key.base) !== conv.origin) { toast(t('chat.originChanged'), 6000); return; }

  const userMsg = { id: uid(), role: 'user', text, atts: pendingAtts.slice(), ts: Date.now() };
  conv.messages.push(userMsg);
  const history = conv.messages.map(m => ({ role: m.role, text: m.text, atts: m.atts }));
  const reply = { id: uid(), role: 'assistant', text: '', status: '', ts: Date.now(), streaming: true, chip: 'sending' };
  conv.messages.push(reply);
  pendingAtts = [];
  conv.draft = '';
  conv.ts = Date.now();
  input.value = '';
  autoGrow(input);
  renderAttachStrip();
  renderChat();
  await save();

  if (navigator.onLine === false) {
    reply.streaming = false;
    reply.chip = 'offline';
    reply.error = true;
    reply.retryable = true;
    reply.text = t('chat.offlineNow');
    conv.draft = text;
    input.value = text;
    autoGrow(input);
    await saveNow();
    renderChat();
    return;
  }

  controller = new AbortController();
  const signal = controller.signal;
  $('#sendBtn').hidden = true;
  $('#stopBtn').hidden = false;

  let firstByte = false;
  let dirty = false;
  const flush = () => {
    if (!dirty) return;
    dirty = false;
    updateBubble(reply);
  };
  const persistTimer = setInterval(() => { if (dirty) { dirty = false; save(); updateBubble(reply); } }, 700);

  const onDelta = d => {
    if (!firstByte) { firstByte = true; reply.status = ''; reply.chip = null; }
    reply.text += d;
    dirty = true;
    const node = document.querySelector('.msg[data-mid="' + reply.id + '"]');
    if (node) {
      const tEl = node.querySelector('.msg-text');
      if (tEl) tEl.textContent = reply.text; else updateBubble(reply);
      if (isAtBottom()) scrollChat();
    } else updateBubble(reply);
  };
  const onStatus = s => { reply.status = s; updateBubble(reply); };

  try {
    const impl = implFor(key, conv);
    await impl(key, conv.modelId, history, onDelta, signal, onStatus, conv.kind);
    reply.streaming = false;
    reply.status = '';
    reply.chip = null;
    if (!reply.text) {
      reply.error = true;
      reply.retryable = true;
      reply.chip = 'failed';
      reply.text = t('chat.noText');
    }
  } catch (e) {
    reply.streaming = false;
    reply.status = '';
    if (e.name === 'AbortError') {
      reply.chip = 'stopped';
      if (!reply.text) reply.text = t('chat.stopped');
    } else {
      const offline = !!(e.network || e.name === 'TypeError' || navigator.onLine === false);
      reply.error = true;
      reply.chip = offline ? 'offline' : 'failed';
      reply.retryable = true;
      reply.text = (e.message || String(e)) + '\n\n' + t('chat.nothingResent');
      if (e.corsHint) reply.hint = 'relay';
      if (!firstByte) {
        conv.draft = text;
        input.value = text;
        autoGrow(input);
      }
    }
  }
  clearInterval(persistTimer);
  flush();
  controller = null;
  $('#sendBtn').hidden = false;
  $('#stopBtn').hidden = true;
  conv.ts = Date.now();
  await saveNow();
  renderChat();
  renderChats();
}

function stop() { if (controller) controller.abort(); }

async function retryReply(convId, replyId) {
  const conv = state.chats[convId];
  if (!conv || controller) return;
  const idx = conv.messages.findIndex(m => m.id === replyId);
  if (idx < 1) return;
  const userMsg = conv.messages[idx - 1];
  if (!userMsg || userMsg.role !== 'user') return;
  const text = userMsg.text;
  const atts = (userMsg.atts || []).slice();
  conv.messages.splice(idx - 1, 2);
  conv.draft = text;
  pendingAtts = atts;
  renderAttachStrip();
  const input = $('#input');
  input.value = text;
  autoGrow(input);
  if (!state.active || state.active.convId !== convId) openConv(convId);
  else renderChat();
  await send();
}

/* ---------------- attachments ---------------- */

function renderAttachStrip() {
  const strip = $('#attachStrip');
  strip.textContent = '';
  strip.hidden = pendingAtts.length === 0;
  pendingAtts.forEach((a, i) => {
    const chip = el('span', 'chip');
    if (a.kind === 'image' && safeAttSrc(a)) {
      const img = document.createElement('img');
      img.src = safeAttSrc(a);
      img.alt = '';
      chip.appendChild(img);
    }
    chip.appendChild(el('span', null, a.name || a.kind));
    const x = el('button', null, '\u00d7');
    x.setAttribute('aria-label', 'Remove');
    x.addEventListener('click', () => { pendingAtts.splice(i, 1); renderAttachStrip(); });
    chip.appendChild(x);
    strip.appendChild(chip);
  });
}

function downscale(file) {
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, 900 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const dataUrl = c.toDataURL('image/jpeg', 0.72);
      resolve({ dataUrl, b64: dataUrl.split(',')[1], mime: 'image/jpeg' });
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

async function handleFile(file) {
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) { toast('That file is over 8 MB'); return; }
  if (file.type.startsWith('image/')) {
    const small = await downscale(file);
    if (!small) { toast('Could not read that image'); return; }
    pendingAtts.push({ kind: 'image', name: file.name.slice(0, 80), mime: small.mime, dataUrl: small.dataUrl, b64: small.b64 });
    renderAttachStrip();
    return;
  }
  const text = await file.text();
  pendingAtts.push({ kind: 'text', name: file.name.slice(0, 80), text: text.slice(0, 20000) });
  renderAttachStrip();
  if (text.length > 20000) toast('File trimmed to 20,000 characters');
}

async function startRec() {
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast('This browser cannot record audio'); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recChunks = [];
    const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    recorder.ondataavailable = e => { if (e.data.size) recChunks.push(e.data); };
    recorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(recChunks, { type: recorder.mimeType || 'audio/webm' });
      if (blob.size > 6 * 1024 * 1024) { toast('That recording is too large'); return; }
      const dataUrl = await blobToDataUrl(blob);
      pendingAtts.push({ kind: 'audio', name: 'voice note', mime: blob.type, dataUrl, b64: dataUrl.split(',')[1] });
      renderAttachStrip();
    };
    recorder.start();
    recStart = Date.now();
    $('#recStrip').hidden = false;
    $('#micBtn').classList.add('rec');
    recTimer = setInterval(() => {
      const s = Math.floor((Date.now() - recStart) / 1000);
      $('#recTime').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      if (s >= 60) stopRec();
    }, 500);
  } catch (e) { toast('Microphone blocked'); }
}

function stopRec() {
  if (!recorder) return;
  clearInterval(recTimer);
  $('#recStrip').hidden = true;
  $('#micBtn').classList.remove('rec');
  if (recorder.state !== 'inactive') recorder.stop();
  recorder = null;
}

function cancelRec() {
  if (!recorder) return;
  clearInterval(recTimer);
  recorder.onstop = null;
  if (recorder.state !== 'inactive') recorder.stop();
  if (recorder.stream) recorder.stream.getTracks().forEach(t => t.stop());
  recorder = null;
  $('#recStrip').hidden = true;
  $('#micBtn').classList.remove('rec');
}

function blobToDataUrl(blob) {
  return new Promise(res => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.readAsDataURL(blob);
  });
}

function autoGrow(elm) {
  elm.style.height = 'auto';
  elm.style.height = Math.min(elm.scrollHeight, 132) + 'px';
}

/* ---------------- lock ---------------- */

function renderHeroText() {
  const node = $('#heroText');
  if (!node) return;
  let text = t('keys.hero.text');
  if (state.relay) {
    let host = state.relay;
    try { host = validateRelay(state.relay).host; } catch (e) {}
    text += ' ' + t('wiz.review.relayOn') + ' (' + host + '). ' + t('wiz.relay.note');
  }
  node.textContent = text;
}

function updateMatch() {
  const m = $('#lockMatch');
  if (lockMode !== 'create') { m.hidden = true; return; }
  const p = $('#lockPass').value;
  const c = $('#lockConfirm').value;
  m.hidden = false;
  if (p.length < 8) { m.className = 'lock-match'; m.textContent = t('lock.match.short'); return; }
  if (!c) { m.className = 'lock-match'; m.textContent = ''; return; }
  if (p === c) { m.className = 'lock-match ok'; m.textContent = t('lock.match.ok'); }
  else { m.className = 'lock-match no'; m.textContent = t('lock.match.no'); }
}

function refreshLockText() {
  const mode = lockMode;
  $('#lockTitle').textContent = t(mode === 'create' ? 'lock.title.create' : mode === 'unlock' ? 'lock.title.unlock' : 'lock.title.welcome');
  $('#lockIntro').hidden = mode !== 'welcome';
  $('#lockText').textContent = t(mode === 'create' ? 'lock.text.create' : mode === 'unlock' ? 'lock.text.unlock' : 'lock.text.welcome');
  $('#lockBtn').textContent = t(mode === 'create' ? 'lock.btn.create' : mode === 'unlock' ? 'lock.btn.unlock' : 'lock.btn.continue');
  $('#lockNote').textContent = t('lock.note');
  $('#lockNote').hidden = mode === 'welcome';
  $$('#lockLang button').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === lang ? 'true' : 'false'));
  if (mode === 'create') updateMatch();
}

function showLock(mode, message) {
  lockMode = mode;
  lockMessage = message || '';
  locked = true;
  $('#lockScreen').hidden = false;
  $('#appShell').hidden = true;
  $('#wiz').hidden = true;
  document.body.style.overflow = '';
  $('#lockPass').value = '';
  $('#lockConfirm').value = '';
  $('#lockError').textContent = message || '';
  $('#lockFields').hidden = mode === 'welcome';
  $('#lockConfirm').hidden = mode !== 'create';
  refreshLockText();
  if (mode !== 'welcome') setTimeout(() => $('#lockPass').focus(), 80);
}

function hideLock() {
  locked = false;
  $('#lockScreen').hidden = true;
  $('#appShell').hidden = false;
  bumpIdle();
}

async function doLockAction() {
  if (lockMode === 'welcome') { showLock('create'); return; }
  const pass = $('#lockPass').value;
  const confirmText = $('#lockConfirm').value;
  $('#lockError').textContent = '';
  if (pass.length < 8) { $('#lockError').textContent = t('lock.err.short'); return; }
  if (lockMode === 'create') {
    if (pass !== confirmText) { $('#lockError').textContent = t('lock.err.mismatch'); return; }
    try {
      const made = await newVaultKeys(pass);
      vault = made.vault; dataKey = made.key; dataKeyRaw = made.raw; activePass = pass;
      const legacy = readLegacy();
      state = legacy || { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
      validateState(state);
      locked = false;                       // the first write must not be refused by the lock
      const wrote = await saveNow();
      let stored = null;
      try { stored = await idbGet(DB_KEY); } catch (e) {}
      if (!wrote || !stored) {
        locked = true; dataKey = null;
        try { if (dataKeyRaw) new Uint8Array(dataKeyRaw).fill(0); } catch (e) {}
        dataKeyRaw = null;
        activePass = null;
        $('#lockError').textContent = t('lock.err.storage');
        return;
      }
      if (legacy) { try { localStorage.removeItem(LS_LEGACY); } catch (e) {} }
      hideLock();
      start();
      if (legacy) toast(t('lock.legacyDone'));
    } catch (e) {
      $('#lockError').textContent = 'Could not create the store: ' + (e.message || e);
    }
    return;
  }
  try {
    const rec = await idbGet(DB_KEY);
    if (!rec) { showLock('create'); return; }
    let opened;
    try {
      opened = await decryptState(rec, pass);
    } catch (e) {
      $('#lockError').textContent = t('lock.err.wrong');
      return;
    }
    dataKey = opened.key; dataKeyRaw = opened.raw; vault = opened.vault; activePass = pass;
    try {
      state = validateState(opened.data);
    } catch (e) {
      await quarantine(rec);
      state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
      toast('The stored data could not be read. It was kept aside and the app started empty.', 6000);
    }
    hideLock();
    start();
  } catch (e) {
    $('#lockError').textContent = 'Could not open the store: ' + (e.message || e);
  }
}

function readLegacy() {
  try {
    const raw = localStorage.getItem(LS_LEGACY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || !Array.isArray(obj.keys) || !obj.keys.length) return null;
    return obj;
  } catch (e) { return null; }
}

async function quarantine(rec) {
  try { await idbSet(DB_KEY + '-quarantine-' + Date.now(), rec); } catch (e) {}
}

async function changePassphrase() {
  const next = prompt(t('lock.changeAsk'));
  if (!next) return;
  if (next.length < 8) { toast(t('lock.err.short')); return; }
  if (next !== prompt(t('lock.changeAgain'))) { toast(t('lock.err.mismatch')); return; }
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const kek = await deriveKek(next, salt, KDF_ITER);
    const kekIv = crypto.getRandomValues(new Uint8Array(12));
    const wrappedKey = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: kekIv }, kek, dataKeyRaw);
    vault = { salt, iterations: KDF_ITER, kekIv, wrappedKey };
    activePass = next;
    await saveNow();
    toast(t('lock.changed'));
  } catch (e) { toast(t('lock.saveFail') + (e.message || e)); }
}

function lockNow() {
  locked = true;
  dataKey = null;
  try { if (dataKeyRaw) new Uint8Array(dataKeyRaw).fill(0); } catch (e) {}
  dataKeyRaw = null;
  activePass = null;
  controller = null;
  state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
  if (recorder) cancelRec();
  $('#wiz').hidden = true;
  document.body.style.overflow = '';
  $('#messages').textContent = '';
  $('#modelGroups').textContent = '';
  $('#keyList').textContent = '';
  $('#chatList').textContent = '';
  showLock('unlock');
}

function bumpIdle() {
  clearTimeout(idleTimer);
  if (locked) return;
  idleTimer = setTimeout(() => { lockNow(); }, IDLE_LOCK_MS);
}

function wireLockTimers() {
  ['pointerdown', 'keydown', 'focus'].forEach(ev => window.addEventListener(ev, bumpIdle, { passive: true }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > HIDDEN_LOCK_MS) lockNow();
  });
}

/* ---------------- storage helpers ---------------- */

function storageReport() {
  const ids = Object.keys(state.chats);
  let bytes = 0;
  try { bytes = new Blob([JSON.stringify(state)]).size; } catch (e) {}
  return { chats: ids.length, keys: state.keys.length, bytes };
}

function pruneOldestChats(howMany) {
  const ids = Object.keys(state.chats)
    .filter(id => !state.active || id !== state.active.convId)
    .sort((a, b) => (state.chats[a].ts || 0) - (state.chats[b].ts || 0));
  const remove = ids.slice(0, howMany);
  remove.forEach(id => delete state.chats[id]);
  return remove.length;
}

async function manageStorage() {
  const r = storageReport();
  const msg = t('storage.report').replace('%k', r.keys).replace('%c', r.chats).replace('%s', Math.round(r.bytes / 1024));
  const answer = prompt(msg);
  if (!answer) return;
  const n = parseInt(answer, 10);
  if (!n || n < 1) { toast(t('storage.bad')); return; }
  const removed = pruneOldestChats(n);
  await saveNow();
  renderChat();
  renderChats();
  toast(tf('storage.deleted', removed));
}

/* ---------------- wiring and boot ---------------- */

function wire() {
  $$('.tab').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#addKeyBtn').addEventListener('click', () => openWizard(null));
  $('#modelsEmptyBtn').addEventListener('click', () => openWizard(null));
  $('#newChatBtn').addEventListener('click', () => setTab('models'));
  $('#chatNewBtn').addEventListener('click', newChatFromCurrent);
  $('#backBtn').addEventListener('click', () => setTab('chats'));
  $('#langBtn').addEventListener('click', () => setLang(lang === 'ar' ? 'en' : 'ar', true));
  $$('#lockLang button').forEach(b => b.addEventListener('click', () => setLang(b.dataset.lang, true)));

  $('#refreshBtn').addEventListener('click', async () => {
    if (!state.keys.length) { toast(t('models.addFirst')); return; }
    toast(t('models.refreshing') + ' (' + state.keys.length + ')');
    for (const k of state.keys) await loadModels(k, true);
    toast(t('models.refreshed'));
  });

  $('#modelSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => scheduleRender(renderModels), 160);
  });
  $$('#modelFilters .fchip').forEach(b => b.addEventListener('click', () => {
    filterKind = b.dataset.kind;
    $$('#modelFilters .fchip').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
    renderModels();
  }));

  $('#chatSearch').addEventListener('input', () => {
    clearTimeout(chatSearchTimer);
    chatSearchTimer = setTimeout(() => scheduleRender(renderChats), 160);
  });

  $('#sendBtn').addEventListener('click', send);
  $('#stopBtn').addEventListener('click', stop);
  $('#chatEmptyBtn').addEventListener('click', () => { if (!state.keys.length) openWizard(null); else setTab('models'); });
  $('#attachBtn').addEventListener('click', () => $('#filePicker').click());
  $('#filePicker').addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
  $('#micBtn').addEventListener('click', () => { recorder ? stopRec() : startRec(); });
  $('#recStop').addEventListener('click', stopRec);
  $('#recCancel').addEventListener('click', cancelRec);
  $('#manageStorage').addEventListener('click', manageStorage);

  $('#relayBtn').addEventListener('click', openRelaySheet);
  $('#relayBackdrop').addEventListener('click', closeRelaySheet);
  $('#relaySave').addEventListener('click', () => saveRelay(false));
  $('#relayClear').addEventListener('click', () => saveRelay(true));
  $('#fRelay2').addEventListener('input', updateRelayDest);

  // guided setup
  $('#wizNext').addEventListener('click', wizStepNext);
  $('#wizBack').addEventListener('click', wizStepBack);
  $('#wizClose').addEventListener('click', closeWizard);
  $('#wizCancel').addEventListener('click', closeWizard);
  $('#fBase').addEventListener('input', () => { wiz.base = $('#fBase').value; updateDest(); });
  $('#fRelay').addEventListener('input', () => { wiz.relay = $('#fRelay').value; updateDest(); });
  $('#fName').addEventListener('input', () => { wiz.name = $('#fName').value; });
  $('#fKey').addEventListener('input', () => { wiz.key = $('#fKey').value; });
  $('#relayToggle').addEventListener('click', () => {
    wiz.relayOn = !wiz.relayOn;
    syncRelayToggle();
    updateDest();
    if (wiz.relayOn && !wiz.relay) wiz.relay = state.relay || '';
    $('#fRelay').value = wiz.relay;
    if (wiz.relayOn) setTimeout(() => $('#fRelay').focus(), 60);
  });
  $('#revealBtn').addEventListener('click', () => {
    const f = $('#fKey');
    f.type = f.type === 'password' ? 'text' : 'password';
    $('#revealBtn').textContent = f.type === 'password' ? t('common.show') : t('common.hide');
  });

  // lock
  $('#lockBtn').addEventListener('click', doLockAction);
  $('#lockPass').addEventListener('keydown', e => { if (e.key === 'Enter') doLockAction(); });
  $('#lockConfirm').addEventListener('keydown', e => { if (e.key === 'Enter') doLockAction(); });
  ['#lockPass', '#lockConfirm'].forEach(s => $(s).addEventListener('input', updateMatch));
  $('#lockBtn2').addEventListener('click', () => {
    if (!confirm(t('lock.ask'))) return;
    lockNow();
  });

  const input = $('#input');
  input.addEventListener('input', () => {
    autoGrow(input);
    const conv = currentConv();
    if (!conv) return;
    conv.draft = input.value;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => save(), 500);
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 620) { e.preventDefault(); send(); }
  });
}

function start() {
  setLang(state.lang || lang, false);
  let conv = currentConv();
  if (!conv) {
    const newest = newestConv();
    if (newest) { state.active = { convId: newest.id }; conv = newest; }

/* ============================================================
   API - one client for every model key you own.
   Static, no framework. Keys are stored encrypted on this
   device only, and sent only as authentication to the address
   configured for that key. Never to us, never to a third party.

   v3: guided key setup, conversations with titles and an
   archive, recoverable failed sends, favourites, Arabic/RTL.
   ============================================================ */

const SCHEMA = 3;
const LS_LEGACY = 'api.v1.state';
const DB_NAME = 'api-app';
const DB_STORE = 'vault';
const DB_KEY = 'state';
const KDF_ITER = 310000;
const IDLE_LOCK_MS = 5 * 60 * 1000;
const HIDDEN_LOCK_MS = 60 * 1000;
const CONNECT_TIMEOUT_MS = 20000;
const IDLE_TIMEOUT_MS = 45000;
const MAX_MODELS_PER_KEY = 2000;
const MAX_JSON_BODY = 8 * 1024 * 1024;
const TILES_PER_GROUP = 60;
const RECENT_COUNT = 6;
const TITLE_MAX = 46;

const KINDS = ['chat', 'image', 'video', 'audio', 'other'];

/* ---------------- providers ---------------- */

const PROVIDERS = {
  openai: {
    label: 'OpenAI-compatible',
    short: 'OpenAI / Groq / DeepSeek',
    base: 'https://api.openai.com/v1',
    hint: 'Any endpoint that speaks /chat/completions and /models: OpenAI, Groq, DeepSeek, xAI, Together, Mistral, OpenRouter, Numes, Agnes, one-api panels. Change the base URL to switch.',
    hintAr: "أي عنوان كيفهم /chat/completions و/models: OpenAI، Groq، DeepSeek، xAI، Together، Mistral، OpenRouter، Numes، Agnes، ولوحات one-api. بدّل العنوان باش تبدل المزوّد.",
    discover: discoverOpenAI,
    chat: chatOpenAI
  },
  gemini: {
    label: 'Google Gemini',
    short: 'Google Gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    hint: 'A key from Google AI Studio. Lists chat, image and video models from the key itself.',
    hintAr: "مفتاح من Google AI Studio. كيجيب موديلات المحادثة والصور والفيديو من المفتاح نفسه.",
    discover: discoverGemini,
    chat: chatGemini
  },
  anthropic: {
    label: 'Anthropic Claude',
    short: 'Anthropic Claude',
    base: 'https://api.anthropic.com',
    hint: 'A Claude API key. Browser calls need the opt-in header, which this app sends for you.',
    hintAr: "مفتاح Claude. المتصفح خاصو هيدر خاص، والتطبيق كيصيفطو بوحدو.",
    discover: discoverAnthropic,
    chat: chatAnthropic
  },
  byteplus: {
    label: 'BytePlus ModelArk',
    short: 'BytePlus',
    base: 'https://ark.ap-southeast.bytepluses.com/api/v3',
    hint: 'BytePlus ModelArk key. One list covers chat, image and video models.',
    hintAr: "مفتاح BytePlus ModelArk. لائحة وحدة فيها المحادثة والصور والفيديو.",
    discover: discoverByteplus,
    chat: chatOpenAI
  },
  wavespeed: {
    label: 'WaveSpeed (image + video)',
    short: 'WaveSpeed',
    base: 'https://api.wavespeed.ai/api/v3',
    hint: 'WaveSpeed key. Lists image and video models with their prices.',
    hintAr: "مفتاح WaveSpeed. لائحة فيها موديلات الصور والفيديو مع الأثمنة.",
    discover: discoverWaveSpeed,
    chat: chatTask
  },
  wavespeed_llm: {
    label: 'WaveSpeed LLM (chat)',
    short: 'WaveSpeed LLM',
    base: 'https://llm.wavespeed.ai/v1',
    hint: 'WaveSpeed language models, OpenAI-compatible.',
    hintAr: "موديلات WaveSpeed للمحادثة، متوافقة مع OpenAI.",
    discover: discoverOpenAI,
    chat: chatOpenAI
  },
  runware: {
    label: 'Runware (image + video)',
    short: 'Runware',
    base: 'https://api.runware.ai/v1',
    hint: 'Runware key. Its catalogue is searched with a POST, not a models list.',
    hintAr: "مفتاح Runware. الكاطالوغ كيتقلب بـ POST، ماشي بلائحة models.",
    discover: discoverRunware,
    chat: chatTask
  },
  custom: {
    label: 'Something else (models by hand)',
    short: 'Something else',
    base: '',
    hint: 'For a provider with no list endpoint: give the https base URL and type the model id yourself.',
    hintAr: "لمزوّد ما عندوش لائحة: حط عنوان https واكتب id الموديل بيدك.",
    discover: discoverNone,
    chat: chatOpenAI
  }
};

const KNOWN_HOSTS = {
  openai: ['api.openai.com', 'api.groq.com', 'api.deepseek.com', 'api.x.ai', 'api.together.xyz', 'api.mistral.ai', 'openrouter.ai', 'api.numes.ai', 'apihub.agnes-ai.com'],
  gemini: ['generativelanguage.googleapis.com'],
  anthropic: ['api.anthropic.com'],
  byteplus: ['ark.ap-southeast.bytepluses.com'],
  wavespeed: ['api.wavespeed.ai'],
  wavespeed_llm: ['llm.wavespeed.ai'],
  runware: ['api.runware.ai']
};

/* ---------------- state ---------------- */

let state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
let dataKey = null;          // non-extractable CryptoKey, memory only
let dataKeyRaw = null;       // Uint8Array, memory only, used to rewrap
let vault = null;            // {salt, iterations, kekIv, wrappedKey}
let saveTimer = null;
let controller = null;
let pendingAtts = [];
let recorder = null, recTimer = null, recStart = 0, recChunks = [];
let locked = true;
let idleTimer = null, hiddenAt = 0;
let searchTimer = null;
let chatSearchTimer = null;
let draftTimer = null;
let mediaJob = null;         // {convId, keyId, model, kind, taskId, provider, startedAt, origin}
let filterKind = 'all';
let lockMode = 'unlock';
let lockMessage = '';
let lang = 'ar';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

/* ---------------- language ---------------- */

const I18N = {
  ar: {
    'tab.keys': 'المفاتيح',
    'tab.models': 'الموديلات',
    'tab.chats': 'المحادثات',
    'tab.chat': 'محادثة',
    'common.back': 'رجوع',
    'common.close': 'سد',
    'common.cancel': 'إلغاء',
    'common.next': 'التالي',
    'common.save': 'سجل',
    'common.show': 'بين',
    'common.hide': 'خبي',
    'common.retry': 'عاود جرب',
    'common.copied': 'تنسخ',
    'common.copyFail': 'ما قدرتش ننسخ',
    'keys.hero.title': 'مفاتيحك',
    'keys.hero.text': 'ألصق مفتاح أي مزوّد، وكل ما كيوصل ليه كيبان فالشاشة الموالية. المفاتيح كتتسجل غير فهاد الجهاز، مشفّرة بكلمة سر، وكتتصيفط غير كمصادقة للعنوان اللي كتحدد لكل مفتاح.',
    'keys.hero.relay': 'الريلاي',
    'keys.hero.storage': 'التخزين',
    'keys.hero.lock': 'اقفل الآن',
    'keys.empty.title': 'ما كاين حتى مفتاح',
    'keys.empty.text': 'زيد أول مفتاح، والموديلات ديالو غادي تتحمل بوحدها.',
    'keys.add': 'زيد مفتاح',
    'keys.status.live': 'موديل',
    'keys.status.loading': 'كيتحملو الموديلات...',
    'keys.status.error': 'ما تحملوش',
    'keys.status.none': 'ما تحملش',
    'keys.edit': 'تعديل',
    'keys.delete': 'حذف',
    'keys.deleted': 'تحذف',
    'keys.deleteAsk': 'نحذف هاد المفتاح والمحادثات ديالو؟ ما تقدرش ترجع.',
    'models.search': 'قلب على موديل',
    'models.refresh': 'حدّث الموديلات',
    'models.filter.all': 'الكل',
    'models.filter.chat': 'محادثة',
    'models.filter.image': 'صور',
    'models.filter.video': 'فيديو',
    'models.fav': 'المفضلة',
    'models.recent': 'الأخيرة',
    'models.empty.title': 'ما كاين حتى شي حاجة هنا',
    'models.empty.text': 'زيد مفتاح، ومن بعد الموديلات كيبانو بوحدهم.',
    'models.empty.search': 'ما كاين حتى موديل كيوافق هاد البحث.',
    'models.loading': 'كنسولو المزوّد شنو كيوصل ليه هاد المفتاح...',
    'models.refreshing': 'كنحدث المفاتيح',
    'models.refreshed': 'تحدثو الموديلات',
    'models.addFirst': 'زيد مفتاح',
    'models.noModels': 'ما رجع حتى موديل',
    'models.useRelay': 'خدم الريلاي',
    'models.addManual': 'زيد موديل بيدك',
    'models.manualPrompt': 'الموديل من عند المزوّد (زيد :image ولا :video فالآخر إلا بغيتي)',
    'models.manualExists': 'هاد الموديل كاين من قبل',
    'models.manualLong': 'الاسم طويل بزاف',
    'models.favOn': 'تزاد فالمفضلة',
    'models.favOff': 'تحيد من المفضلة',
    'chats.new': 'محادثة جديدة',
    'chats.search': 'قلب فالمحادثات',
    'chats.empty.title': 'ما كاين حتى محادثة',
    'chats.empty.text': 'كل محادثة كتبدا كتبان هنا بعنوان، باش ترجع ليها من بعد.',
    'chats.today': 'اليوم',
    'chats.yesterday': 'البارح',
    'chats.earlier': 'قبل',
    'chats.rename': 'بدل العنوان',
    'chats.renamePrompt': 'عنوان المحادثة',
    'chats.renamed': 'تبدل العنوان',
    'chats.none': 'ما كاين حتى محادثة كتوافق هاد البحث.',
    'chat.new': 'محادثة جديدة',
    'chat.ph': 'الرسالة',
    'chat.attach': 'زيد ملف',
    'chat.mic': 'سجل رسالة صوتية',
    'chat.send': 'صيفط',
    'chat.stop': 'وقف',
    'chat.recStop': 'وقف وأرفق',
    'chat.recCancel': 'إلغاء',
    'chat.pickModel': 'ختار موديل أولا',
    'chat.keyGone': 'هاد المفتاح تحذف',
    'chat.originChanged': 'هاد المفتاح ولا كيشير لبلاصة أخرى، هاد المحادثة كتبقى مع العنوان القديم. حل الموديل من جديد باش تبدا محادثة جديدة.',
    'chat.empty.pick': 'ختار موديل',
    'chat.empty.pickText': 'من شاشة الموديلات، ختار موديل وابدا تهضر.',
    'chat.empty.addKey': 'زيد مفتاح',
    'chat.empty.addKeyText': 'ما كاين حتى مفتاح. زيد واحد، ومن بعد الموديلات كيبانو.',
    'chat.empty.say': 'هضر',
    'chat.empty.sayText': 'الرسائل كتتسجل غير فهاد الجهاز. ضغط على الجواب باش تنسخو.',
    'chat.empty.media': 'وصف شنو بغيتي يتصنع',
    'chat.empty.mediaText': 'هاد الموديل كيرجع ملف، ماشي محادثة.',
    'chat.ph.video': 'وصف الفيديو',
    'chat.ph.image': 'وصف التصويرة',
    'chat.chip.sending': 'كيتصيفط...',
    'chat.chip.failed': 'ما مشاش',
    'chat.chip.offline': 'ما كاينش اتصال',
    'chat.chip.stopped': 'توقف',
    'chat.retry': 'عاود جرب',
    'chat.interrupted': 'تقطع الاتصال قبل ما يكمل الجواب. ما تعاود صيفط حتى شي حاجة بوحدها.',
    'chat.offlineNow': 'ما كاينش اتصال. ما تصيفط حتى شي حاجة.',
    'chat.stopped': '(توقف)',
    'chat.noText': 'المزوّد سالا بلا ما يصيفط شي نص. غالبا الموديل ماشي متاح لهاد المفتاح، ولا المزوّد باغي شكل طلب آخر.',
    'chat.failedTitle': 'ما وصلناش للموديل.',
    'chat.nothingResent': 'ما تعاود صيفط حتى شي حاجة بوحدها.',
    'chat.relayHint': 'هاد المزوّد كيرفض الطلبات اللي كتجي من المتصفح مباشرة. الريلاي كيحلها.',
    'chat.relayBtn': 'خدم الريلاي',
    'chat.stoppedMsg': 'توقف',
    'chat.retryHint': 'ولا عندك مشكل فالاتصال، عاود جرب من هنا.',
    'chat.draftKept': 'الرسالة اللي كتبتيها بقات هنا.',
    'chat.untitled': 'محادثة بلا عنوان',
    'chat.messages': 'رسالة',
    'chat.modelGone': 'الموديل اللي كان فهاد المحادثة ما بقاش.',
    'wiz.add.title': 'زيد مفتاح',
    'wiz.edit.title': 'عدّل المفتاح',
    'wiz.provider.title': 'منين جا المفتاح؟',
    'wiz.provider.hint': 'ختار المزوّد. إلا ما لقيتيهش، ختار «شي حاجة أخرى» واكتب العنوان بيدك.',
    'wiz.address.title': 'فين يمشي المفتاح؟',
    'wiz.address.label': 'عنوان المزوّد (Base URL)',
    'wiz.relay.title': 'الريلاي',
    'wiz.relay.hint': 'بعض المزوّدين كيرفضو الطلبات اللي كتجي من المتصفح، ولا كيحجبو عليك إلا كنتي كتخدم بـ VPN. شعل الريلاي وكيدوز عليهم: الطلبات كتخرج من الريلاي ماشي من عندك.',
    'wiz.relay.label': 'عنوان الريلاي',
    'wiz.relay.note': 'منين يكون الريلاي شاعل، المفتاح والرسائل كيدوزو عليه قبل ما يوصلو للمزوّد. راجع الكود ديال الوركر إلا بغيتي تعرف شنو كيدير بالضبط.',
    'wiz.key.title': 'المفتاح',
    'wiz.key.name': 'الاسم',
    'wiz.key.namePh': 'Google، Numes، WaveSpeed...',
    'wiz.key.key': 'مفتاح API',
    'wiz.key.ph': 'لصق المفتاح هنا',
    'wiz.key.note': 'المفتاح كيتسجل مشفّر فهاد الجهاز، وكيتصيفط غير للعنوان اللي فوق.',
    'wiz.review.title': 'قبل ما نسجل',
    'wiz.review.where': 'فين غادي يمشي المفتاح',
    'wiz.review.relayOn': 'كيدوز عبر الريلاي',
    'wiz.review.relayOff': 'مطفي، كيمشي نيشان للمزوّد',
    'wiz.review.name': 'الاسم',
    'wiz.review.provider': 'المزوّد',
    'wiz.review.relay': 'الريلاي',
    'wiz.review.save': 'سجل ووصل',
    'wiz.step': 'خطوة',
    'wiz.connecting': 'كنجرب المفتاح...',
    'wiz.connected': 'توصّل، لقيت %s موديل',
    'wiz.connectedOne': 'توصّل، لقيت موديل واحد',
    'wiz.connectedNone': 'توصّل، ولكن ما لقيت حتى موديل',
    'wiz.seeModels': 'شوف الموديلات',
    'wiz.openChat': 'ابدا محادثة',
    'wiz.retry': 'عاود جرب',
    'wiz.fixRelay': 'شعل الريلاي',
    'wiz.fixAddress': 'صلح العنوان',
    'wiz.fixKey': 'عاود لصق المفتاح',
    'wiz.err.relay': 'هاد المزوّد كيرفض الطلبات من المتصفح. شعل الريلاي ومن بعد عاود جرب.',
    'wiz.err.key': 'المزوّد رفض المفتاح. عاود نسخو من لوحة المزوّد وتأكد بلي مازال خدام.',
    'wiz.err.address': 'العنوان ما كيبانش صحيح. تأكد منو وعاود.',
    'wiz.err.net': 'ما قدرناش نوصلو. تأكد من الاتصال، ولا إلا المزوّد كيرفض المتصفح، شعل الريلاي.',
    'wiz.err.other': 'ما قدرناش نكملو. شوف الرسالة اللي تحت.',
    'wiz.saved': 'تسجل المفتاح',
    'wiz.baseRequired': 'كتب عنوان المزوّد',
    'wiz.nameRequired': 'عطي المفتاح اسم',
    'wiz.keyRequired': 'لصق المفتاح',
    'wiz.relayRequired': 'كتب عنوان الريلاي، ولا طفي الريلاي',
    'relay.title': 'الريلاي',
    'relay.hint': 'بعض المزوّدين كيرفضو الطلبات اللي كتجي من المتصفح، ولا كيحجبو عليك إلا كنتي كتخدم بـ VPN. حط عنوان الريلاي ديالك وكل الطلبات غادي تدوز عليه قبل ما توصل للمزوّد، وكتخرج من الريلاي ماشي من عندك.',
    'relay.off': 'طفيه',
    'relay.on': 'الريلاي شاعل: ',
    'relay.offMsg': 'الريلاي مطفي: الطلبات كتمشي نيشان للمزوّد',
    'relay.paste': 'لصق عنوان الريلاي، ولا ضغط طفيه',
    'lock.title.welcome': 'API',
    'lock.title.create': 'حط كلمة سر',
    'lock.title.unlock': 'حل التطبيق',
    'lock.intro1': 'كتاخد مفتاح من أي مزوّد (OpenAI، Gemini، Claude...) وكتبين ليك الموديلات اللي كيوصل ليها.',
    'lock.intro2': 'كتهضر مع أي موديل من داخل التطبيق، وكل محادثة كتبقى محفوظة بعنوانها فالأرشيف.',
    'lock.intro3': 'المفاتيح كتتسجل فتيليفونك مشفّرة بكلمة سر، وكتتصيفط غير للمزوّد اللي كتختار.',
    'lock.text.welcome': 'التطبيق كيخدم بوحدو فهاد الجهاز.',
    'lock.text.create': 'المفاتيح كتتشفر بكلمة سر كتختارها نتا. ما كاين حتى استرجاع: إلا نسيتيها، غادي تعاود تلصق المفاتيح.',
    'lock.text.unlock': 'كتب كلمة السر باش تفتح المفاتيح ديالك.',
    'lock.ph.pass': 'كلمة السر',
    'lock.ph.pass2': 'كلمة السر مرة أخرى',
    'lock.btn.create': 'أنشئ وحل',
    'lock.btn.unlock': 'حل',
    'lock.btn.continue': 'يلا نبداو',
    'lock.match.ok': 'كلمتين السر بحال بحال',
    'lock.match.no': 'مازال ما متطابقينش',
    'lock.match.short': 'خاصها 8 حروف على الأقل',
    'lock.err.short': 'خاصها 8 حروف على الأقل.',
    'lock.err.mismatch': 'كلمتين السر ما متطابقينش.',
    'lock.err.wrong': 'هاد كلمة السر ما كتحلش هاد الخزانة.',
    'lock.err.storage': 'المتصفح ما قدرش يسجل المعطيات المشفرة. عادة كيكون السبب التصفح الخفي ولا التخزين مسدود.',
    'lock.note': 'المفاتيح كتتسجل غير فهاد الجهاز، مشفّرة بهاد كلمة السر، وكتتصيفط غير كمصادقة للعنوان اللي كتحدد لكل مفتاح. ما كاين حتى استرجاع إلا نسيتيها.',
    'lock.legacy': 'لقينا مفاتيح مسجلة بلا تشفير. حط كلمة سر وغادي يتحولو للخزانة المشفرة.',
    'lock.legacyDone': 'نقلنا المفاتيح ديالك للخزانة المشفرة',
    'storage.title': 'التخزين',
    'storage.report': 'مسجل فهاد الجهاز: %k مفتاح، %c محادثة، حوالي %s كيلوبايت.\n\nكتب عدد المحادثات القديمة اللي بغيتي تحذف، ولا خليه خاوي باش تلغي.',
    'storage.deleted': 'تحذف %s محادثة قديمة',
    'storage.bad': 'ما كاين حتى شي رقم صحيح',
    'lock.ask': 'نقفل دابا؟ غادي تحتاج كلمة السر باش ترجع.',
    'lock.changed': 'تبدلت كلمة السر',
    'lock.changeAsk': 'كلمة السر الجديدة لهاد الجهاز (8 حروف على الأقل)',
    'lock.changeAgain': 'عاود كتبها',
    'lock.saveFail': 'ما قدرناش نسجلو: ',
    'err.reach': "ما قدرناش نوصلو لـ %s. يمكن العنوان غالط، ولا ما كاينش اتصال، ولا هاد المزوّد كيرفض الطلبات من المتصفح.",
    'err.reachRelay': "ما قدرناش نوصلو للريلاي فـ %s. تأكد من العنوان وبلي الوركر منشور.",
    'err.timeout': "المزوّد ما جاوبش ف %s ثانية.",
    'err.quiet': "الستريم سكت %s ثانية وتوقف.",
    'err.https': "خدم عنوان https. على http المفتاح غادي يدوز بلا تشفير.",
    'err.warnHttp': "هاد العنوان http ماشي https: المفتاح والرسائل كيدوزو بلا تشفير.",
    'err.warnPriv': "هاد عنوان محلي ولا فشبكة خاصة.",
    'err.warnHost': "العنوان %s ماشي من العناوين اللي كيعرفها التطبيق لهاد المزوّد.",
    'err.urlUser': "العنوان فيه اسم مستخدم ولا كلمة سر. حيدهم وحط المفتاح فخانة المفتاح.",
    'err.urlQuery': "العنوان فيه query string. حط غير العنوان الخالي.",
    'err.urlHash': "العنوان فيه fragment. حط غير العنوان الخالي.",
    'err.urlFull': "هادشي ماشي عنوان كامل، خاصو يبدا بـ https://",
    'err.urlBad': "هادشي ماشي عنوان صحيح",
    'err.relayFull': "هادشي ماشي عنوان ريلاي كامل، خاصو يبدا بـ https://",
    'err.relayUser': "عنوان الريلاي فيه اسم مستخدم ولا كلمة سر",
    'err.relayQuery': "حط عنوان الريلاي خالي، بلا query ولا fragment",
    'err.relayHttps': "خدم عنوان الريلاي https",
    'err.sameOrigin': "توقفنا: هاد العنوان ماشي هو المزوّد اللي عزلتيه (%s). ما تصيفط حتى شي حاجة.",
    'common.search.clear': 'مسح البحث'
  },
  en: {
    'tab.keys': 'Keys',
    'tab.models': 'Models',
    'tab.chats': 'Chats',
    'tab.chat': 'Chat',
    'common.back': 'Back',
    'common.close': 'Close',
    'common.cancel': 'Cancel',
    'common.next': 'Next',
    'common.save': 'Save',
    'common.show': 'show',
    'common.hide': 'hide',
    'common.retry': 'Retry',
    'common.copied': 'Copied',
    'common.copyFail': 'Could not copy',
    'keys.hero.title': 'Your keys',
    'keys.hero.text': 'Paste a key from any provider. Everything it can reach shows up on the next screen. Keys are stored on this device only, encrypted with your passphrase, and sent only as authentication to the address you configure for each key.',
    'keys.hero.relay': 'Relay',
    'keys.hero.storage': 'Storage',
    'keys.hero.lock': 'Lock now',
    'keys.empty.title': 'No keys yet',
    'keys.empty.text': 'Add your first key and its models load by themselves.',
    'keys.add': 'Add key',
    'keys.status.live': 'models',
    'keys.status.loading': 'loading models...',
    'keys.status.error': 'could not load',
    'keys.status.none': 'not loaded',
    'keys.edit': 'Edit',
    'keys.delete': 'Delete',
    'keys.deleted': 'Deleted',
    'keys.deleteAsk': 'Delete this key and its conversations? This cannot be undone.',
    'models.search': 'Search models',
    'models.refresh': 'Refresh models',
    'models.filter.all': 'All',
    'models.filter.chat': 'Chat',
    'models.filter.image': 'Image',
    'models.filter.video': 'Video',
    'models.fav': 'Favourites',
    'models.recent': 'Recent',
    'models.empty.title': 'Nothing here yet',
    'models.empty.text': 'Add a key first, then its models appear automatically.',
    'models.empty.search': 'No model matches that search.',
    'models.loading': 'Asking the provider what this key reaches...',
    'models.refreshing': 'Refreshing keys',
    'models.refreshed': 'Models refreshed',
    'models.addFirst': 'Add a key',
    'models.noModels': 'No models returned',
    'models.useRelay': 'Use the relay',
    'models.addManual': 'Add a model by hand',
    'models.manualPrompt': 'Model id from the provider (add :image or :video at the end to tag it)',
    'models.manualExists': 'That model is already there',
    'models.manualLong': 'That id is too long',
    'models.favOn': 'Added to favourites',
    'models.favOff': 'Removed from favourites',
    'chats.new': 'New chat',
    'chats.search': 'Search conversations',
    'chats.empty.title': 'No conversations yet',
    'chats.empty.text': 'Every conversation you start lands here with a title, so you can find it later.',
    'chats.today': 'Today',
    'chats.yesterday': 'Yesterday',
    'chats.earlier': 'Earlier',
    'chats.rename': 'Rename',
    'chats.renamePrompt': 'Conversation title',
    'chats.renamed': 'Title changed',
    'chats.none': 'No conversation matches that search.',
    'chat.new': 'New chat',
    'chat.ph': 'Message',
    'chat.attach': 'Attach a file',
    'chat.mic': 'Record a voice note',
    'chat.send': 'Send',
    'chat.stop': 'Stop',
    'chat.recStop': 'Stop and attach',
    'chat.recCancel': 'Cancel',
    'chat.pickModel': 'Pick a model first',
    'chat.keyGone': 'That key was deleted',
    'chat.originChanged': 'This key now points somewhere else, so this conversation stays with the old address. Open the model again to start a new one.',
    'chat.empty.pick': 'Choose a model',
    'chat.empty.pickText': 'Pick a model on the Models screen and start talking.',
    'chat.empty.addKey': 'Add a key',
    'chat.empty.addKeyText': 'There is no key yet. Add one, then its models appear.',
    'chat.empty.say': 'Say something',
    'chat.empty.sayText': 'Messages are stored only on this device. Tap a reply to copy it.',
    'chat.empty.media': 'Describe what to make',
    'chat.empty.mediaText': 'This model returns a file, not a conversation.',
    'chat.ph.video': 'Describe the video',
    'chat.ph.image': 'Describe the image',
    'chat.chip.sending': 'sending...',
    'chat.chip.failed': 'failed',
    'chat.chip.offline': 'disconnected',
    'chat.chip.stopped': 'stopped',
    'chat.retry': 'Retry',
    'chat.interrupted': 'The connection dropped before the reply finished. Nothing was resent automatically.',
    'chat.offlineNow': 'You are offline. Nothing was sent.',
    'chat.stopped': '(stopped)',
    'chat.noText': 'The provider finished without sending any text. That usually means the model id is not available to this key, or the provider wants a different request shape.',
    'chat.failedTitle': 'Could not reach the model.',
    'chat.nothingResent': 'Nothing was resent automatically.',
    'chat.relayHint': 'This provider refuses calls straight from a browser. A relay fixes it, and takes one line to set up.',
    'chat.relayBtn': 'Use the relay',
    'chat.stoppedMsg': 'stopped',
    'chat.retryHint': 'If the connection was the problem, retry from here.',
    'chat.draftKept': 'Your message is still in the box.',
    'chat.untitled': 'Untitled chat',
    'chat.messages': 'messages',
    'chat.modelGone': 'The model this conversation used is gone.',
    'wiz.add.title': 'Add a key',
    'wiz.edit.title': 'Edit key',
    'wiz.provider.title': 'Where is the key from?',
    'wiz.provider.hint': 'Pick the provider. If it is not listed, choose Something else and type the address yourself.',
    'wiz.address.title': 'Where should the key go?',
    'wiz.address.label': 'Provider address (Base URL)',
    'wiz.relay.title': 'Relay',
    'wiz.relay.hint': 'Some providers refuse calls from a browser, or block you when you are on a VPN. Turn the relay on and they go through it instead: requests leave from the relay, not from your address.',
    'wiz.relay.label': 'Relay address',
    'wiz.relay.note': 'With the relay on, your key and messages pass through it on the way to the provider. Read the worker code if you want to know exactly what it does.',
    'wiz.key.title': 'The key itself',
    'wiz.key.name': 'Name',
    'wiz.key.namePh': 'Google, Numes, WaveSpeed...',
    'wiz.key.key': 'API key',
    'wiz.key.ph': 'paste the key',
    'wiz.key.note': 'The key is stored encrypted on this device, and sent only to the address above.',
    'wiz.review.title': 'Before saving',
    'wiz.review.where': 'Where the key goes',
    'wiz.review.relayOn': 'Passes through the relay',
    'wiz.review.relayOff': 'Off, straight to the provider',
    'wiz.review.name': 'Name',
    'wiz.review.provider': 'Provider',
    'wiz.review.relay': 'Relay',
    'wiz.review.save': 'Save and connect',
    'wiz.step': 'Step',
    'wiz.connecting': 'Testing the key...',
    'wiz.connected': 'Connected, %s models found',
    'wiz.connectedOne': 'Connected, 1 model found',
    'wiz.connectedNone': 'Connected, but no models came back',
    'wiz.seeModels': 'See the models',
    'wiz.openChat': 'Start a chat',
    'wiz.retry': 'Try again',
    'wiz.fixRelay': 'Turn on the relay',
    'wiz.fixAddress': 'Fix the address',
    'wiz.fixKey': 'Paste the key again',
    'wiz.err.relay': 'This provider refuses calls from a browser. Turn on the relay and try again.',
    'wiz.err.key': 'The provider rejected the key. Copy it again from the provider dashboard and check it still works.',
    'wiz.err.address': 'The address does not look right. Check it and try again.',
    'wiz.err.net': 'Could not connect. Check your connection, or turn on the relay if the provider refuses browsers.',
    'wiz.err.other': 'Could not finish. See the message below.',
    'wiz.saved': 'Key saved',
    'wiz.baseRequired': 'Type the provider address',
    'wiz.nameRequired': 'Give the key a name',
    'wiz.keyRequired': 'Paste the key',
    'wiz.relayRequired': 'Type the relay address, or turn the relay off',
    'relay.title': 'Relay',
    'relay.hint': 'Some providers refuse calls from a browser, or block you when you are on a VPN. Put your relay worker address here and every request goes through it before it reaches the provider, leaving from the relay instead of your address.',
    'relay.off': 'Turn off',
    'relay.on': 'Relay on: ',
    'relay.offMsg': 'Relay off: requests go straight to each provider',
    'relay.paste': 'Paste the relay address, or press Turn off',
    'lock.title.welcome': 'API',
    'lock.title.create': 'Set a passphrase',
    'lock.title.unlock': 'Unlock',
    'lock.intro1': 'Take a key from any provider (OpenAI, Gemini, Claude...) and the app shows every model it reaches.',
    'lock.intro2': 'Talk to any of those models here. Every conversation is kept with its own title in the archive.',
    'lock.intro3': 'Keys are stored on this phone, encrypted with your passphrase, and sent only to the provider you choose.',
    'lock.text.welcome': 'The app runs on its own, on this device.',
    'lock.text.create': 'Your keys are encrypted on this device with a passphrase you choose. There is no recovery: if you forget it, you paste your keys in again.',
    'lock.text.unlock': 'Enter your passphrase to open your keys.',
    'lock.ph.pass': 'Passphrase',
    'lock.ph.pass2': 'Passphrase again',
    'lock.btn.create': 'Create and open',
    'lock.btn.unlock': 'Unlock',
    'lock.btn.continue': 'Let us start',
    'lock.match.ok': 'The two passphrases match',
    'lock.match.no': 'They do not match yet',
    'lock.match.short': 'At least 8 characters',
    'lock.err.short': 'Use at least 8 characters.',
    'lock.err.mismatch': 'The two passphrases do not match.',
    'lock.err.wrong': 'That passphrase does not open this store.',
    'lock.err.storage': 'This browser would not store the encrypted data. Private mode or blocked storage usually causes it.',
    'lock.note': 'Keys are stored on this device only, encrypted with this passphrase, and sent only as authentication to the address you configure for each key. There is no recovery for a forgotten passphrase.',
    'lock.legacy': 'Your saved keys were found in plain storage. Set a passphrase and they move into the encrypted store.',
    'lock.legacyDone': 'Moved your saved keys into the encrypted store',
    'storage.title': 'Storage',
    'storage.report': 'Stored on this device: %k keys, %c conversations, about %s KB.\n\nType a number of the oldest conversations to delete, or leave it empty to cancel.',
    'storage.deleted': 'Deleted %s old conversation(s)',
    'storage.bad': 'That was not a number',
    'lock.ask': 'Lock now? You will need your passphrase to get back in.',
    'lock.changed': 'Passphrase changed',
    'lock.changeAsk': 'New passphrase for this device (at least 8 characters)',
    'lock.changeAgain': 'Type it again',
    'lock.saveFail': 'Could not save: ',
    'err.reach': "Could not reach %s. The address may be wrong, the network may be down, or this provider may refuse calls from a browser.",
    'err.reachRelay': "Could not reach the relay at %s. Check the relay address and that the worker is deployed.",
    'err.timeout': "The provider did not answer within %s seconds.",
    'err.quiet': "The stream went quiet for %s seconds and was stopped.",
    'err.https': "Use the https address. On http your key would travel in clear text.",
    'err.warnHttp': "This is http, not https: the key and your messages travel unencrypted.",
    'err.warnPriv': "This is a local or private network address.",
    'err.warnHost': "The address %s is not a host this app knows for this provider.",
    'err.urlUser': "The address carries a username or password. Remove it and put the key in the key field.",
    'err.urlQuery': "The address carries a query string. Give the plain base URL only.",
    'err.urlHash': "The address carries a fragment. Give the plain base URL only.",
    'err.urlFull': "That is not a full address. It must start with https://",
    'err.urlBad': "That is not a full address",
    'err.relayFull': "That is not a full relay address. It must start with https://",
    'err.relayUser': "The relay address carries a username or password",
    'err.relayQuery': "Give the plain relay address, without a query or fragment",
    'err.relayHttps': "Use the https relay address",
    'err.sameOrigin': "Stopped: that address is not the provider you configured (%s). Nothing was sent.",
    'common.search.clear': 'Clear search'
  }
};

function t(key) {
  const table = I18N[lang] || I18N.ar;
  const v = table[key];
  if (v != null) return v;
  const en = I18N.en[key];
  return en != null ? en : key;
}

function tf(key) {
  let out = t(key);
  const args = Array.prototype.slice.call(arguments, 1);
  args.forEach(a => { out = out.replace('%s', a).replace('%k', a).replace('%c', a); });
  return out;
}

function applyI18n() {
  $$('[data-i18n]').forEach(n => { const v = t(n.dataset.i18n); if (v) n.textContent = v; });
  $$('[data-i18n-ph]').forEach(n => { n.placeholder = t(n.dataset.i18nPh); });
  $$('[data-i18n-aria]').forEach(n => { n.setAttribute('aria-label', t(n.dataset.i18nAria)); });
}

function setLang(next, persist) {
  lang = next === 'en' ? 'en' : 'ar';
  if (persist) { state.lang = lang; save(); }
  const root = document.documentElement;
  root.lang = lang;
  root.dir = lang === 'ar' ? 'rtl' : 'ltr';
  const lb = $('#langBtn');
  if (lb) lb.textContent = lang === 'ar' ? 'EN' : 'ع';
  $$('#lockLang button').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === lang ? 'true' : 'false'));
  applyI18n();
  refreshLockText();
  if (!locked) {
    renderKeys();
    renderModels();
    renderChats();
    renderChatTop();
    renderChat();
    if (wiz && !$('#wiz').hidden) renderWizard();
  }
}

/* ---------------- small helpers ---------------- */

function uid() {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}

function hueOf(str) { return hash(str) % 360; }

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg, ms = 2600) {
  const el0 = $('#toast');
  el0.textContent = String(msg).slice(0, 300);
  el0.hidden = false;
  clearTimeout(el0._t);
  el0._t = setTimeout(() => { el0.hidden = true; }, ms);
}

function initials(name) {
  const clean = String(name).replace(/^[A-Za-z0-9]+:\s*/, ' ');
  const tokens = clean.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!tokens.length) return '?';
  if (tokens.length === 1) {
    const w = tokens[0];
    const digit = w.match(/\d/);
    if (digit && w.length > 2) return (w[0] + digit[0]).toUpperCase();
    return w.slice(0, 2).toUpperCase();
  }
  const first = tokens[0][0], last = tokens[tokens.length - 1][0];
  return (first !== last ? first + last : first + tokens[1][0]).toUpperCase();
}

let iconSeq = 0;
function iconSVG(seed, name) {
  const h = hueOf(seed);
  const h2 = (h + 44) % 360;
  const id = 'g' + (++iconSeq);
  const letters = initials(name);
  const fs = letters.length > 1 ? 15.5 : 19;
  const variant = hash(seed) % 4;
  let deco;
  if (variant === 0) deco = '<circle cx="35" cy="9" r="15" fill="#fff" opacity=".14"/>';
  else if (variant === 1) deco = '<path d="M-6 32 L22 46 L50 28 L50 50 L-6 50 Z" fill="#000" opacity=".13"/>';
  else if (variant === 2) deco = '<rect x="27" y="-7" width="24" height="24" rx="7" fill="#fff" opacity=".13" transform="rotate(20 39 5)"/>';
  else deco = '<circle cx="8" cy="40" r="17" fill="#000" opacity=".10"/>';
  return '<svg viewBox="0 0 44 44" aria-hidden="true"><defs><linearGradient id="' + id + '" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="hsl(' + h + ' 78% 63%)"/><stop offset="1" stop-color="hsl(' + h2 + ' 72% 47%)"/>' +
    '</linearGradient></defs><rect width="44" height="44" rx="13" fill="url(#' + id + ')"/>' + deco +
    '<text x="22" y="22" text-anchor="middle" dominant-baseline="central" font-family="-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif" font-size="' + fs + '" font-weight="800" fill="#0b0d12" opacity=".92">' + esc(letters) + '</text></svg>';
}

function keyById(id) { return state.keys.find(k => k.id === id); }

function shortLabel(k) {
  const map = { openai: 'OpenAI-compatible', gemini: 'Gemini', anthropic: 'Claude', byteplus: 'BytePlus', wavespeed: 'WaveSpeed', wavespeed_llm: 'WaveSpeed LLM', runware: 'Runware', custom: 'Custom' };
  return map[k.provider] || k.provider;
}

function safeKind(k) { return KINDS.includes(k) ? k : 'other'; }

function originOf(base) {
  try { return new URL(base).origin; } catch (e) { return ''; }
}

function modelRef(keyId, modelId) { return keyId + '::' + modelId; }

/* ---------------- conversations ---------------- */

function currentConv() {
  if (!state.active || !state.active.convId) return null;
  return state.chats[state.active.convId] || null;
}

function convById(id) { return (id && state.chats[id]) || null; }

function clipTitle(text) {
  const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > TITLE_MAX ? clean.slice(0, TITLE_MAX).trim() + '\u2026' : clean;
}

function convTitle(conv) {
  if (!conv) return '';
  if (conv.title) return conv.title;
  const first = (conv.messages || []).find(m => m.role === 'user' && m.text);
  return first ? clipTitle(first.text) : t('chat.untitled');
}

function sortedConvs() {
  return Object.keys(state.chats)
    .map(id => state.chats[id])
    .filter(c => c && Array.isArray(c.messages))
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
}

function newestConv() {
  const all = sortedConvs();
  return all.length ? all[0] : null;
}

function convCountLabel(conv) {
  const n = (conv.messages || []).filter(m => m.role === 'user').length;
  return n + ' ' + t('chat.messages');
}

function modelKeyOf(conv) { return conv ? modelRef(conv.keyId, conv.modelId) : ''; }

/* ---------------- favourites ---------------- */

function isFav(keyId, modelId) {
  return state.favs.indexOf(modelRef(keyId, modelId)) >= 0;
}

function toggleFav(keyId, modelId) {
  const ref = modelRef(keyId, modelId);
  const at = state.favs.indexOf(ref);
  if (at >= 0) state.favs.splice(at, 1); else state.favs.push(ref);
  save();
  renderModels();
  toast(at >= 0 ? t('models.favOff') : t('models.favOn'));
}

/* ---------------- encrypted store ---------------- */

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(DB_STORE)) r.result.createObjectStore(DB_STORE); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function idbGet(k) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(k);
    tx.onsuccess = () => res(tx.result);
    tx.onerror = () => rej(tx.error);
  });
}

async function idbSet(k, v) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).put(v, k);
    tx.onsuccess = () => res(true);
    tx.onerror = () => rej(tx.error);
  });
}

async function deriveKek(passphrase, salt, iterations) {
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

async function newVaultKeys(passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const kek = await deriveKek(passphrase, salt, KDF_ITER);
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const kekIv = crypto.getRandomValues(new Uint8Array(12));
  const wrappedKey = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: kekIv }, kek, raw);
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  return { vault: { salt, iterations: KDF_ITER, kekIv, wrappedKey }, key, raw };
}

async function encryptState(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, dataKey, bytes);
  return { v: SCHEMA, iv, ct, kdf: { salt: vault.salt, iterations: vault.iterations, kekIv: vault.kekIv, wrappedKey: vault.wrappedKey } };
}

async function decryptState(rec, passphrase) {
  const kek = await deriveKek(passphrase, rec.kdf.salt, rec.kdf.iterations);
  const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.kdf.kekIv }, kek, rec.kdf.wrappedKey));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, key, rec.ct);
  return { key, raw, vault: { salt: rec.kdf.salt, iterations: rec.kdf.iterations, kekIv: rec.kdf.kekIv, wrappedKey: rec.kdf.wrappedKey }, data: JSON.parse(new TextDecoder().decode(bytes)) };
}

let activePass = null;

function validateState(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('not an object');
  if (!Array.isArray(obj.keys)) obj.keys = [];
  if (!obj.models || typeof obj.models !== 'object') obj.models = {};
  if (!obj.chats || typeof obj.chats !== 'object') obj.chats = {};
  obj.relay = typeof obj.relay === 'string' ? obj.relay : '';
  obj.lang = (obj.lang === 'ar' || obj.lang === 'en') ? obj.lang : '';
  obj.favs = Array.isArray(obj.favs) ? obj.favs.filter(x => typeof x === 'string').slice(0, 500) : [];
  obj.keys = obj.keys.filter(k => k && typeof k.id === 'string' && typeof k.name === 'string' && typeof k.key === 'string' && PROVIDERS[k.provider]);
  Object.keys(obj.chats).forEach(id => {
    const c = obj.chats[id];
    if (!c || !Array.isArray(c.messages)) { delete obj.chats[id]; return; }
    c.messages = c.messages.filter(m => m && typeof m.text === 'string' && (m.role === 'user' || m.role === 'assistant'));
    c.messages.forEach(m => { if (!m.id) m.id = uid(); });
    if (!c.id) c.id = id;                            // v2 conversations were keyed by key+model
    if (typeof c.title !== 'string') c.title = '';
    if (!c.created) c.created = c.ts || Date.now();
    if (!c.ts) c.ts = c.created;
    if (!c.modelName) c.modelName = c.modelId || '';
    c.kind = safeKind(c.kind);
    if (c.draft == null) c.draft = '';
    if (typeof c.draft !== 'string') c.draft = '';
    // a reply left mid-stream by a closed tab is not streaming any more
    const last = c.messages[c.messages.length - 1];
    if (last && last.role === 'assistant' && last.streaming) {
      last.streaming = false;
      last.chip = 'failed';
      last.retryable = true;
      if (!last.text) last.text = t('chat.interrupted');
    }
  });
  if (obj.active && (!obj.active.convId || !obj.chats[obj.active.convId])) obj.active = null;
  if (!obj.tab || ['keys', 'models', 'chats', 'chat'].indexOf(obj.tab) < 0) obj.tab = 'keys';
  obj.v = SCHEMA;
  return obj;
}

async function save() {
  if (locked || !dataKey) return false;
  clearTimeout(saveTimer);
  return new Promise(resolve => {
    saveTimer = setTimeout(async () => {
      try {
        const rec = await encryptState(state);
        await idbSet(DB_KEY, rec);
        resolve(true);
      } catch (e) {
        toast(t('lock.saveFail') + (e.message || e), 5000);
        resolve(false);
      }
    }, 220);
  });
}

async function saveNow() {
  if (locked || !dataKey) return false;
  try { await idbSet(DB_KEY, await encryptState(state)); return true; }
  catch (e) { toast(t('lock.saveFail') + (e.message || e), 5000); return false; }
}

/* ---------------- destination validation ---------------- */

function privateHost(host) {
  const h = host.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  return false;
}

function validateBase(raw, provider) {
  const text = String(raw || '').trim();
  if (!text) throw new Error(t('wiz.baseRequired'));
  let u;
  try { u = new URL(text); } catch (e) { throw new Error(t('err.urlFull')); }
  if (!u.protocol || !u.host) throw new Error(t('err.urlBad'));
  if (u.username || u.password) throw new Error(t('err.urlUser'));
  if (u.search) throw new Error(t('err.urlQuery'));
  if (u.hash) throw new Error(t('err.urlHash'));
  const warnings = [];
  const priv = privateHost(u.hostname);
  if (u.protocol !== 'https:' && !priv) throw new Error(t('err.https'));
  if (u.protocol === 'http:') warnings.push(t('err.warnHttp'));
  if (priv) warnings.push(t('err.warnPriv'));
  const known = (KNOWN_HOSTS[provider] || []).includes(u.hostname.toLowerCase());
  if (!known && provider !== 'custom' && provider !== 'openai') {
    warnings.push(tf('err.warnHost', u.hostname));
  }
  return { url: u.origin + u.pathname.replace(/\/+$/, ''), origin: u.origin, host: u.host, warnings };
}

function baseOf(key) {
  const b = validateBase(key.base || (PROVIDERS[key.provider] && PROVIDERS[key.provider].base), key.provider);
  return b.url;
}

function sameOriginUrl(url, base) {
  let target, b;
  try { b = new URL(base); target = new URL(url, base); } catch (e) { throw new Error('Could not build the request address'); }
  if (target.origin !== b.origin) throw new Error(tf('err.sameOrigin', b.origin));
  return target.toString();
}

function safeModelId(id) {
  const s = String(id == null ? '' : id);
  if (!s || s.length > 200) throw new Error('That model id is not usable');
  if (s.includes('..') || s.includes('//') || s.startsWith('/') || s.includes('\\')) throw new Error('That model id is not a plain id');
  if (!/^[A-Za-z0-9._:\/-]+$/.test(s)) throw new Error('That model id has characters the app will not send');
  return s.split('/').map(encodeURIComponent).join('/');
}

function safeTaskId(id) {
  const s = String(id == null ? '' : id);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(s)) throw new Error('The provider returned a task id the app will not use');
  return s;
}

/* ---------------- requests ---------------- */

function sleep(ms, signal) {
  return new Promise((res, rej) => {
    const timer = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(timer); rej(domAbort()); }, { once: true });
  });
}

function domAbort() { return new DOMException('Aborted', 'AbortError'); }

const RELAY_HEADERS = new Set(['authorization', 'x-api-key', 'x-goog-api-key', 'anthropic-version', 'anthropic-dangerous-direct-browser-access', 'content-type', 'accept']);

function validateRelay(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error(t('wiz.relayRequired'));
  let u;
  try { u = new URL(text); } catch (e) { throw new Error(t('err.relayFull')); }
  if (u.username || u.password) throw new Error(t('err.relayUser'));
  if (u.search || u.hash) throw new Error(t('err.relayQuery'));
  if (u.protocol !== 'https:' && !privateHost(u.hostname)) throw new Error(t('err.relayHttps'));
  return { url: u.origin + u.pathname.replace(/\/+$/, ''), host: u.host };
}

async function apiFetch(url, opts, base, cfg) {
  const safe = sameOriginUrl(url, base);
  const common = { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
  let target = safe;
  let o = Object.assign({}, opts, common);

  if (state.relay) {
    const relay = validateRelay(state.relay);
    const headers = {};
    Object.entries(opts.headers || {}).forEach(([k, v]) => {
      if (RELAY_HEADERS.has(String(k).toLowerCase()) && typeof v === 'string') headers[k] = v;
    });
    o = Object.assign({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: safe,
        method: String(opts.method || 'GET').toUpperCase(),
        headers,
        body: typeof opts.body === 'string' ? opts.body : null
      })
    }, common);
    target = relay.url + '/relay';
  }
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (cfg && cfg.signal) {
    if (cfg.signal.aborted) throw domAbort();
    cfg.signal.addEventListener('abort', onAbort, { once: true });
  }
  const connectMs = (cfg && cfg.connectMs) || CONNECT_TIMEOUT_MS;
  let timer = setTimeout(() => ac.abort(new DOMException('Timed out connecting', 'TimeoutError')), connectMs);
  try {
    const res = await fetch(target, Object.assign({}, o, { signal: ac.signal }));
    clearTimeout(timer); timer = null;
    return res;
  } catch (e) {
    if (e && e.name === 'TypeError') {
      const err = new Error(state.relay
        ? tf('err.reachRelay', validateRelay(state.relay).host)
        : tf('err.reach', originOf(safe)));
      err.corsHint = !state.relay;
      err.network = true;
      throw err;
    }
    if (e && e.name === 'TimeoutError') {
      const err = new Error(tf('err.timeout', Math.round(connectMs / 1000)));
      err.network = true;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
    if (cfg && cfg.signal) cfg.signal.removeEventListener('abort', onAbort);
  }
}

async function readTextCapped(res, cap) {
  const buf = await res.arrayBuffer();
  if (buf.byteLength > cap) throw new Error('The provider sent more data than the app will read in one response.');
  return new TextDecoder().decode(buf);
}

async function readJson(res, cap) {
  const text = await readTextCapped(res, cap || MAX_JSON_BODY);
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) { throw new Error('The provider sent something that is not JSON.'); }
}

function errorFrom(body, status, fallback) {
  if (body && body.error) {
    const e = body.error;
    if (typeof e === 'string') return e;
    if (e.message) return String(e.message);
  }
  if (body && body.message) return String(body.message);
  return fallback || ('HTTP ' + status);
}

async function jfetch(url, opts, base, cfg) {
  const res = await apiFetch(url, opts, base, cfg);
  const body = await readJson(res);
  if (!res.ok) {
    const err = new Error(errorFrom(body, res.status));
    err.status = res.status;
    throw err;
  }
  return body;
}

async function getWithRetry(url, opts, base, cfg) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await apiFetch(url, opts, base, cfg);
      if (res.status === 429 || res.status >= 500) {
        last = new Error('The provider answered HTTP ' + res.status + '.');
        last.status = res.status;
        if (i < 2) { await sleep(600 * Math.pow(2, i) + Math.random() * 300, cfg && cfg.signal); continue; }
        throw last;
      }
      const body = await readJson(res);
      if (!res.ok) {
        const err = new Error(errorFrom(body, res.status));
        err.status = res.status;
        throw err;
      }
      return body;
    } catch (e) {
      last = e;
      if (e.name === 'AbortError') throw e;
      if (e.status && e.status < 500 && e.status !== 429) throw e;
      if (i < 2) { await sleep(600 * Math.pow(2, i) + Math.random() * 300, cfg && cfg.signal); continue; }
      throw e;
    }
  }
  throw last;
}

/* ---------------- SSE ---------------- */

async function sseStream(res, onEvent, cfg) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/json')) {
    const body = await readJson(res);
    onEvent({ __whole: body });
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const idleMs = (cfg && cfg.idleMs) || IDLE_TIMEOUT_MS;
  const signal = cfg && cfg.signal;

  const readWithIdle = () => new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { reader.cancel(); } catch (e) {}
      reject(new Error(tf('err.quiet', Math.round(idleMs / 1000))));
    }, idleMs);
    const onAb = () => {
      if (done) return;
      done = true; clearTimeout(timer);
      try { reader.cancel(); } catch (e) {}
      reject(domAbort());
    };
    if (signal) signal.addEventListener('abort', onAb, { once: true });
    reader.read().then(r => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAb);
      resolve(r);
    }, e => { if (done) return; done = true; clearTimeout(timer); reject(e); });
  });

  const dispatch = chunk => {
    for (const line of chunk.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { onEvent(JSON.parse(data)); } catch (e) { /* keep-alive or partial frame */ }
    }
  };

  while (true) {
    const r = await readWithIdle();
    if (r.done) break;
    buf += dec.decode(r.value, { stream: true }).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      dispatch(buf.slice(0, idx));
      buf = buf.slice(idx + 2);
    }
  }
  buf += dec.decode();
  if (buf.trim()) dispatch(buf.replace(/\r\n/g, '\n'));
}

/* ---------------- discovery ---------------- */

function guessKind(id) {
  const s = String(id).toLowerCase();
  if (/(sora|veo|kling|seedance|hunyuan-video|wan-?2|wan2|pika|luma|video|t2v|i2v|omni-1)/.test(s)) return 'video';
  if (/(dall-e|dalle|flux|sdxl|sd3|stable-diffusion|imagen|nano-banana|image|midjourney|ideogram|recraft|z-image|photo)/.test(s)) return 'image';
  return 'chat';
}

function normModels(rows, mapper) {
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    if (out.length >= MAX_MODELS_PER_KEY) break;
    let m;
    try { m = mapper(row); } catch (e) { continue; }
    if (!m || !m.id || typeof m.id !== 'string') continue;
    const id = m.id.slice(0, 200);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: String(m.name || id).slice(0, 120), kind: safeKind(m.kind) });
  }
  return out;
}

async function discoverOpenAI(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  const list = Array.isArray(body) ? body : (body && (body.data || body.models)) || [];
  return normModels(Array.isArray(list) ? list : [], m => {
    const id = m.id || m.name;
    let kind = guessKind(id);
    const arch = m.architecture;
    if (arch && Array.isArray(arch.output_modalities) && arch.output_modalities.length) {
      const out = arch.output_modalities;
      kind = out.includes('video') ? 'video' : out.includes('image') ? 'image' : out.includes('audio') ? 'audio' : 'chat';
    }
    return { id, name: m.name && m.name !== id ? m.name : id, kind };
  });
}

async function discoverGemini(key, cfg) {
  const base = baseOf(key);
  const rows = [];
  let page = '';
  for (let i = 0; i < 4; i++) {
    const url = base + '/models?pageSize=200' + (page ? '&pageToken=' + encodeURIComponent(page) : '');
    const body = await getWithRetry(url, { headers: { 'x-goog-api-key': key.key } }, base, cfg);
    (Array.isArray(body && body.models) ? body.models : []).forEach(m => rows.push(m));
    page = body && body.nextPageToken;
    if (!page || rows.length >= MAX_MODELS_PER_KEY) break;
  }
  return normModels(rows, m => {
    const id = String(m.name || '').replace(/^models\//, '');
    const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
    let kind = 'chat';
    if (methods.includes('predictLongRunning') || /veo|omni-1|video/.test(id)) kind = 'video';
    else if (/-image|imagen|image-preview/.test(id)) kind = 'image';
    else if (!methods.includes('generateContent')) kind = 'other';
    return { id, name: m.displayName || id, kind };
  });
}

async function discoverAnthropic(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/v1/models?limit=100', {
    headers: {
      'x-api-key': key.key,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true'
    }
  }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => ({ id: m.id, name: m.display_name || m.id, kind: 'chat' }));
}

async function discoverByteplus(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => {
    const d = String(m.domain || '').toLowerCase();
    const kind = d.includes('video') ? 'video' : d.includes('image') ? 'image' : d.includes('audio') ? 'audio'
      : (d.includes('embedding') || d.includes('3d')) ? 'other' : 'chat';
    return { id: m.id || m.name, name: m.name || m.id, kind };
  });
}

async function discoverWaveSpeed(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => {
    const kind0 = String(m.type || '').toLowerCase();
    const kind = kind0.includes('video') ? 'video' : kind0.includes('image') ? 'image' : kind0.includes('audio') ? 'audio' : 'chat';
    return { id: m.model_id || m.name, name: m.model_id || m.name, kind };
  });
}

async function discoverRunware(key, cfg) {
  const base = baseOf(key);
  const res = await apiFetch(base, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify([{ taskType: 'modelSearch', taskUUID: uuid(), limit: 100, offset: 0 }])
  }, base, cfg);
  const body = await readJson(res);
  if (!res.ok) throw new Error(errorFrom(body, res.status));
  const rows = Array.isArray(body && body.data) ? body.data : [];
  return normModels(rows, m => {
    const id = m.air || m.model || m.id;
    const cat = String(m.category || m.type || '').toLowerCase();
    const kind = cat.includes('video') ? 'video' : (cat.includes('text') || cat.includes('llm')) ? 'chat' : 'image';
    return { id, name: m.name || id, kind };
  });
}

async function discoverNone() { return []; }

async function loadModels(key, quiet) {
  key.status = 'loading';
  key.error = '';
  key.hint = '';
  renderKeys();
  if (!quiet) renderModels();
  try {
    const list = await PROVIDERS[key.provider].discover(key, {});
    state.models[key.id] = { ts: Date.now(), list };
    key.status = 'live';
    key.count = list.length;
    key.error = '';
    await save();
    renderKeys();
    renderModels();
    if (!quiet) toast(list.length + ' ' + t('keys.status.live') + ' \u00b7 ' + key.name);
    return { ok: true, count: list.length };
  } catch (e) {
    const msg = (e.message || String(e)).slice(0, 300);
    key.status = 'error';
    key.hint = (e.corsHint && !state.relay) ? 'relay' : '';
    key.error = msg;
    state.models[key.id] = state.models[key.id] || { ts: 0, list: [] };
    await save();
    renderKeys();
    renderModels();
    if (!quiet && key.hint) toast(key.name + ': ' + t('wiz.err.relay'), 5200);
    else if (!quiet) toast(t('keys.status.error') + ': ' + msg, 5200);
    return { ok: false, message: msg, corsHint: !!e.corsHint, status: e.status || 0, network: !!e.network };
  }
}

/* ---------------- chat ---------------- */

function buildOpenAIContent(m) {
  const atts = m.atts || [];
  const imgs = atts.filter(a => a.kind === 'image');
  if (!imgs.length) return m.text || '';
  const parts = [];
  if (m.text) parts.push({ type: 'text', text: m.text });
  imgs.forEach(a => parts.push({ type: 'image_url', image_url: { url: a.dataUrl } }));
  return parts;
}

function geminiParts(m) {
  const parts = [];
  if (m.text) parts.push({ text: m.text });
  (m.atts || []).forEach(a => {
    if (a.kind === 'image' || a.kind === 'audio') parts.push({ inline_data: { mime_type: a.mime, data: a.b64 } });
    else if (a.kind === 'text') parts.push({ text: '\n\n[file ' + a.name + ']\n' + a.text });
  });
  return parts.length ? parts : [{ text: '' }];
}

function contentText(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(p => (typeof p === 'string' ? p : (p && p.text) || '')).join('');
  return '';
}

function openaiDelta(ev) {
  if (ev.__whole) {
    const ch = ev.__whole.choices && ev.__whole.choices[0];
    const content = ch && ((ch.message && ch.message.content) || ch.text);
    return contentText(content);
  }
  const ch = ev.choices && ev.choices[0];
  if (!ch) return '';
  const d = ch.delta || ch.message;
  return contentText(d && d.content);
}

async function chatOpenAI(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = { model, stream: true, messages: msgs.map(m => ({ role: m.role, content: buildOpenAIContent(m) })) };
  const res = await apiFetch(base + '/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  await sseStream(res, ev => { const txt = openaiDelta(ev); if (txt) onDelta(txt); }, { signal });
}

async function chatGemini(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = { contents: msgs.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: geminiParts(m) })) };
  const res = await apiFetch(base + '/models/' + safeModelId(model) + ':streamGenerateContent?alt=sse', {
    method: 'POST',
    headers: { 'x-goog-api-key': key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  let blocked = '';
  await sseStream(res, ev => {
    if (ev.__whole) {
      const w = ev.__whole;
      if (w.promptFeedback && w.promptFeedback.blockReason) blocked = 'Gemini blocked this prompt: ' + w.promptFeedback.blockReason;
      const c = w.candidates && w.candidates[0];
      if (c) {
        if (c.finishReason && c.finishReason !== 'STOP' && c.finishReason !== 'MAX_TOKENS' && !c.content) blocked = 'Gemini stopped: ' + c.finishReason;
        (c.content && c.content.parts || []).forEach(p => { if (p.text) onDelta(p.text); });
      }
      return;
    }
    if (ev.promptFeedback && ev.promptFeedback.blockReason) { blocked = 'Gemini blocked this prompt: ' + ev.promptFeedback.blockReason; return; }
    const c = ev.candidates && ev.candidates[0];
    if (!c) return;
    (c.content && c.content.parts || []).forEach(p => { if (p.text) onDelta(p.text); });
  }, { signal });
  if (blocked) throw new Error(blocked);
}

async function chatAnthropic(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = {
    model, max_tokens: 4096, stream: true,
    messages: msgs.map(m => {
      const imgs = (m.atts || []).filter(a => a.kind === 'image');
      if (!imgs.length) return { role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text || '' };
      return {
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: [{ type: 'text', text: m.text || '' }].concat(imgs.map(a => ({
          type: 'image', source: { type: 'base64', media_type: a.mime, data: a.b64 }
        })))
      };
    })
  };
  const res = await apiFetch(base + '/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': key.key,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  let midError = '';
  await sseStream(res, ev => {
    if (ev.__whole) {
      (ev.__whole.content || []).forEach(b => { if (b.type === 'text' && b.text) onDelta(b.text); });
      return;
    }
    if (ev.type === 'error') { midError = (ev.error && ev.error.message) || 'the stream reported an error'; return; }
    if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta.text === 'string') onDelta(ev.delta.text);
  }, { signal });
  if (midError) throw new Error('Anthropic stopped mid-reply: ' + midError);
}

/* ---------------- image and video jobs ---------------- */

function setMediaJob(job) { state.mediaJob = job; save(); }

async function pollUntil(fetchStep, signal, onStatus, label) {
  for (let i = 0; i < 140; i++) {
    await sleep(3000, signal);
    onStatus && onStatus('working... ' + Math.round((i + 1) * 3) + 's');
    const r = await fetchStep(signal);
    if (r && r.done) return r.value;
    if (r && r.failed) throw new Error(label + ' ' + r.failed);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function chatTask(key, model, msgs, onDelta, signal, onStatus, kind) {
  const last = msgs[msgs.length - 1];
  const prompt = (last && last.text) || '';
  kind = kind || 'video';
  const base = baseOf(key);
  const convId = state.active ? state.active.convId : null;

  if (key.provider === 'wavespeed') {
    const sub = await jfetch(base + '/' + safeModelId(model), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, size: kind === 'video' ? '720*1280' : '1024*1024' })
    }, base, { signal });
    const id = safeTaskId(sub && sub.data && (sub.data.id || sub.data.taskId));
    setMediaJob({ convId, keyId: key.id, provider: 'wavespeed', model, kind, taskId: id, origin: originOf(base), startedAt: Date.now() });
    const url = base + '/predictions/' + encodeURIComponent(id) + '/result';
    const out = await pollUntil(async s => {
      const r = await getWithRetry(url, { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      const d = (r && r.data) || {};
      if (d.status === 'completed') return { done: true, value: (d.outputs || [])[0] };
      if (['failed', 'cancelled', 'timeout', 'deleted'].includes(d.status)) return { failed: d.status + (d.error ? ': ' + d.error : '') };
      return {};
    }, signal, onStatus, 'the task');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no output');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'runware') {
    const task = {
      taskType: kind === 'video' ? 'videoInference' : 'imageInference',
      taskUUID: uuid(),
      model: safeModelId(model),
      positivePrompt: prompt,
      numberResults: 1,
      outputFormat: kind === 'video' ? 'MP4' : 'WEBP',
      width: 1024,
      height: kind === 'video' ? 576 : 1024
    };
    onStatus && onStatus('working...');
    const r = await jfetch(base, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify([task])
    }, base, { signal });
    const d = (r && r.data && r.data[0]) || {};
    const out = d.videoURL || d.imageURL || (d.imageURLs && d.imageURLs[0]) || (d.videoURLs && d.videoURLs[0]);
    if (!out) throw new Error('No output URL in the response');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'gemini') {
    const sub = await jfetch(base + '/models/' + safeModelId(model) + ':predictLongRunning', {
      method: 'POST',
      headers: { 'x-goog-api-key': key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ instances: [{ prompt }], parameters: { aspectRatio: '9:16', sampleCount: 1 } })
    }, base, { signal });
    const name = safeModelId(sub && sub.name);
    setMediaJob({ convId, keyId: key.id, provider: 'gemini', model, kind, taskId: name, origin: originOf(base), startedAt: Date.now() });
    const out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/' + name, { headers: { 'x-goog-api-key': key.key } }, base, { signal: s });
      if (r && r.done) {
        const resp = r.response || {};
        const sample = ((resp.generateVideoResponse || {}).generatedSamples || resp.predictions || [])[0] || {};
        return { done: true, value: (sample.video && sample.video.uri) || sample.videoUri || sample.uri };
      }
      return {};
    }, signal, onStatus, 'the video');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no video link');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'byteplus') {
    const sub = await jfetch(base + '/contents/generations/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: safeModelId(model), content: [{ type: 'text', text: prompt }] })
    }, base, { signal });
    const id = safeTaskId(sub && sub.id);
    setMediaJob({ convId, keyId: key.id, provider: 'byteplus', model, kind, taskId: id, origin: originOf(base), startedAt: Date.now() });
    const out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/contents/generations/tasks/' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      if (r && r.status === 'succeeded') return { done: true, value: r.content && r.content.video_url };
      if (r && r.status === 'failed') return { failed: (r.error && (r.error.message || r.error)) || 'with an error' };
      return {};
    }, signal, onStatus, 'the video');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no video link');
    onDelta(String(out));
    return;
  }

  throw new Error('This provider needs a model id typed by hand before it can generate');
}

async function resumeJob(conv, replyMsg) {
  const job = state.mediaJob;
  if (!job || !state.active || job.convId !== state.active.convId) return false;
  const key = keyById(job.keyId);
  if (!key) { setMediaJob(null); return false; }
  const base = baseOf(key);
  if (originOf(base) !== job.origin) { setMediaJob(null); throw new Error('The base URL for this key changed, so the old job cannot be collected.'); }
  replyMsg.status = 'resuming the job started at ' + new Date(job.startedAt).toLocaleTimeString();
  renderChat();
  const onStatus = s => { replyMsg.status = s; renderChat(); };
  let out;
  if (job.provider === 'wavespeed') {
    const url = base + '/predictions/' + encodeURIComponent(safeTaskId(job.taskId)) + '/result';
    out = await pollUntil(async s => {
      const r = await getWithRetry(url, { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      const d = (r && r.data) || {};
      if (d.status === 'completed') return { done: true, value: (d.outputs || [])[0] };
      if (['failed', 'cancelled', 'timeout', 'deleted'].includes(d.status)) return { failed: d.status };
      return {};
    }, null, onStatus, 'the task');
  } else if (job.provider === 'gemini') {
    const name = safeModelId(job.taskId);
    out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/' + name, { headers: { 'x-goog-api-key': key.key } }, base, { signal: s });
      if (r && r.done) {
        const resp = r.response || {};
        const sample = ((resp.generateVideoResponse || {}).generatedSamples || resp.predictions || [])[0] || {};
        return { done: true, value: (sample.video && sample.video.uri) || sample.uri };
      }
      return {};
    }, null, onStatus, 'the video');
  } else if (job.provider === 'byteplus') {
    out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/contents/generations/tasks/' + encodeURIComponent(safeTaskId(job.taskId)), { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      if (r && r.status === 'succeeded') return { done: true, value: r.content && r.content.video_url };
      if (r && r.status === 'failed') return { failed: 'failed' };
      return {};
    }, null, onStatus, 'the video');
  } else {
    setMediaJob(null);
    return false;
  }
  setMediaJob(null);
  replyMsg.status = '';
  replyMsg.text = out ? String(out) : 'Finished with no output';
  await save();
  renderChat();
  return true;
}

/* ---------------- rendering ---------------- */

let showAll = {};        // keyId -> bool, for the tile cap
let renderQueued = false;

function scheduleRender(fn) {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; try { fn(); } catch (e) { console.error(e); } });
}

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) { n.textContent = text; n.dir = 'auto'; }
  return n;
}

function renderKeys() {
  const list = $('#keyList');
  list.textContent = '';
  $('#keysEmpty').hidden = state.keys.length > 0;
  $('#tbSub').textContent = state.keys.length ? state.keys.length + ' ' + t('tab.keys').toLowerCase() : '';

  state.keys.forEach(k => {
    const h = hueOf(k.name + k.provider);
    const models = (state.models[k.id] && state.models[k.id].list) || [];
    const status = k.status === 'live' ? models.length + ' ' + t('keys.status.live')
      : k.status === 'loading' ? t('keys.status.loading')
      : k.status === 'error' ? t('keys.status.error') : t('keys.status.none');

    const card = el('div', 'keycard');
    const dot = el('div', 'kc-dot', initials(k.name));
    dot.style.background = 'linear-gradient(135deg,hsl(' + h + ' 78% 63%),hsl(' + ((h + 38) % 360) + ' 72% 47%))';
    const body = el('div', 'kc-body');
    body.appendChild(el('div', 'kc-name', k.name));
    body.appendChild(el('div', 'kc-meta', status + ' \u00b7 ' + shortLabel(k)));
    const edit = el('button', 'kc-act');
    edit.setAttribute('aria-label', t('keys.edit'));
    edit.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z"/></svg>';
    const del = el('button', 'kc-act');
    del.setAttribute('aria-label', t('keys.delete'));
    del.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>';
    card.append(dot, body, edit, del);
    card.addEventListener('click', ev => {
      if (ev.target.closest('button') === edit) { openWizard(k.id); return; }
      if (ev.target.closest('button') === del) { deleteKey(k.id); return; }
      setTab('models');
    });
    list.appendChild(card);
  });
}

function modelTile(keyId, m, keyName) {
  const tile = el('div', 'tile');
  tile.setAttribute('role', 'button');
  tile.setAttribute('tabindex', '0');
  const icon = el('span', 'tile-icon');
  icon.innerHTML = iconSVG(m.id, m.name);
  tile.appendChild(icon);
  tile.appendChild(el('span', 'tile-name', m.name));
  const tags = el('span', 'tile-tags');
  tags.appendChild(el('span', 'tag ' + safeKind(m.kind), safeKind(m.kind)));
  if (keyName && filterKind === 'all' && !$('#modelSearch').value.trim()) tags.appendChild(el('span', 'tag', keyName));
  tile.appendChild(tags);

  const star = el('button', 'tile-star');
  star.setAttribute('aria-pressed', isFav(keyId, m.id) ? 'true' : 'false');
  star.setAttribute('aria-label', t('models.fav'));
  star.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 4l2.5 5.2 5.7.8-4.1 4 1 5.7L12 17l-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/></svg>';
  star.addEventListener('click', ev => { ev.stopPropagation(); toggleFav(keyId, m.id); });
  tile.appendChild(star);

  const open = () => startChat(keyId, m);
  tile.addEventListener('click', ev => { if (ev.target.closest('.tile-star')) return; open(); });
  tile.addEventListener('keydown', ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } });
  return tile;
}

function recentModels() {
  const seen = new Set();
  const out = [];
  sortedConvs().forEach(c => {
    const ref = modelRef(c.keyId, c.modelId);
    if (seen.has(ref)) return;
    if (isFav(c.keyId, c.modelId)) return;
    const key = keyById(c.keyId);
    const entry = key && state.models[c.keyId];
    const found = entry && entry.list.find(m => m.id === c.modelId);
    if (!key || !found) return;
    seen.add(ref);
    out.push({ keyId: c.keyId, model: found, keyName: key.name });
  });
  return out.slice(0, RECENT_COUNT);
}

function favModels() {
  const out = [];
  state.favs.forEach(ref => {
    const at = ref.indexOf('::');
    if (at < 0) return;
    const keyId = ref.slice(0, at), modelId = ref.slice(at + 2);
    const key = keyById(keyId);
    const entry = state.models[keyId];
    const found = entry && entry.list.find(m => m.id === modelId);
    if (!key || !found) return;
    out.push({ keyId, model: found, keyName: key.name });
  });
  return out;
}

function modelMatches(m, q, kind) {
  if (kind !== 'all' && safeKind(m.kind) !== kind) return false;
  if (!q) return true;
  return m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q);
}

function renderModels() {
  const wrap = $('#modelGroups');
  const q = ($('#modelSearch').value || '').trim().toLowerCase();
  const frag = document.createDocumentFragment();
  let total = 0;
  let loading = state.keys.some(k => k.status === 'loading');

  const oldBar = $('#modelsLoadBar');
  if (oldBar) oldBar.remove();
  if (loading) {
    const bar = el('div', 'loadbar');
    bar.id = 'modelsLoadBar';
    bar.appendChild(el('i'));
    wrap.parentNode.insertBefore(bar, wrap);
  }

  const grid = items => {
    const g = el('div', 'grid');
    items.forEach(it => g.appendChild(modelTile(it.keyId, it.model, it.keyName)));
    return g;
  };

  if (!q) {
    const favs = favModels().filter(it => modelMatches(it.model, q, filterKind));
    if (favs.length) {
      const sec = el('div', 'mgroup');
      sec.appendChild(el('div', 'sec-head', t('models.fav')));
      sec.appendChild(grid(favs));
      frag.appendChild(sec);
      total += favs.length;
    }
    const recents = recentModels().filter(it => modelMatches(it.model, q, filterKind));
    if (recents.length) {
      const sec = el('div', 'mgroup');
      sec.appendChild(el('div', 'sec-head', t('models.recent')));
      sec.appendChild(grid(recents));
      frag.appendChild(sec);
      total += recents.length;
    }
  }

  state.keys.forEach(k => {
    const entry = state.models[k.id] || { list: [] };
    const models = entry.list.filter(m => modelMatches(m, q, filterKind));
    if (q && !models.length) return;
    if (filterKind !== 'all' && !models.length) return;
    total += models.length;

    const group = el('div', 'mgroup');
    const head = el('div', 'mgroup-head');
    const dot = el('span', 'mgroup-dot');
    dot.style.background = 'hsl(' + hueOf(k.name + k.provider) + ' 75% 60%)';
    head.appendChild(dot);
    head.appendChild(el('span', 'mgroup-name', k.name));
    head.appendChild(el('span', 'mgroup-count', models.length ? String(models.length) : ''));
    const addBtn = el('button', 'mgroup-add', '+');
    addBtn.setAttribute('aria-label', t('models.addManual'));
    addBtn.addEventListener('click', () => addManualModel(k.id));
    head.appendChild(addBtn);
    group.appendChild(head);

    if (!models.length && k.status === 'loading') {
      const p = el('div', 'mgroup-err');
      p.innerHTML = '<span class="spin"></span> ' + esc(t('models.loading'));
      group.appendChild(p);
      frag.appendChild(group);
      return;
    }
    if (!models.length && k.status === 'error') {
      const errBox = el('div', 'mgroup-err');
      errBox.appendChild(el('div', null, k.error || t('models.noModels')));
      if (k.hint === 'relay') {
        const b = el('button', 'hint-btn', t('models.useRelay'));
        b.style.marginTop = '8px';
        b.addEventListener('click', openRelaySheet);
        errBox.appendChild(b);
      }
      group.appendChild(errBox);
    }

    if (models.length) {
      const cap = showAll[k.id] ? models.length : Math.min(models.length, TILES_PER_GROUP);
      const g = el('div', 'grid');
      for (let i = 0; i < cap; i++) g.appendChild(modelTile(k.id, models[i], null));
      if (models.length > cap) {
        const more = el('button', 'tile tile-add');
        more.appendChild(el('span', 'tile-name', 'Show ' + (models.length - cap) + ' more'));
        more.addEventListener('click', () => { showAll[k.id] = true; renderModels(); });
        g.appendChild(more);
      }
      if (!q && filterKind === 'all') {
        const add = el('button', 'tile tile-add');
        add.innerHTML = '<span class="tile-icon tile-icon-add"><svg viewBox="0 0 44 44"><path d="M22 14v16M14 22h16"/></svg></span>';
        add.appendChild(el('span', 'tile-name', t('models.addManual')));
        const tg = el('span', 'tile-tags');
        tg.appendChild(el('span', 'tag', 'fallback'));
        add.appendChild(tg);
        add.addEventListener('click', () => addManualModel(k.id));
        g.appendChild(add);
      }
      group.appendChild(g);
    }
    frag.appendChild(group);
  });

  wrap.textContent = '';
  wrap.appendChild(frag);

  const nothing = total === 0;
  $('#modelsEmpty').hidden = !nothing;
  const title = $('#modelsEmptyTitle');
  const text = $('#modelsEmptyText');
  const btn = $('#modelsEmptyBtn');
  if (nothing) {
    if (q) {
      title.textContent = t('models.empty.search');
      text.textContent = '';
      btn.hidden = true;
    } else if (!state.keys.length) {
      title.textContent = t('models.empty.title');
      text.textContent = t('models.empty.text');
      btn.hidden = false;
      btn.textContent = t('models.addFirst');
      btn.onclick = () => openWizard(null);
    } else if (filterKind !== 'all') {
      title.textContent = t('models.empty.search');
      text.textContent = '';
      btn.hidden = true;
    } else {
      title.textContent = t('models.empty.title');
      text.textContent = t('models.loading');
      btn.hidden = true;
    }
  }
}

function chatRow(conv) {
  const row = el('div', 'chat-row');
  if (state.active && state.active.convId === conv.id) row.classList.add('current');
  const icon = el('div', 'cr-icon');
  icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"/></svg>';
  const body = el('div', 'cr-body');
  body.appendChild(el('div', 'cr-title', convTitle(conv)));
  const when = new Date(conv.ts || conv.created || Date.now());
  const meta = (conv.modelName || '') + ' \u00b7 ' +
    when.toLocaleTimeString(lang === 'ar' ? 'ar-MA' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  body.appendChild(el('div', 'cr-meta', meta));
  const ren = el('button', 'cr-act');
  ren.setAttribute('aria-label', t('chats.rename'));
  ren.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z"/></svg>';
  ren.addEventListener('click', ev => { ev.stopPropagation(); renameConv(conv.id); });
  row.append(icon, body, ren);
  row.addEventListener('click', () => openConv(conv.id));
  return row;
}

function dayBucket(ts) {
  const d = new Date(ts || 0);
  const now = new Date();
  const startOf = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(now) - startOf(d)) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return 'earlier';
}

function renderChats() {
  const list = $('#chatList');
  const q = ($('#chatSearch').value || '').trim().toLowerCase();
  const all = sortedConvs();
  const shown = all.filter(c => {
    if (!q) return true;
    return convTitle(c).toLowerCase().includes(q) || String(c.modelName || '').toLowerCase().includes(q);
  });
  list.textContent = '';
  const frag = document.createDocumentFragment();
  const groups = { today: [], yesterday: [], earlier: [] };
  shown.forEach(c => groups[dayBucket(c.ts || c.created)].push(c));
  ['today', 'yesterday', 'earlier'].forEach(b => {
    if (!groups[b].length) return;
    const sec = el('div', 'mgroup');
    sec.appendChild(el('div', 'sec-head', t('chats.' + b)));
    groups[b].forEach(c => sec.appendChild(chatRow(c)));
    frag.appendChild(sec);
  });
  list.appendChild(frag);
  $('#chatsEmpty').hidden = shown.length > 0;
  const empty = $('#chatsEmpty');
  if (!shown.length) {
    const title = empty.querySelector('.empty-title');
    const text = empty.querySelector('.empty-text');
    if (q) { title.textContent = t('chats.none'); text.textContent = ''; }
    else { title.textContent = t('chats.empty.title'); text.textContent = t('chats.empty.text'); }
  }
}

function safeAttSrc(a) {
  const u = String(a.dataUrl || '');
  if (a.kind === 'image' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(u)) return u;
  if (a.kind === 'audio' && /^(data:audio\/[a-z0-9.+-]+;base64,|blob:)/.test(u)) return u;
  return '';
}

function bubble(m, convId) {
  const cls = m.role === 'user' ? 'msg user' : m.error ? 'msg err' : 'msg bot';
  const node = el('div', cls);
  node.dataset.mid = m.id || '';

  if (m.error) {
    node.appendChild(el('strong', null, t('chat.failedTitle')));
    node.appendChild(el('div', null, m.text || ''));
  } else {
    node.appendChild(el('div', 'msg-text', m.text || ''));
  }
  (m.atts || []).forEach(a => {
    const wrap = el('span', 'att');
    if (a.kind === 'image') {
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.decoding = 'async';
      const src = safeAttSrc(a);
      if (src) img.src = src;
      img.alt = a.name || 'image';
      wrap.appendChild(img);
    } else if (a.kind === 'audio') {
      const au = document.createElement('audio');
      au.controls = true;
      au.preload = 'none';
      const src = safeAttSrc(a);
      if (src) au.src = src;
      wrap.appendChild(au);
    } else if (a.kind === 'text') {
      wrap.appendChild(el('span', 'fileline', (a.name || 'file') + ' \u00b7 ' + (a.text ? a.text.length : 0) + ' chars'));
    }
    if (wrap.childNodes.length) node.appendChild(wrap);
  });

  if (m.hint === 'relay') {
    const box = el('div', 'hintbox');
    box.appendChild(el('div', 'hint-text', t('chat.relayHint')));
    const b = el('button', 'hint-btn', t('chat.relayBtn'));
    b.addEventListener('click', openRelaySheet);
    box.appendChild(b);
    node.appendChild(box);
  }
  if (m.chip) {
    const chipCls = m.chip === 'offline' ? 'offline' : m.chip === 'failed' ? 'failed' : m.chip === 'stopped' ? 'stopped' : 'sending';
    const chip = el('span', 'msg-chip ' + chipCls, t('chat.chip.' + m.chip));
    node.appendChild(chip);
  }
  if (m.status) node.appendChild(el('div', 'msg-status', m.status));
  if (m.streaming) node.classList.add('caret');
  if (m.retryable && convId) {
    const btn = el('button', 'retry');
    btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4h-4"/></svg>';
    btn.appendChild(el('span', null, t('chat.retry')));
    btn.addEventListener('click', ev => { ev.stopPropagation(); retryReply(convId, m.id); });
    node.appendChild(btn);
  }

  if (m.role === 'assistant' && !m.streaming && m.text) {
    node.addEventListener('click', ev => {
      if (ev.target.closest('a') || ev.target.closest('button')) return;
      if (window.getSelection && String(window.getSelection()).length) return;
      navigator.clipboard.writeText(m.text).then(() => toast(t('common.copied')), () => toast(t('common.copyFail')));
    });
  }
  return node;
}

function renderChatTop() {
  const conv = currentConv();
  if (conv) {
    $('#tbTitle').textContent = convTitle(conv);
    const k = keyById(conv.keyId);
    $('#tbSub').textContent = conv.modelName + (k ? ' \u00b7 ' + k.name : '');
  } else {
    $('#tbTitle').textContent = t('tab.chat');
    $('#tbSub').textContent = '';
  }
}

function renderChat() {
  const box = $('#messages');
  const conv = currentConv();
  const atBottom = isAtBottom();
  box.textContent = '';
  $('#chatEmpty').hidden = !!(conv && conv.messages.length);

  if (state.tab === 'chat') renderChatTop();
  const emptyBtn = $('#chatEmptyBtn');
  const title = $('#chatEmptyTitle');
  const text = $('#chatEmptyText');
  const input = $('#input');

  if (!conv) {
    if (!state.keys.length) {
      title.textContent = t('chat.empty.addKey');
      text.textContent = t('chat.empty.addKeyText');
      emptyBtn.textContent = t('chat.empty.addKey');
      emptyBtn.onclick = () => openWizard(null);
    } else {
      title.textContent = t('chat.empty.pick');
      text.textContent = t('chat.empty.pickText');
      emptyBtn.textContent = t('chat.empty.pick');
      emptyBtn.onclick = () => setTab('models');
    }
    emptyBtn.hidden = false;
    input.placeholder = t('chat.ph');
    return;
  }
  emptyBtn.hidden = true;
  const isMedia = conv.kind === 'video' || conv.kind === 'image';
  title.textContent = isMedia ? t('chat.empty.media') : t('chat.empty.say');
  text.textContent = isMedia ? t('chat.empty.mediaText') : t('chat.empty.sayText');
  input.placeholder = isMedia ? t('chat.ph.' + conv.kind) : t('chat.ph');

  const frag = document.createDocumentFragment();
  conv.messages.forEach(m => frag.appendChild(bubble(m, conv.id)));
  box.appendChild(frag);
  if (atBottom) scrollChat();
}

function updateBubble(m) {
  const conv = currentConv();
  const old = document.querySelector('.msg[data-mid="' + m.id + '"]');
  if (!old) { renderChat(); return; }
  const atBottom = isAtBottom();
  const fresh = bubble(m, conv ? conv.id : null);
  old.replaceWith(fresh);
  if (atBottom) scrollChat();
}

function isAtBottom() {
  const sc = $('#chatScroll');
  return sc.scrollHeight - sc.scrollTop - sc.clientHeight < 90;
}

function scrollChat() {
  const sc = $('#chatScroll');
  requestAnimationFrame(() => { sc.scrollTop = sc.scrollHeight; });
}

/* ---------------- navigation ---------------- */

const TABS = ['keys', 'models', 'chats', 'chat'];

function setTab(tab) {
  state.tab = tab;
  TABS.forEach(x => { $('#screen-' + x).hidden = x !== tab; });
  $$('.tab').forEach(b => b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'));
  const conv = currentConv();
  $('#backBtn').hidden = tab !== 'chat' || !conv;
  $('#refreshBtn').hidden = tab !== 'models';
  $('#chatNewBtn').hidden = tab !== 'chat' || !conv;
  if (tab === 'keys') { $('#tbTitle').textContent = 'API'; $('#tbSub').textContent = state.keys.length ? state.keys.length + ' ' + t('tab.keys').toLowerCase() : ''; }
  if (tab === 'models') { $('#tbTitle').textContent = t('tab.models'); $('#tbSub').textContent = ''; renderModels(); }
  if (tab === 'chats') { $('#tbTitle').textContent = t('tab.chats'); $('#tbSub').textContent = ''; renderChats(); }
  if (tab === 'chat') { renderChat(); renderChatTop(); }
  window.scrollTo(0, 0);
  save();
}

/* ---------------- guided key setup ---------------- */

let wiz = { editId: null, step: 'A', provider: 'openai', base: '', relayOn: false, relay: '', name: '', key: '', result: null, savedKeyId: null };

function wizOrder() { return ['A', 'B', 'C', 'D']; }

function stepLabel() {
  const order = wizOrder();
  const at = order.indexOf(wiz.step);
  if (at < 0) return '';
  return t('wiz.step') + ' ' + (at + 1) + '/' + order.length;
}

function openWizard(keyId) {
  const k = keyId ? keyById(keyId) : null;
  wiz = {
    editId: keyId || null,
    step: 'A',
    provider: k ? k.provider : 'openai',
    base: k ? k.base : PROVIDERS[k ? k.provider : 'openai'].base,
    relayOn: !!state.relay,
    relay: state.relay || '',
    name: k ? k.name : '',
    key: k ? k.key : '',
    result: null,
    savedKeyId: null
  };
  $('#wiz').hidden = false;
  document.body.style.overflow = 'hidden';
  renderWizard();
}

function closeWizard() {
  $('#wiz').hidden = true;
  document.body.style.overflow = '';
  wiz.result = null;
  renderKeys();
  renderModels();
}

function renderProvGrid() {
  const grid = $('#provGrid');
  grid.textContent = '';
  Object.keys(PROVIDERS).forEach(id => {
    const p = PROVIDERS[id];
    const b = el('button', 'prov');
    b.setAttribute('aria-pressed', wiz.provider === id ? 'true' : 'false');
    b.appendChild(el('span', 'prov-name', p.short || p.label));
    b.appendChild(el('span', 'prov-host', p.base ? originOf(p.base).replace(/^https?:\/\//, '') : t('wiz.key.namePh')));
    b.addEventListener('click', () => {
      wiz.provider = id;
      wiz.base = p.base || '';
      renderProvGrid();
      updateDest();
    });
    grid.appendChild(b);
  });
}

function updateDest() {
  const box = $('#destBox');
  box.textContent = '';
  let info;
  try { info = validateBase(wiz.base || (PROVIDERS[wiz.provider] && PROVIDERS[wiz.provider].base), wiz.provider); }
  catch (e) {
    box.className = 'dest bad';
    box.textContent = e.message;
    return;
  }
  box.className = 'dest' + (info.warnings.length ? ' warn' : '');
  box.appendChild(el('div', 'dest-label', t('wiz.review.where')));
  const line = el('div', 'dest-host');
  const strong = el('strong', null, info.host);
  strong.dir = 'ltr';
  line.appendChild(strong);
  box.appendChild(line);
  if (wiz.relayOn) {
    let relayHost = wiz.relay;
    try { relayHost = validateRelay(wiz.relay).host; } catch (e) {}
    box.appendChild(el('div', 'dest-warn', t('wiz.review.relayOn') + (relayHost && relayHost !== wiz.relay ? ' (' + relayHost + ')' : '') + '. ' + t('wiz.relay.note')));
  }
  info.warnings.forEach(w => box.appendChild(el('div', 'dest-warn', w)));
}

function syncRelayToggle() {
  const sw = $('#relayToggle');
  sw.setAttribute('aria-checked', wiz.relayOn ? 'true' : 'false');
  $('#relayBlock').hidden = !wiz.relayOn;
}

function renderWizard() {
  ['A', 'B', 'C', 'D', 'E'].forEach(s => { $('#wiz' + s).hidden = s !== wiz.step; });
  $('#wizTitle').textContent = wiz.editId ? t('wiz.edit.title') : t('wiz.add.title');
  $('#wizStep').textContent = stepLabel();
  $('#wizBack').hidden = wiz.step === 'A' || wiz.step === 'E';
  $('#wizFoot').hidden = wiz.step === 'E';
  $('#wizNext').textContent = wiz.step === 'D' ? t('wiz.review.save') : t('common.next');

  if (wiz.step === 'A') renderProvGrid();

  if (wiz.step === 'B') {
    $('#fBase').value = wiz.base;
    const pv = PROVIDERS[wiz.provider];
    $('#providerHint').textContent = pv ? (lang === 'ar' && pv.hintAr ? pv.hintAr : pv.hint) : '';
    $('#fRelay').value = wiz.relay;
    syncRelayToggle();
    updateDest();
  }

  if (wiz.step === 'C') {
    $('#fName').value = wiz.name;
    $('#fKey').value = wiz.key;
    $('#fKey').type = 'password';
    $('#revealBtn').textContent = t('common.show');
    let host = '';
    try { host = validateBase(wiz.base, wiz.provider).host; } catch (e) {}
    $('#keyNote').textContent = t('wiz.key.note') + (host ? ' (' + host + ')' : '');
  }

  if (wiz.step === 'D') renderReview();
  if (wiz.step === 'E') renderResult();
}

function renderReview() {
  const box = $('#reviewBox');
  box.textContent = '';
  let info = null;
  try { info = validateBase(wiz.base, wiz.provider); } catch (e) {}
  const rows = [
    [t('wiz.review.name'), wiz.name || '\u2014', false],
    [t('wiz.review.provider'), (PROVIDERS[wiz.provider] && PROVIDERS[wiz.provider].label) || wiz.provider, false],
    [t('wiz.review.where'), info ? info.host : (wiz.base || '\u2014'), true],
    [t('wiz.review.relay'), wiz.relayOn ? (t('wiz.review.relayOn') + ' (' + (wiz.relay || '') + ')') : t('wiz.review.relayOff'), true]
  ];
  rows.forEach(r => {
    const row = el('div', 'rev-row');
    row.appendChild(el('div', 'rev-k', r[0]));
    row.appendChild(el('div', 'rev-v' + (r[2] ? ' mono' : ''), r[1]));
    box.appendChild(row);
  });
  if (info) info.warnings.forEach(w => box.appendChild(el('div', 'rev-warn', w)));
  if (wiz.relayOn) box.appendChild(el('div', 'rev-warn', t('wiz.relay.note')));
}

function diagnose(r) {
  if (r.status === 401 || r.status === 403) return { key: 'wiz.err.key', fix: 'key' };
  if (r.corsHint) return { key: 'wiz.err.relay', fix: 'relay' };
  const m = String(r.message || '').toLowerCase();
  if (/401|403|unauthor|invalid.*(key|token)|api[ _-]?key|forbidden|authenticat/.test(m)) return { key: 'wiz.err.key', fix: 'key' };
  if (r.network || /could not reach|timed out|network|fetch/.test(m)) return { key: 'wiz.err.net', fix: 'relay' };
  if (/400|404|address|not a full|https|url/.test(m)) return { key: 'wiz.err.address', fix: 'address' };
  return { key: 'wiz.err.other', fix: null };
}

function renderResult() {
  const box = $('#resultBox');
  box.textContent = '';
  const r = wiz.result;

  if (!r) {
    const icon = el('div', 'result-icon load');
    icon.innerHTML = '<span class="spin"></span>';
    box.appendChild(icon);
    box.appendChild(el('h2', null, t('wiz.connecting')));
    box.appendChild(el('p', null, (wiz.base ? originOf(wiz.base).replace(/^https?:\/\//, '') : '')));
    return;
  }

  if (r.ok) {
    const icon = el('div', 'result-icon ok');
    icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>';
    box.appendChild(icon);
    box.appendChild(el('h2', null, r.count === 1 ? t('wiz.connectedOne') : r.count === 0 ? t('wiz.connectedNone') : tf('wiz.connected', r.count)));
    box.appendChild(el('p', null, wiz.name || ''));
    const actions = el('div', 'result-actions');
    const go = el('button', 'btn primary', t('wiz.seeModels'));
    go.addEventListener('click', () => { closeWizard(); setTab('models'); });
    const done = el('button', 'btn ghost', t('common.close'));
    done.style.flex = '1';
    done.addEventListener('click', closeWizard);
    actions.append(go, done);
    box.appendChild(actions);
    return;
  }

  const d = diagnose(r);
  const icon = el('div', 'result-icon bad');
  icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 8v6M12 17.5v.5"/><circle cx="12" cy="12" r="9"/></svg>';
  box.appendChild(icon);
  box.appendChild(el('h2', null, t('keys.status.error')));
  box.appendChild(el('p', null, t(d.key)));
  const err = el('div', 'err-text', r.message || '');
  box.appendChild(err);

  const actions = el('div', 'result-actions');
  const again = el('button', 'btn primary', t('wiz.retry'));
  again.addEventListener('click', () => connectKey());
  actions.appendChild(again);
  if (d.fix === 'relay') {
    const fix = el('button', 'btn ghost', t('wiz.fixRelay'));
    fix.style.flex = '1';
    fix.addEventListener('click', () => { wiz.relayOn = true; wiz.step = 'B'; renderWizard(); });
    actions.appendChild(fix);
  } else if (d.fix === 'key') {
    const fix = el('button', 'btn ghost', t('wiz.fixKey'));
    fix.style.flex = '1';
    fix.addEventListener('click', () => { wiz.step = 'C'; renderWizard(); });
    actions.appendChild(fix);
  } else if (d.fix === 'address') {
    const fix = el('button', 'btn ghost', t('wiz.fixAddress'));
    fix.style.flex = '1';
    fix.addEventListener('click', () => { wiz.step = 'B'; renderWizard(); });
    actions.appendChild(fix);
  }
  const close = el('button', 'btn ghost', t('common.close'));
  close.style.flex = '1';
  close.addEventListener('click', closeWizard);
  actions.appendChild(close);
  box.appendChild(actions);
}

function wizStepNext() {
  if (wiz.step === 'A') {
    wiz.step = 'B';
    renderWizard();
    setTimeout(() => { const f = $('#fBase'); if (f) f.focus(); }, 60);
    return;
  }
  if (wiz.step === 'B') {
    try { validateBase(wiz.base, wiz.provider); } catch (e) { toast(e.message, 5000); return; }
    if (wiz.relayOn) {
      try { validateRelay(wiz.relay); } catch (e) { toast(e.message, 5000); return; }
    }
    wiz.step = 'C';
    renderWizard();
    setTimeout(() => { const f = wiz.name ? $('#fKey') : $('#fName'); if (f) f.focus(); }, 60);
    return;
  }
  if (wiz.step === 'C') {
    if (!wiz.name.trim()) { toast(t('wiz.nameRequired')); return; }
    if (!wiz.key.trim()) { toast(t('wiz.keyRequired')); return; }
    wiz.step = 'D';
    renderWizard();
    return;
  }
  if (wiz.step === 'D') { connectKey(); }
}

function wizStepBack() {
  const order = wizOrder();
  const at = order.indexOf(wiz.step);
  if (at <= 0) return;
  wiz.step = order[at - 1];
  renderWizard();
}

async function connectKey() {
  let info;
  try { info = validateBase(wiz.base, wiz.provider); } catch (e) { toast(e.message, 5000); wiz.step = 'B'; renderWizard(); return; }
  if (wiz.relayOn) {
    try { state.relay = validateRelay(wiz.relay).url; } catch (e) { toast(e.message, 5000); wiz.step = 'B'; renderWizard(); return; }
  }

  let k;
  if (wiz.editId) {
    k = keyById(wiz.editId);
    if (!k) { closeWizard(); return; }
    const originChanged = originOf(k.base) !== info.origin;
    Object.assign(k, { name: wiz.name.trim(), provider: wiz.provider, base: info.url, key: wiz.key.trim(), status: '' });
    if (originChanged) toast(t('chat.originChanged'), 4600);
  } else {
    k = { id: uid(), name: wiz.name.trim(), provider: wiz.provider, base: info.url, key: wiz.key.trim(), ts: Date.now(), status: '' };
    state.keys.push(k);
  }
  wiz.savedKeyId = k.id;
  await saveNow();
  renderKeys();
  wiz.step = 'E';
  wiz.result = null;
  renderWizard();
  const res = await loadModels(k, true);
  wiz.result = res;
  if ($('#wiz').hidden) return;
  renderWizard();
}

/* ---------------- relay sheet ---------------- */

function openRelaySheet() {
  $('#fRelay2').value = state.relay || '';
  updateRelayDest();
  $('#relayBackdrop').hidden = false;
  $('#relaySheet').hidden = false;
  setTimeout(() => $('#fRelay2').focus(), 60);
}

function closeRelaySheet() {
  $('#relayBackdrop').hidden = true;
  $('#relaySheet').hidden = true;
}

function updateRelayDest() {
  const box = $('#relayDest');
  box.textContent = '';
  const raw = $('#fRelay2').value.trim();
  if (!raw) { box.className = 'dest'; return; }
  try {
    const r = validateRelay(raw);
    box.className = 'dest';
    box.appendChild(el('div', 'dest-label', t('wiz.relay.label')));
    const line = el('div', 'dest-host');
    const strong = el('strong', null, r.host);
    strong.dir = 'ltr';
    line.appendChild(strong);
    box.appendChild(line);
    box.appendChild(el('div', 'dest-warn', t('wiz.relay.note')));
  } catch (e) {
    box.className = 'dest bad';
    box.textContent = e.message;
  }
}

async function saveRelay(off) {
  if (off) {
    state.relay = '';
    await saveNow();
    closeRelaySheet();
    renderKeys();
    renderHeroText();
    toast(t('relay.offMsg'));
    return;
  }
  const raw = $('#fRelay2').value.trim();
  if (!raw) { toast(t('relay.paste')); return; }
  let r;
  try { r = validateRelay(raw); } catch (e) { toast(e.message, 5000); return; }
  state.relay = r.url;
  await saveNow();
  closeRelaySheet();
  renderKeys();
  renderHeroText();
  toast(t('relay.on') + r.host);
}

/* ---------------- keys: delete, manual model ---------------- */

async function deleteKey(id) {
  const k = keyById(id);
  if (!k) return;
  if (!confirm(t('keys.deleteAsk'))) return;
  state.keys = state.keys.filter(x => x.id !== id);
  delete state.models[id];
  Object.keys(state.chats).forEach(cid => { if (state.chats[cid].keyId === id) delete state.chats[cid]; });
  if (state.active && !state.chats[state.active.convId]) state.active = null;
  if (state.mediaJob && state.mediaJob.keyId === id) state.mediaJob = null;
  state.favs = state.favs.filter(ref => ref.indexOf(id + '::') !== 0);
  await saveNow();
  renderKeys();
  renderModels();
  renderChats();
  renderChat();
  toast(t('keys.deleted'));
}

function addManualModel(keyId) {
  const id = prompt(t('models.manualPrompt'));
  if (!id || !id.trim()) return;
  let name = id.trim(), kind = '';
  const m = name.match(/^(.*):(chat|image|video|audio)$/i);
  if (m) { name = m[1]; kind = m[2].toLowerCase(); }
  if (name.length > 200) { toast(t('models.manualLong')); return; }
  const entry = state.models[keyId] || (state.models[keyId] = { ts: Date.now(), list: [] });
  if (entry.list.some(x => x.id === name)) { toast(t('models.manualExists')); return; }
  entry.list.push({ id: name, name, kind: safeKind(kind || guessKind(name)) });
  const k = keyById(keyId);
  if (k) { k.status = 'live'; k.count = entry.list.length; }
  save();
  renderKeys();
  renderModels();
}

/* ---------------- conversations: open, new, rename ---------------- */

function newConv(keyId, model) {
  const key = keyById(keyId);
  if (!key) return null;
  const conv = {
    id: uid(), keyId, modelId: model.id, modelName: model.name, kind: safeKind(model.kind),
    origin: originOf(key.base), provider: key.provider, title: '', messages: [], draft: '',
    created: Date.now(), ts: Date.now()
  };
  state.chats[conv.id] = conv;
  return conv;
}

function startChat(keyId, model) {
  const key = keyById(keyId);
  if (!key) return;
  const reuse = sortedConvs().find(c => c.keyId === keyId && c.modelId === model.id && !c.messages.length);
  const conv = reuse || newConv(keyId, model);
  if (conv) openConv(conv.id);
}

function openConv(id) {
  const conv = convById(id);
  if (!conv) return;
  state.active = { convId: id };
  save();
  setTab('chat');
  const input = $('#input');
  input.value = conv.draft || '';
  autoGrow(input);
  pendingAtts = [];
  renderAttachStrip();
  renderChat();
  renderChatTop();
  $('#backBtn').hidden = false;
  $('#chatNewBtn').hidden = false;
}

function newChatFromCurrent() {
  const conv = currentConv();
  if (!conv) { setTab('models'); return; }
  startChat(conv.keyId, { id: conv.modelId, name: conv.modelName, kind: conv.kind });
}

function renameConv(id) {
  const conv = convById(id);
  if (!conv) return;
  const next = prompt(t('chats.renamePrompt'), convTitle(conv));
  if (next == null) return;
  conv.title = clipTitle(next) || '';
  save();
  renderChats();
  renderChatTop();
  if (next.trim()) toast(t('chats.renamed'));
}

/* ---------------- send ---------------- */

function implFor(key, conv) {
  const kind = conv.kind || 'chat';
  if ((kind === 'video' || kind === 'image') && ['wavespeed', 'runware', 'gemini', 'byteplus'].includes(key.provider)) return chatTask;
  return PROVIDERS[key.provider].chat;
}

async function send() {
  const conv = currentConv();
  if (!conv) { toast(t('chat.pickModel')); return; }
  if (controller) return;
  const input = $('#input');
  const text = input.value.trim();
  if (!text && !pendingAtts.length) return;

  const key = keyById(conv.keyId);
  if (!key) { toast(t('chat.keyGone')); return; }
  if (originOf(key.base) !== conv.origin) { toast(t('chat.originChanged'), 6000); return; }

  const userMsg = { id: uid(), role: 'user', text, atts: pendingAtts.slice(), ts: Date.now() };
  conv.messages.push(userMsg);
  const history = conv.messages.map(m => ({ role: m.role, text: m.text, atts: m.atts }));
  const reply = { id: uid(), role: 'assistant', text: '', status: '', ts: Date.now(), streaming: true, chip: 'sending' };
  conv.messages.push(reply);
  pendingAtts = [];
  conv.draft = '';
  conv.ts = Date.now();
  input.value = '';
  autoGrow(input);
  renderAttachStrip();
  renderChat();
  await save();

  if (navigator.onLine === false) {
    reply.streaming = false;
    reply.chip = 'offline';
    reply.error = true;
    reply.retryable = true;
    reply.text = t('chat.offlineNow');
    conv.draft = text;
    input.value = text;
    autoGrow(input);
    await saveNow();
    renderChat();
    return;
  }

  controller = new AbortController();
  const signal = controller.signal;
  $('#sendBtn').hidden = true;
  $('#stopBtn').hidden = false;

  let firstByte = false;
  let dirty = false;
  const flush = () => {
    if (!dirty) return;
    dirty = false;
    updateBubble(reply);
  };
  const persistTimer = setInterval(() => { if (dirty) { dirty = false; save(); updateBubble(reply); } }, 700);

  const onDelta = d => {
    if (!firstByte) { firstByte = true; reply.status = ''; reply.chip = null; }
    reply.text += d;
    dirty = true;
    const node = document.querySelector('.msg[data-mid="' + reply.id + '"]');
    if (node) {
      const tEl = node.querySelector('.msg-text');
      if (tEl) tEl.textContent = reply.text; else updateBubble(reply);
      if (isAtBottom()) scrollChat();
    } else updateBubble(reply);
  };
  const onStatus = s => { reply.status = s; updateBubble(reply); };

  try {
    const impl = implFor(key, conv);
    await impl(key, conv.modelId, history, onDelta, signal, onStatus, conv.kind);
    reply.streaming = false;
    reply.status = '';
    reply.chip = null;
    if (!reply.text) {
      reply.error = true;
      reply.retryable = true;
      reply.chip = 'failed';
      reply.text = t('chat.noText');
    }
  } catch (e) {
    reply.streaming = false;
    reply.status = '';
    if (e.name === 'AbortError') {
      reply.chip = 'stopped';
      if (!reply.text) reply.text = t('chat.stopped');
    } else {
      const offline = !!(e.network || e.name === 'TypeError' || navigator.onLine === false);
      reply.error = true;
      reply.chip = offline ? 'offline' : 'failed';
      reply.retryable = true;
      reply.text = (e.message || String(e)) + '\n\n' + t('chat.nothingResent');
      if (e.corsHint) reply.hint = 'relay';
      if (!firstByte) {
        conv.draft = text;
        input.value = text;
        autoGrow(input);
      }
    }
  }
  clearInterval(persistTimer);
  flush();
  controller = null;
  $('#sendBtn').hidden = false;
  $('#stopBtn').hidden = true;
  conv.ts = Date.now();
  await saveNow();
  renderChat();
  renderChats();
}

function stop() { if (controller) controller.abort(); }

async function retryReply(convId, replyId) {
  const conv = state.chats[convId];
  if (!conv || controller) return;
  const idx = conv.messages.findIndex(m => m.id === replyId);
  if (idx < 1) return;
  const userMsg = conv.messages[idx - 1];
  if (!userMsg || userMsg.role !== 'user') return;
  const text = userMsg.text;
  const atts = (userMsg.atts || []).slice();
  conv.messages.splice(idx - 1, 2);
  conv.draft = text;
  pendingAtts = atts;
  renderAttachStrip();
  const input = $('#input');
  input.value = text;
  autoGrow(input);
  if (!state.active || state.active.convId !== convId) openConv(convId);
  else renderChat();
  await send();
}

/* ---------------- attachments ---------------- */

function renderAttachStrip() {
  const strip = $('#attachStrip');
  strip.textContent = '';
  strip.hidden = pendingAtts.length === 0;
  pendingAtts.forEach((a, i) => {
    const chip = el('span', 'chip');
    if (a.kind === 'image' && safeAttSrc(a)) {
      const img = document.createElement('img');
      img.src = safeAttSrc(a);
      img.alt = '';
      chip.appendChild(img);
    }
    chip.appendChild(el('span', null, a.name || a.kind));
    const x = el('button', null, '\u00d7');
    x.setAttribute('aria-label', 'Remove');
    x.addEventListener('click', () => { pendingAtts.splice(i, 1); renderAttachStrip(); });
    chip.appendChild(x);
    strip.appendChild(chip);
  });
}

function downscale(file) {
  return new Promise(resolve => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const scale = Math.min(1, 900 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const dataUrl = c.toDataURL('image/jpeg', 0.72);
      resolve({ dataUrl, b64: dataUrl.split(',')[1], mime: 'image/jpeg' });
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

async function handleFile(file) {
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) { toast('That file is over 8 MB'); return; }
  if (file.type.startsWith('image/')) {
    const small = await downscale(file);
    if (!small) { toast('Could not read that image'); return; }
    pendingAtts.push({ kind: 'image', name: file.name.slice(0, 80), mime: small.mime, dataUrl: small.dataUrl, b64: small.b64 });
    renderAttachStrip();
    return;
  }
  const text = await file.text();
  pendingAtts.push({ kind: 'text', name: file.name.slice(0, 80), text: text.slice(0, 20000) });
  renderAttachStrip();
  if (text.length > 20000) toast('File trimmed to 20,000 characters');
}

async function startRec() {
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast('This browser cannot record audio'); return; }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recChunks = [];
    const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    recorder.ondataavailable = e => { if (e.data.size) recChunks.push(e.data); };
    recorder.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      const blob = new Blob(recChunks, { type: recorder.mimeType || 'audio/webm' });
      if (blob.size > 6 * 1024 * 1024) { toast('That recording is too large'); return; }
      const dataUrl = await blobToDataUrl(blob);
      pendingAtts.push({ kind: 'audio', name: 'voice note', mime: blob.type, dataUrl, b64: dataUrl.split(',')[1] });
      renderAttachStrip();
    };
    recorder.start();
    recStart = Date.now();
    $('#recStrip').hidden = false;
    $('#micBtn').classList.add('rec');
    recTimer = setInterval(() => {
      const s = Math.floor((Date.now() - recStart) / 1000);
      $('#recTime').textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      if (s >= 60) stopRec();
    }, 500);
  } catch (e) { toast('Microphone blocked'); }
}

function stopRec() {
  if (!recorder) return;
  clearInterval(recTimer);
  $('#recStrip').hidden = true;
  $('#micBtn').classList.remove('rec');
  if (recorder.state !== 'inactive') recorder.stop();
  recorder = null;
}

function cancelRec() {
  if (!recorder) return;
  clearInterval(recTimer);
  recorder.onstop = null;
  if (recorder.state !== 'inactive') recorder.stop();
  if (recorder.stream) recorder.stream.getTracks().forEach(t => t.stop());
  recorder = null;
  $('#recStrip').hidden = true;
  $('#micBtn').classList.remove('rec');
}

function blobToDataUrl(blob) {
  return new Promise(res => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.readAsDataURL(blob);
  });
}

function autoGrow(elm) {
  elm.style.height = 'auto';
  elm.style.height = Math.min(elm.scrollHeight, 132) + 'px';
}

/* ---------------- lock ---------------- */

function renderHeroText() {
  const node = $('#heroText');
  if (!node) return;
  let text = t('keys.hero.text');
  if (state.relay) {
    let host = state.relay;
    try { host = validateRelay(state.relay).host; } catch (e) {}
    text += ' ' + t('wiz.review.relayOn') + ' (' + host + '). ' + t('wiz.relay.note');
  }
  node.textContent = text;
}

function updateMatch() {
  const m = $('#lockMatch');
  if (lockMode !== 'create') { m.hidden = true; return; }
  const p = $('#lockPass').value;
  const c = $('#lockConfirm').value;
  m.hidden = false;
  if (p.length < 8) { m.className = 'lock-match'; m.textContent = t('lock.match.short'); return; }
  if (!c) { m.className = 'lock-match'; m.textContent = ''; return; }
  if (p === c) { m.className = 'lock-match ok'; m.textContent = t('lock.match.ok'); }
  else { m.className = 'lock-match no'; m.textContent = t('lock.match.no'); }
}

function refreshLockText() {
  const mode = lockMode;
  $('#lockTitle').textContent = t(mode === 'create' ? 'lock.title.create' : mode === 'unlock' ? 'lock.title.unlock' : 'lock.title.welcome');
  $('#lockIntro').hidden = mode !== 'welcome';
  $('#lockText').textContent = t(mode === 'create' ? 'lock.text.create' : mode === 'unlock' ? 'lock.text.unlock' : 'lock.text.welcome');
  $('#lockBtn').textContent = t(mode === 'create' ? 'lock.btn.create' : mode === 'unlock' ? 'lock.btn.unlock' : 'lock.btn.continue');
  $('#lockNote').textContent = t('lock.note');
  $('#lockNote').hidden = mode === 'welcome';
  $$('#lockLang button').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === lang ? 'true' : 'false'));
  if (mode === 'create') updateMatch();
}

function showLock(mode, message) {
  lockMode = mode;
  lockMessage = message || '';
  locked = true;
  $('#lockScreen').hidden = false;
  $('#appShell').hidden = true;
  $('#wiz').hidden = true;
  document.body.style.overflow = '';
  $('#lockPass').value = '';
  $('#lockConfirm').value = '';
  $('#lockError').textContent = message || '';
  $('#lockFields').hidden = mode === 'welcome';
  $('#lockConfirm').hidden = mode !== 'create';
  refreshLockText();
  if (mode !== 'welcome') setTimeout(() => $('#lockPass').focus(), 80);
}

function hideLock() {
  locked = false;
  $('#lockScreen').hidden = true;
  $('#appShell').hidden = false;
  bumpIdle();
}

async function doLockAction() {
  if (lockMode === 'welcome') { showLock('create'); return; }
  const pass = $('#lockPass').value;
  const confirmText = $('#lockConfirm').value;
  $('#lockError').textContent = '';
  if (pass.length < 8) { $('#lockError').textContent = t('lock.err.short'); return; }
  if (lockMode === 'create') {
    if (pass !== confirmText) { $('#lockError').textContent = t('lock.err.mismatch'); return; }
    try {
      const made = await newVaultKeys(pass);
      vault = made.vault; dataKey = made.key; dataKeyRaw = made.raw; activePass = pass;
      const legacy = readLegacy();
      state = legacy || { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
      validateState(state);
      locked = false;                       // the first write must not be refused by the lock
      const wrote = await saveNow();
      let stored = null;
      try { stored = await idbGet(DB_KEY); } catch (e) {}
      if (!wrote || !stored) {
        locked = true; dataKey = null;
        try { if (dataKeyRaw) new Uint8Array(dataKeyRaw).fill(0); } catch (e) {}
        dataKeyRaw = null;
        activePass = null;
        $('#lockError').textContent = t('lock.err.storage');
        return;
      }
      if (legacy) { try { localStorage.removeItem(LS_LEGACY); } catch (e) {} }
      hideLock();
      start();
      if (legacy) toast(t('lock.legacyDone'));
    } catch (e) {
      $('#lockError').textContent = 'Could not create the store: ' + (e.message || e);
    }
    return;
  }
  try {
    const rec = await idbGet(DB_KEY);
    if (!rec) { showLock('create'); return; }
    let opened;
    try {
      opened = await decryptState(rec, pass);
    } catch (e) {
      $('#lockError').textContent = t('lock.err.wrong');
      return;
    }
    dataKey = opened.key; dataKeyRaw = opened.raw; vault = opened.vault; activePass = pass;
    try {
      state = validateState(opened.data);
    } catch (e) {
      await quarantine(rec);
      state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
      toast('The stored data could not be read. It was kept aside and the app started empty.', 6000);
    }
    hideLock();
    start();
  } catch (e) {
    $('#lockError').textContent = 'Could not open the store: ' + (e.message || e);
  }
}

function readLegacy() {
  try {
    const raw = localStorage.getItem(LS_LEGACY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || !Array.isArray(obj.keys) || !obj.keys.length) return null;
    return obj;
  } catch (e) { return null; }
}

async function quarantine(rec) {
  try { await idbSet(DB_KEY + '-quarantine-' + Date.now(), rec); } catch (e) {}
}

async function changePassphrase() {
  const next = prompt(t('lock.changeAsk'));
  if (!next) return;
  if (next.length < 8) { toast(t('lock.err.short')); return; }
  if (next !== prompt(t('lock.changeAgain'))) { toast(t('lock.err.mismatch')); return; }
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const kek = await deriveKek(next, salt, KDF_ITER);
    const kekIv = crypto.getRandomValues(new Uint8Array(12));
    const wrappedKey = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: kekIv }, kek, dataKeyRaw);
    vault = { salt, iterations: KDF_ITER, kekIv, wrappedKey };
    activePass = next;
    await saveNow();
    toast(t('lock.changed'));
  } catch (e) { toast(t('lock.saveFail') + (e.message || e)); }
}

function lockNow() {
  locked = true;
  dataKey = null;
  try { if (dataKeyRaw) new Uint8Array(dataKeyRaw).fill(0); } catch (e) {}
  dataKeyRaw = null;
  activePass = null;
  controller = null;
  state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
  if (recorder) cancelRec();
  $('#wiz').hidden = true;
  document.body.style.overflow = '';
  $('#messages').textContent = '';
  $('#modelGroups').textContent = '';
  $('#keyList').textContent = '';
  $('#chatList').textContent = '';
  showLock('unlock');
}

function bumpIdle() {
  clearTimeout(idleTimer);
  if (locked) return;
  idleTimer = setTimeout(() => { lockNow(); }, IDLE_LOCK_MS);
}

function wireLockTimers() {
  ['pointerdown', 'keydown', 'focus'].forEach(ev => window.addEventListener(ev, bumpIdle, { passive: true }));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > HIDDEN_LOCK_MS) lockNow();
  });
}

/* ---------------- storage helpers ---------------- */

function storageReport() {
  const ids = Object.keys(state.chats);
  let bytes = 0;
  try { bytes = new Blob([JSON.stringify(state)]).size; } catch (e) {}
  return { chats: ids.length, keys: state.keys.length, bytes };
}

function pruneOldestChats(howMany) {
  const ids = Object.keys(state.chats)
    .filter(id => !state.active || id !== state.active.convId)
    .sort((a, b) => (state.chats[a].ts || 0) - (state.chats[b].ts || 0));
  const remove = ids.slice(0, howMany);
  remove.forEach(id => delete state.chats[id]);
  return remove.length;
}

async function manageStorage() {
  const r = storageReport();
  const msg = t('storage.report').replace('%k', r.keys).replace('%c', r.chats).replace('%s', Math.round(r.bytes / 1024));
  const answer = prompt(msg);
  if (!answer) return;
  const n = parseInt(answer, 10);
  if (!n || n < 1) { toast(t('storage.bad')); return; }
  const removed = pruneOldestChats(n);
  await saveNow();
  renderChat();
  renderChats();
  toast(tf('storage.deleted', removed));
}

/* ---------------- wiring and boot ---------------- */

function wire() {
  $$('.tab').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#addKeyBtn').addEventListener('click', () => openWizard(null));
  $('#modelsEmptyBtn').addEventListener('click', () => openWizard(null));
  $('#newChatBtn').addEventListener('click', () => setTab('models'));
  $('#chatNewBtn').addEventListener('click', newChatFromCurrent);
  $('#backBtn').addEventListener('click', () => setTab('chats'));
  $('#langBtn').addEventListener('click', () => setLang(lang === 'ar' ? 'en' : 'ar', true));
  $$('#lockLang button').forEach(b => b.addEventListener('click', () => setLang(b.dataset.lang, true)));

  $('#refreshBtn').addEventListener('click', async () => {
    if (!state.keys.length) { toast(t('models.addFirst')); return; }
    toast(t('models.refreshing') + ' (' + state.keys.length + ')');
    for (const k of state.keys) await loadModels(k, true);
    toast(t('models.refreshed'));
  });

  $('#modelSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => scheduleRender(renderModels), 160);
  });
  $$('#modelFilters .fchip').forEach(b => b.addEventListener('click', () => {
    filterKind = b.dataset.kind;
    $$('#modelFilters .fchip').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
    renderModels();
  }));

  $('#chatSearch').addEventListener('input', () => {
    clearTimeout(chatSearchTimer);
    chatSearchTimer = setTimeout(() => scheduleRender(renderChats), 160);
  });

  $('#sendBtn').addEventListener('click', send);
  $('#stopBtn').addEventListener('click', stop);
  $('#chatEmptyBtn').addEventListener('click', () => { if (!state.keys.length) openWizard(null); else setTab('models'); });
  $('#attachBtn').addEventListener('click', () => $('#filePicker').click());
  $('#filePicker').addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
  $('#micBtn').addEventListener('click', () => { recorder ? stopRec() : startRec(); });
  $('#recStop').addEventListener('click', stopRec);
  $('#recCancel').addEventListener('click', cancelRec);
  $('#manageStorage').addEventListener('click', manageStorage);

  $('#relayBtn').addEventListener('click', openRelaySheet);
  $('#relayBackdrop').addEventListener('click', closeRelaySheet);
  $('#relaySave').addEventListener('click', () => saveRelay(false));
  $('#relayClear').addEventListener('click', () => saveRelay(true));
  $('#fRelay2').addEventListener('input', updateRelayDest);

  // guided setup
  $('#wizNext').addEventListener('click', wizStepNext);
  $('#wizBack').addEventListener('click', wizStepBack);
  $('#wizClose').addEventListener('click', closeWizard);
  $('#wizCancel').addEventListener('click', closeWizard);
  $('#fBase').addEventListener('input', () => { wiz.base = $('#fBase').value; updateDest(); });
  $('#fRelay').addEventListener('input', () => { wiz.relay = $('#fRelay').value; updateDest(); });
  $('#fName').addEventListener('input', () => { wiz.name = $('#fName').value; });
  $('#fKey').addEventListener('input', () => { wiz.key = $('#fKey').value; });
  $('#relayToggle').addEventListener('click', () => {
    wiz.relayOn = !wiz.relayOn;
    syncRelayToggle();
    updateDest();
    if (wiz.relayOn && !wiz.relay) wiz.relay = state.relay || '';
    $('#fRelay').value = wiz.relay;
    if (wiz.relayOn) setTimeout(() => $('#fRelay').focus(), 60);
  });
  $('#revealBtn').addEventListener('click', () => {
    const f = $('#fKey');
    f.type = f.type === 'password' ? 'text' : 'password';
    $('#revealBtn').textContent = f.type === 'password' ? t('common.show') : t('common.hide');
  });

  // lock
  $('#lockBtn').addEventListener('click', doLockAction);
  $('#lockPass').addEventListener('keydown', e => { if (e.key === 'Enter') doLockAction(); });
  $('#lockConfirm').addEventListener('keydown', e => { if (e.key === 'Enter') doLockAction(); });
  ['#lockPass', '#lockConfirm'].forEach(s => $(s).addEventListener('input', updateMatch));
  $('#lockBtn2').addEventListener('click', () => {
    if (!confirm(t('lock.ask'))) return;
    lockNow();
  });

  const input = $('#input');
  input.addEventListener('input', () => {
    autoGrow(input);
    const conv = currentConv();
    if (!conv) return;
    conv.draft = input.value;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => save(), 500);
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && window.innerWidth > 620) { e.preventDefault(); send(); }
  });
}

function start() {
  setLang(state.lang || lang, false);
  let conv = currentConv();
  if (!conv) {
    const newest = newestConv();
    if (newest) { state.active = { convId: newest.id }; conv = newest; }

/* ============================================================
   API - one client for every model key you own.
   Static, no framework. Keys are stored encrypted on this
   device only, and sent only as authentication to the address
   configured for that key. Never to us, never to a third party.

   v3: guided key setup, conversations with titles and an
   archive, recoverable failed sends, favourites, Arabic/RTL.
   ============================================================ */

const SCHEMA = 3;
const LS_LEGACY = 'api.v1.state';
const DB_NAME = 'api-app';
const DB_STORE = 'vault';
const DB_KEY = 'state';
const KDF_ITER = 310000;
const IDLE_LOCK_MS = 5 * 60 * 1000;
const HIDDEN_LOCK_MS = 60 * 1000;
const CONNECT_TIMEOUT_MS = 20000;
const IDLE_TIMEOUT_MS = 45000;
const MAX_MODELS_PER_KEY = 2000;
const MAX_JSON_BODY = 8 * 1024 * 1024;
const TILES_PER_GROUP = 60;
const RECENT_COUNT = 6;
const TITLE_MAX = 46;

const KINDS = ['chat', 'image', 'video', 'audio', 'other'];

/* ---------------- providers ---------------- */

const PROVIDERS = {
  openai: {
    label: 'OpenAI-compatible',
    short: 'OpenAI / Groq / DeepSeek',
    base: 'https://api.openai.com/v1',
    hint: 'Any endpoint that speaks /chat/completions and /models: OpenAI, Groq, DeepSeek, xAI, Together, Mistral, OpenRouter, Numes, Agnes, one-api panels. Change the base URL to switch.',
    hintAr: "أي عنوان كيفهم /chat/completions و/models: OpenAI، Groq، DeepSeek، xAI، Together، Mistral، OpenRouter، Numes، Agnes، ولوحات one-api. بدّل العنوان باش تبدل المزوّد.",
    discover: discoverOpenAI,
    chat: chatOpenAI
  },
  gemini: {
    label: 'Google Gemini',
    short: 'Google Gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    hint: 'A key from Google AI Studio. Lists chat, image and video models from the key itself.',
    hintAr: "مفتاح من Google AI Studio. كيجيب موديلات المحادثة والصور والفيديو من المفتاح نفسه.",
    discover: discoverGemini,
    chat: chatGemini
  },
  anthropic: {
    label: 'Anthropic Claude',
    short: 'Anthropic Claude',
    base: 'https://api.anthropic.com',
    hint: 'A Claude API key. Browser calls need the opt-in header, which this app sends for you.',
    hintAr: "مفتاح Claude. المتصفح خاصو هيدر خاص، والتطبيق كيصيفطو بوحدو.",
    discover: discoverAnthropic,
    chat: chatAnthropic
  },
  byteplus: {
    label: 'BytePlus ModelArk',
    short: 'BytePlus',
    base: 'https://ark.ap-southeast.bytepluses.com/api/v3',
    hint: 'BytePlus ModelArk key. One list covers chat, image and video models.',
    hintAr: "مفتاح BytePlus ModelArk. لائحة وحدة فيها المحادثة والصور والفيديو.",
    discover: discoverByteplus,
    chat: chatOpenAI
  },
  wavespeed: {
    label: 'WaveSpeed (image + video)',
    short: 'WaveSpeed',
    base: 'https://api.wavespeed.ai/api/v3',
    hint: 'WaveSpeed key. Lists image and video models with their prices.',
    hintAr: "مفتاح WaveSpeed. لائحة فيها موديلات الصور والفيديو مع الأثمنة.",
    discover: discoverWaveSpeed,
    chat: chatTask
  },
  wavespeed_llm: {
    label: 'WaveSpeed LLM (chat)',
    short: 'WaveSpeed LLM',
    base: 'https://llm.wavespeed.ai/v1',
    hint: 'WaveSpeed language models, OpenAI-compatible.',
    hintAr: "موديلات WaveSpeed للمحادثة، متوافقة مع OpenAI.",
    discover: discoverOpenAI,
    chat: chatOpenAI
  },
  runware: {
    label: 'Runware (image + video)',
    short: 'Runware',
    base: 'https://api.runware.ai/v1',
    hint: 'Runware key. Its catalogue is searched with a POST, not a models list.',
    hintAr: "مفتاح Runware. الكاطالوغ كيتقلب بـ POST، ماشي بلائحة models.",
    discover: discoverRunware,
    chat: chatTask
  },
  custom: {
    label: 'Something else (models by hand)',
    short: 'Something else',
    base: '',
    hint: 'For a provider with no list endpoint: give the https base URL and type the model id yourself.',
    hintAr: "لمزوّد ما عندوش لائحة: حط عنوان https واكتب id الموديل بيدك.",
    discover: discoverNone,
    chat: chatOpenAI
  }
};

const KNOWN_HOSTS = {
  openai: ['api.openai.com', 'api.groq.com', 'api.deepseek.com', 'api.x.ai', 'api.together.xyz', 'api.mistral.ai', 'openrouter.ai', 'api.numes.ai', 'apihub.agnes-ai.com'],
  gemini: ['generativelanguage.googleapis.com'],
  anthropic: ['api.anthropic.com'],
  byteplus: ['ark.ap-southeast.bytepluses.com'],
  wavespeed: ['api.wavespeed.ai'],
  wavespeed_llm: ['llm.wavespeed.ai'],
  runware: ['api.runware.ai']
};

/* ---------------- state ---------------- */

let state = { v: SCHEMA, keys: [], models: {}, chats: {}, active: null, tab: 'keys', relay: '', lang: '', favs: [] };
let dataKey = null;          // non-extractable CryptoKey, memory only
let dataKeyRaw = null;       // Uint8Array, memory only, used to rewrap
let vault = null;            // {salt, iterations, kekIv, wrappedKey}
let saveTimer = null;
let controller = null;
let pendingAtts = [];
let recorder = null, recTimer = null, recStart = 0, recChunks = [];
let locked = true;
let idleTimer = null, hiddenAt = 0;
let searchTimer = null;
let chatSearchTimer = null;
let draftTimer = null;
let mediaJob = null;         // {convId, keyId, model, kind, taskId, provider, startedAt, origin}
let filterKind = 'all';
let lockMode = 'unlock';
let lockMessage = '';
let lang = 'ar';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

/* ---------------- language ---------------- */

const I18N = {
  ar: {
    'tab.keys': 'المفاتيح',
    'tab.models': 'الموديلات',
    'tab.chats': 'المحادثات',
    'tab.chat': 'محادثة',
    'common.back': 'رجوع',
    'common.close': 'سد',
    'common.cancel': 'إلغاء',
    'common.next': 'التالي',
    'common.save': 'سجل',
    'common.show': 'بين',
    'common.hide': 'خبي',
    'common.retry': 'عاود جرب',
    'common.copied': 'تنسخ',
    'common.copyFail': 'ما قدرتش ننسخ',
    'keys.hero.title': 'مفاتيحك',
    'keys.hero.text': 'ألصق مفتاح أي مزوّد، وكل ما كيوصل ليه كيبان فالشاشة الموالية. المفاتيح كتتسجل غير فهاد الجهاز، مشفّرة بكلمة سر، وكتتصيفط غير كمصادقة للعنوان اللي كتحدد لكل مفتاح.',
    'keys.hero.relay': 'الريلاي',
    'keys.hero.storage': 'التخزين',
    'keys.hero.lock': 'اقفل الآن',
    'keys.empty.title': 'ما كاين حتى مفتاح',
    'keys.empty.text': 'زيد أول مفتاح، والموديلات ديالو غادي تتحمل بوحدها.',
    'keys.add': 'زيد مفتاح',
    'keys.status.live': 'موديل',
    'keys.status.loading': 'كيتحملو الموديلات...',
    'keys.status.error': 'ما تحملوش',
    'keys.status.none': 'ما تحملش',
    'keys.edit': 'تعديل',
    'keys.delete': 'حذف',
    'keys.deleted': 'تحذف',
    'keys.deleteAsk': 'نحذف هاد المفتاح والمحادثات ديالو؟ ما تقدرش ترجع.',
    'models.search': 'قلب على موديل',
    'models.refresh': 'حدّث الموديلات',
    'models.filter.all': 'الكل',
    'models.filter.chat': 'محادثة',
    'models.filter.image': 'صور',
    'models.filter.video': 'فيديو',
    'models.fav': 'المفضلة',
    'models.recent': 'الأخيرة',
    'models.empty.title': 'ما كاين حتى شي حاجة هنا',
    'models.empty.text': 'زيد مفتاح، ومن بعد الموديلات كيبانو بوحدهم.',
    'models.empty.search': 'ما كاين حتى موديل كيوافق هاد البحث.',
    'models.loading': 'كنسولو المزوّد شنو كيوصل ليه هاد المفتاح...',
    'models.refreshing': 'كنحدث المفاتيح',
    'models.refreshed': 'تحدثو الموديلات',
    'models.addFirst': 'زيد مفتاح',
    'models.noModels': 'ما رجع حتى موديل',
    'models.useRelay': 'خدم الريلاي',
    'models.addManual': 'زيد موديل بيدك',
    'models.manualPrompt': 'الموديل من عند المزوّد (زيد :image ولا :video فالآخر إلا بغيتي)',
    'models.manualExists': 'هاد الموديل كاين من قبل',
    'models.manualLong': 'الاسم طويل بزاف',
    'models.favOn': 'تزاد فالمفضلة',
    'models.favOff': 'تحيد من المفضلة',
    'chats.new': 'محادثة جديدة',
    'chats.search': 'قلب فالمحادثات',
    'chats.empty.title': 'ما كاين حتى محادثة',
    'chats.empty.text': 'كل محادثة كتبدا كتبان هنا بعنوان، باش ترجع ليها من بعد.',
    'chats.today': 'اليوم',
    'chats.yesterday': 'البارح',
    'chats.earlier': 'قبل',
    'chats.rename': 'بدل العنوان',
    'chats.renamePrompt': 'عنوان المحادثة',
    'chats.renamed': 'تبدل العنوان',
    'chats.none': 'ما كاين حتى محادثة كتوافق هاد البحث.',
    'chat.new': 'محادثة جديدة',
    'chat.ph': 'الرسالة',
    'chat.attach': 'زيد ملف',
    'chat.mic': 'سجل رسالة صوتية',
    'chat.send': 'صيفط',
    'chat.stop': 'وقف',
    'chat.recStop': 'وقف وأرفق',
    'chat.recCancel': 'إلغاء',
    'chat.pickModel': 'ختار موديل أولا',
    'chat.keyGone': 'هاد المفتاح تحذف',
    'chat.originChanged': 'هاد المفتاح ولا كيشير لبلاصة أخرى، هاد المحادثة كتبقى مع العنوان القديم. حل الموديل من جديد باش تبدا محادثة جديدة.',
    'chat.empty.pick': 'ختار موديل',
    'chat.empty.pickText': 'من شاشة الموديلات، ختار موديل وابدا تهضر.',
    'chat.empty.addKey': 'زيد مفتاح',
    'chat.empty.addKeyText': 'ما كاين حتى مفتاح. زيد واحد، ومن بعد الموديلات كيبانو.',
    'chat.empty.say': 'هضر',
    'chat.empty.sayText': 'الرسائل كتتسجل غير فهاد الجهاز. ضغط على الجواب باش تنسخو.',
    'chat.empty.media': 'وصف شنو بغيتي يتصنع',
    'chat.empty.mediaText': 'هاد الموديل كيرجع ملف، ماشي محادثة.',
    'chat.ph.video': 'وصف الفيديو',
    'chat.ph.image': 'وصف التصويرة',
    'chat.chip.sending': 'كيتصيفط...',
    'chat.chip.failed': 'ما مشاش',
    'chat.chip.offline': 'ما كاينش اتصال',
    'chat.chip.stopped': 'توقف',
    'chat.retry': 'عاود جرب',
    'chat.interrupted': 'تقطع الاتصال قبل ما يكمل الجواب. ما تعاود صيفط حتى شي حاجة بوحدها.',
    'chat.offlineNow': 'ما كاينش اتصال. ما تصيفط حتى شي حاجة.',
    'chat.stopped': '(توقف)',
    'chat.noText': 'المزوّد سالا بلا ما يصيفط شي نص. غالبا الموديل ماشي متاح لهاد المفتاح، ولا المزوّد باغي شكل طلب آخر.',
    'chat.failedTitle': 'ما وصلناش للموديل.',
    'chat.nothingResent': 'ما تعاود صيفط حتى شي حاجة بوحدها.',
    'chat.relayHint': 'هاد المزوّد كيرفض الطلبات اللي كتجي من المتصفح مباشرة. الريلاي كيحلها.',
    'chat.relayBtn': 'خدم الريلاي',
    'chat.stoppedMsg': 'توقف',
    'chat.retryHint': 'ولا عندك مشكل فالاتصال، عاود جرب من هنا.',
    'chat.draftKept': 'الرسالة اللي كتبتيها بقات هنا.',
    'chat.untitled': 'محادثة بلا عنوان',
    'chat.messages': 'رسالة',
    'chat.modelGone': 'الموديل اللي كان فهاد المحادثة ما بقاش.',
    'wiz.add.title': 'زيد مفتاح',
    'wiz.edit.title': 'عدّل المفتاح',
    'wiz.provider.title': 'منين جا المفتاح؟',
    'wiz.provider.hint': 'ختار المزوّد. إلا ما لقيتيهش، ختار «شي حاجة أخرى» واكتب العنوان بيدك.',
    'wiz.address.title': 'فين يمشي المفتاح؟',
    'wiz.address.label': 'عنوان المزوّد (Base URL)',
    'wiz.relay.title': 'الريلاي',
    'wiz.relay.hint': 'بعض المزوّدين كيرفضو الطلبات اللي كتجي من المتصفح، ولا كيحجبو عليك إلا كنتي كتخدم بـ VPN. شعل الريلاي وكيدوز عليهم: الطلبات كتخرج من الريلاي ماشي من عندك.',
    'wiz.relay.label': 'عنوان الريلاي',
    'wiz.relay.note': 'منين يكون الريلاي شاعل، المفتاح والرسائل كيدوزو عليه قبل ما يوصلو للمزوّد. راجع الكود ديال الوركر إلا بغيتي تعرف شنو كيدير بالضبط.',
    'wiz.key.title': 'المفتاح',
    'wiz.key.name': 'الاسم',
    'wiz.key.namePh': 'Google، Numes، WaveSpeed...',
    'wiz.key.key': 'مفتاح API',
    'wiz.key.ph': 'لصق المفتاح هنا',
    'wiz.key.note': 'المفتاح كيتسجل مشفّر فهاد الجهاز، وكيتصيفط غير للعنوان اللي فوق.',
    'wiz.review.title': 'قبل ما نسجل',
    'wiz.review.where': 'فين غادي يمشي المفتاح',
    'wiz.review.relayOn': 'كيدوز عبر الريلاي',
    'wiz.review.relayOff': 'مطفي، كيمشي نيشان للمزوّد',
    'wiz.review.name': 'الاسم',
    'wiz.review.provider': 'المزوّد',
    'wiz.review.relay': 'الريلاي',
    'wiz.review.save': 'سجل ووصل',
    'wiz.step': 'خطوة',
    'wiz.connecting': 'كنجرب المفتاح...',
    'wiz.connected': 'توصّل، لقيت %s موديل',
    'wiz.connectedOne': 'توصّل، لقيت موديل واحد',
    'wiz.connectedNone': 'توصّل، ولكن ما لقيت حتى موديل',
    'wiz.seeModels': 'شوف الموديلات',
    'wiz.openChat': 'ابدا محادثة',
    'wiz.retry': 'عاود جرب',
    'wiz.fixRelay': 'شعل الريلاي',
    'wiz.fixAddress': 'صلح العنوان',
    'wiz.fixKey': 'عاود لصق المفتاح',
    'wiz.err.relay': 'هاد المزوّد كيرفض الطلبات من المتصفح. شعل الريلاي ومن بعد عاود جرب.',
    'wiz.err.key': 'المزوّد رفض المفتاح. عاود نسخو من لوحة المزوّد وتأكد بلي مازال خدام.',
    'wiz.err.address': 'العنوان ما كيبانش صحيح. تأكد منو وعاود.',
    'wiz.err.net': 'ما قدرناش نوصلو. تأكد من الاتصال، ولا إلا المزوّد كيرفض المتصفح، شعل الريلاي.',
    'wiz.err.other': 'ما قدرناش نكملو. شوف الرسالة اللي تحت.',
    'wiz.saved': 'تسجل المفتاح',
    'wiz.baseRequired': 'كتب عنوان المزوّد',
    'wiz.nameRequired': 'عطي المفتاح اسم',
    'wiz.keyRequired': 'لصق المفتاح',
    'wiz.relayRequired': 'كتب عنوان الريلاي، ولا طفي الريلاي',
    'relay.title': 'الريلاي',
    'relay.hint': 'بعض المزوّدين كيرفضو الطلبات اللي كتجي من المتصفح، ولا كيحجبو عليك إلا كنتي كتخدم بـ VPN. حط عنوان الريلاي ديالك وكل الطلبات غادي تدوز عليه قبل ما توصل للمزوّد، وكتخرج من الريلاي ماشي من عندك.',
    'relay.off': 'طفيه',
    'relay.on': 'الريلاي شاعل: ',
    'relay.offMsg': 'الريلاي مطفي: الطلبات كتمشي نيشان للمزوّد',
    'relay.paste': 'لصق عنوان الريلاي، ولا ضغط طفيه',
    'lock.title.welcome': 'API',
    'lock.title.create': 'حط كلمة سر',
    'lock.title.unlock': 'حل التطبيق',
    'lock.intro1': 'كتاخد مفتاح من أي مزوّد (OpenAI، Gemini، Claude...) وكتبين ليك الموديلات اللي كيوصل ليها.',
    'lock.intro2': 'كتهضر مع أي موديل من داخل التطبيق، وكل محادثة كتبقى محفوظة بعنوانها فالأرشيف.',
    'lock.intro3': 'المفاتيح كتتسجل فتيليفونك مشفّرة بكلمة سر، وكتتصيفط غير للمزوّد اللي كتختار.',
    'lock.text.welcome': 'التطبيق كيخدم بوحدو فهاد الجهاز.',
    'lock.text.create': 'المفاتيح كتتشفر بكلمة سر كتختارها نتا. ما كاين حتى استرجاع: إلا نسيتيها، غادي تعاود تلصق المفاتيح.',
    'lock.text.unlock': 'كتب كلمة السر باش تفتح المفاتيح ديالك.',
    'lock.ph.pass': 'كلمة السر',
    'lock.ph.pass2': 'كلمة السر مرة أخرى',
    'lock.btn.create': 'أنشئ وحل',
    'lock.btn.unlock': 'حل',
    'lock.btn.continue': 'يلا نبداو',
    'lock.match.ok': 'كلمتين السر بحال بحال',
    'lock.match.no': 'مازال ما متطابقينش',
    'lock.match.short': 'خاصها 8 حروف على الأقل',
    'lock.err.short': 'خاصها 8 حروف على الأقل.',
    'lock.err.mismatch': 'كلمتين السر ما متطابقينش.',
    'lock.err.wrong': 'هاد كلمة السر ما كتحلش هاد الخزانة.',
    'lock.err.storage': 'المتصفح ما قدرش يسجل المعطيات المشفرة. عادة كيكون السبب التصفح الخفي ولا التخزين مسدود.',
    'lock.note': 'المفاتيح كتتسجل غير فهاد الجهاز، مشفّرة بهاد كلمة السر، وكتتصيفط غير كمصادقة للعنوان اللي كتحدد لكل مفتاح. ما كاين حتى استرجاع إلا نسيتيها.',
    'lock.legacy': 'لقينا مفاتيح مسجلة بلا تشفير. حط كلمة سر وغادي يتحولو للخزانة المشفرة.',
    'lock.legacyDone': 'نقلنا المفاتيح ديالك للخزانة المشفرة',
    'storage.title': 'التخزين',
    'storage.report': 'مسجل فهاد الجهاز: %k مفتاح، %c محادثة، حوالي %s كيلوبايت.\n\nكتب عدد المحادثات القديمة اللي بغيتي تحذف، ولا خليه خاوي باش تلغي.',
    'storage.deleted': 'تحذف %s محادثة قديمة',
    'storage.bad': 'ما كاين حتى شي رقم صحيح',
    'lock.ask': 'نقفل دابا؟ غادي تحتاج كلمة السر باش ترجع.',
    'lock.changed': 'تبدلت كلمة السر',
    'lock.changeAsk': 'كلمة السر الجديدة لهاد الجهاز (8 حروف على الأقل)',
    'lock.changeAgain': 'عاود كتبها',
    'lock.saveFail': 'ما قدرناش نسجلو: ',
    'err.reach': "ما قدرناش نوصلو لـ %s. يمكن العنوان غالط، ولا ما كاينش اتصال، ولا هاد المزوّد كيرفض الطلبات من المتصفح.",
    'err.reachRelay': "ما قدرناش نوصلو للريلاي فـ %s. تأكد من العنوان وبلي الوركر منشور.",
    'err.timeout': "المزوّد ما جاوبش ف %s ثانية.",
    'err.quiet': "الستريم سكت %s ثانية وتوقف.",
    'err.https': "خدم عنوان https. على http المفتاح غادي يدوز بلا تشفير.",
    'err.warnHttp': "هاد العنوان http ماشي https: المفتاح والرسائل كيدوزو بلا تشفير.",
    'err.warnPriv': "هاد عنوان محلي ولا فشبكة خاصة.",
    'err.warnHost': "العنوان %s ماشي من العناوين اللي كيعرفها التطبيق لهاد المزوّد.",
    'err.urlUser': "العنوان فيه اسم مستخدم ولا كلمة سر. حيدهم وحط المفتاح فخانة المفتاح.",
    'err.urlQuery': "العنوان فيه query string. حط غير العنوان الخالي.",
    'err.urlHash': "العنوان فيه fragment. حط غير العنوان الخالي.",
    'err.urlFull': "هادشي ماشي عنوان كامل، خاصو يبدا بـ https://",
    'err.urlBad': "هادشي ماشي عنوان صحيح",
    'err.relayFull': "هادشي ماشي عنوان ريلاي كامل، خاصو يبدا بـ https://",
    'err.relayUser': "عنوان الريلاي فيه اسم مستخدم ولا كلمة سر",
    'err.relayQuery': "حط عنوان الريلاي خالي، بلا query ولا fragment",
    'err.relayHttps': "خدم عنوان الريلاي https",
    'err.sameOrigin': "توقفنا: هاد العنوان ماشي هو المزوّد اللي عزلتيه (%s). ما تصيفط حتى شي حاجة.",
    'common.search.clear': 'مسح البحث'
  },
  en: {
    'tab.keys': 'Keys',
    'tab.models': 'Models',
    'tab.chats': 'Chats',
    'tab.chat': 'Chat',
    'common.back': 'Back',
    'common.close': 'Close',
    'common.cancel': 'Cancel',
    'common.next': 'Next',
    'common.save': 'Save',
    'common.show': 'show',
    'common.hide': 'hide',
    'common.retry': 'Retry',
    'common.copied': 'Copied',
    'common.copyFail': 'Could not copy',
    'keys.hero.title': 'Your keys',
    'keys.hero.text': 'Paste a key from any provider. Everything it can reach shows up on the next screen. Keys are stored on this device only, encrypted with your passphrase, and sent only as authentication to the address you configure for each key.',
    'keys.hero.relay': 'Relay',
    'keys.hero.storage': 'Storage',
    'keys.hero.lock': 'Lock now',
    'keys.empty.title': 'No keys yet',
    'keys.empty.text': 'Add your first key and its models load by themselves.',
    'keys.add': 'Add key',
    'keys.status.live': 'models',
    'keys.status.loading': 'loading models...',
    'keys.status.error': 'could not load',
    'keys.status.none': 'not loaded',
    'keys.edit': 'Edit',
    'keys.delete': 'Delete',
    'keys.deleted': 'Deleted',
    'keys.deleteAsk': 'Delete this key and its conversations? This cannot be undone.',
    'models.search': 'Search models',
    'models.refresh': 'Refresh models',
    'models.filter.all': 'All',
    'models.filter.chat': 'Chat',
    'models.filter.image': 'Image',
    'models.filter.video': 'Video',
    'models.fav': 'Favourites',
    'models.recent': 'Recent',
    'models.empty.title': 'Nothing here yet',
    'models.empty.text': 'Add a key first, then its models appear automatically.',
    'models.empty.search': 'No model matches that search.',
    'models.loading': 'Asking the provider what this key reaches...',
    'models.refreshing': 'Refreshing keys',
    'models.refreshed': 'Models refreshed',
    'models.addFirst': 'Add a key',
    'models.noModels': 'No models returned',
    'models.useRelay': 'Use the relay',
    'models.addManual': 'Add a model by hand',
    'models.manualPrompt': 'Model id from the provider (add :image or :video at the end to tag it)',
    'models.manualExists': 'That model is already there',
    'models.manualLong': 'That id is too long',
    'models.favOn': 'Added to favourites',
    'models.favOff': 'Removed from favourites',
    'chats.new': 'New chat',
    'chats.search': 'Search conversations',
    'chats.empty.title': 'No conversations yet',
    'chats.empty.text': 'Every conversation you start lands here with a title, so you can find it later.',
    'chats.today': 'Today',
    'chats.yesterday': 'Yesterday',
    'chats.earlier': 'Earlier',
    'chats.rename': 'Rename',
    'chats.renamePrompt': 'Conversation title',
    'chats.renamed': 'Title changed',
    'chats.none': 'No conversation matches that search.',
    'chat.new': 'New chat',
    'chat.ph': 'Message',
    'chat.attach': 'Attach a file',
    'chat.mic': 'Record a voice note',
    'chat.send': 'Send',
    'chat.stop': 'Stop',
    'chat.recStop': 'Stop and attach',
    'chat.recCancel': 'Cancel',
    'chat.pickModel': 'Pick a model first',
    'chat.keyGone': 'That key was deleted',
    'chat.originChanged': 'This key now points somewhere else, so this conversation stays with the old address. Open the model again to start a new one.',
    'chat.empty.pick': 'Choose a model',
    'chat.empty.pickText': 'Pick a model on the Models screen and start talking.',
    'chat.empty.addKey': 'Add a key',
    'chat.empty.addKeyText': 'There is no key yet. Add one, then its models appear.',
    'chat.empty.say': 'Say something',
    'chat.empty.sayText': 'Messages are stored only on this device. Tap a reply to copy it.',
    'chat.empty.media': 'Describe what to make',
    'chat.empty.mediaText': 'This model returns a file, not a conversation.',
    'chat.ph.video': 'Describe the video',
    'chat.ph.image': 'Describe the image',
    'chat.chip.sending': 'sending...',
    'chat.chip.failed': 'failed',
    'chat.chip.offline': 'disconnected',
    'chat.chip.stopped': 'stopped',
    'chat.retry': 'Retry',
    'chat.interrupted': 'The connection dropped before the reply finished. Nothing was resent automatically.',
    'chat.offlineNow': 'You are offline. Nothing was sent.',
    'chat.stopped': '(stopped)',
    'chat.noText': 'The provider finished without sending any text. That usually means the model id is not available to this key, or the provider wants a different request shape.',
    'chat.failedTitle': 'Could not reach the model.',
    'chat.nothingResent': 'Nothing was resent automatically.',
    'chat.relayHint': 'This provider refuses calls straight from a browser. A relay fixes it, and takes one line to set up.',
    'chat.relayBtn': 'Use the relay',
    'chat.stoppedMsg': 'stopped',
    'chat.retryHint': 'If the connection was the problem, retry from here.',
    'chat.draftKept': 'Your message is still in the box.',
    'chat.untitled': 'Untitled chat',
    'chat.messages': 'messages',
    'chat.modelGone': 'The model this conversation used is gone.',
    'wiz.add.title': 'Add a key',
    'wiz.edit.title': 'Edit key',
    'wiz.provider.title': 'Where is the key from?',
    'wiz.provider.hint': 'Pick the provider. If it is not listed, choose Something else and type the address yourself.',
    'wiz.address.title': 'Where should the key go?',
    'wiz.address.label': 'Provider address (Base URL)',
    'wiz.relay.title': 'Relay',
    'wiz.relay.hint': 'Some providers refuse calls from a browser, or block you when you are on a VPN. Turn the relay on and they go through it instead: requests leave from the relay, not from your address.',
    'wiz.relay.label': 'Relay address',
    'wiz.relay.note': 'With the relay on, your key and messages pass through it on the way to the provider. Read the worker code if you want to know exactly what it does.',
    'wiz.key.title': 'The key itself',
    'wiz.key.name': 'Name',
    'wiz.key.namePh': 'Google, Numes, WaveSpeed...',
    'wiz.key.key': 'API key',
    'wiz.key.ph': 'paste the key',
    'wiz.key.note': 'The key is stored encrypted on this device, and sent only to the address above.',
    'wiz.review.title': 'Before saving',
    'wiz.review.where': 'Where the key goes',
    'wiz.review.relayOn': 'Passes through the relay',
    'wiz.review.relayOff': 'Off, straight to the provider',
    'wiz.review.name': 'Name',
    'wiz.review.provider': 'Provider',
    'wiz.review.relay': 'Relay',
    'wiz.review.save': 'Save and connect',
    'wiz.step': 'Step',
    'wiz.connecting': 'Testing the key...',
    'wiz.connected': 'Connected, %s models found',
    'wiz.connectedOne': 'Connected, 1 model found',
    'wiz.connectedNone': 'Connected, but no models came back',
    'wiz.seeModels': 'See the models',
    'wiz.openChat': 'Start a chat',
    'wiz.retry': 'Try again',
    'wiz.fixRelay': 'Turn on the relay',
    'wiz.fixAddress': 'Fix the address',
    'wiz.fixKey': 'Paste the key again',
    'wiz.err.relay': 'This provider refuses calls from a browser. Turn on the relay and try again.',
    'wiz.err.key': 'The provider rejected the key. Copy it again from the provider dashboard and check it still works.',
    'wiz.err.address': 'The address does not look right. Check it and try again.',
    'wiz.err.net': 'Could not connect. Check your connection, or turn on the relay if the provider refuses browsers.',
    'wiz.err.other': 'Could not finish. See the message below.',
    'wiz.saved': 'Key saved',
    'wiz.baseRequired': 'Type the provider address',
    'wiz.nameRequired': 'Give the key a name',
    'wiz.keyRequired': 'Paste the key',
    'wiz.relayRequired': 'Type the relay address, or turn the relay off',
    'relay.title': 'Relay',
    'relay.hint': 'Some providers refuse calls from a browser, or block you when you are on a VPN. Put your relay worker address here and every request goes through it before it reaches the provider, leaving from the relay instead of your address.',
    'relay.off': 'Turn off',
    'relay.on': 'Relay on: ',
    'relay.offMsg': 'Relay off: requests go straight to each provider',
    'relay.paste': 'Paste the relay address, or press Turn off',
    'lock.title.welcome': 'API',
    'lock.title.create': 'Set a passphrase',
    'lock.title.unlock': 'Unlock',
    'lock.intro1': 'Take a key from any provider (OpenAI, Gemini, Claude...) and the app shows every model it reaches.',
    'lock.intro2': 'Talk to any of those models here. Every conversation is kept with its own title in the archive.',
    'lock.intro3': 'Keys are stored on this phone, encrypted with your passphrase, and sent only to the provider you choose.',
    'lock.text.welcome': 'The app runs on its own, on this device.',
    'lock.text.create': 'Your keys are encrypted on this device with a passphrase you choose. There is no recovery: if you forget it, you paste your keys in again.',
    'lock.text.unlock': 'Enter your passphrase to open your keys.',
    'lock.ph.pass': 'Passphrase',
    'lock.ph.pass2': 'Passphrase again',
    'lock.btn.create': 'Create and open',
    'lock.btn.unlock': 'Unlock',
    'lock.btn.continue': 'Let us start',
    'lock.match.ok': 'The two passphrases match',
    'lock.match.no': 'They do not match yet',
    'lock.match.short': 'At least 8 characters',
    'lock.err.short': 'Use at least 8 characters.',
    'lock.err.mismatch': 'The two passphrases do not match.',
    'lock.err.wrong': 'That passphrase does not open this store.',
    'lock.err.storage': 'This browser would not store the encrypted data. Private mode or blocked storage usually causes it.',
    'lock.note': 'Keys are stored on this device only, encrypted with this passphrase, and sent only as authentication to the address you configure for each key. There is no recovery for a forgotten passphrase.',
    'lock.legacy': 'Your saved keys were found in plain storage. Set a passphrase and they move into the encrypted store.',
    'lock.legacyDone': 'Moved your saved keys into the encrypted store',
    'storage.title': 'Storage',
    'storage.report': 'Stored on this device: %k keys, %c conversations, about %s KB.\n\nType a number of the oldest conversations to delete, or leave it empty to cancel.',
    'storage.deleted': 'Deleted %s old conversation(s)',
    'storage.bad': 'That was not a number',
    'lock.ask': 'Lock now? You will need your passphrase to get back in.',
    'lock.changed': 'Passphrase changed',
    'lock.changeAsk': 'New passphrase for this device (at least 8 characters)',
    'lock.changeAgain': 'Type it again',
    'lock.saveFail': 'Could not save: ',
    'err.reach': "Could not reach %s. The address may be wrong, the network may be down, or this provider may refuse calls from a browser.",
    'err.reachRelay': "Could not reach the relay at %s. Check the relay address and that the worker is deployed.",
    'err.timeout': "The provider did not answer within %s seconds.",
    'err.quiet': "The stream went quiet for %s seconds and was stopped.",
    'err.https': "Use the https address. On http your key would travel in clear text.",
    'err.warnHttp': "This is http, not https: the key and your messages travel unencrypted.",
    'err.warnPriv': "This is a local or private network address.",
    'err.warnHost': "The address %s is not a host this app knows for this provider.",
    'err.urlUser': "The address carries a username or password. Remove it and put the key in the key field.",
    'err.urlQuery': "The address carries a query string. Give the plain base URL only.",
    'err.urlHash': "The address carries a fragment. Give the plain base URL only.",
    'err.urlFull': "That is not a full address. It must start with https://",
    'err.urlBad': "That is not a full address",
    'err.relayFull': "That is not a full relay address. It must start with https://",
    'err.relayUser': "The relay address carries a username or password",
    'err.relayQuery': "Give the plain relay address, without a query or fragment",
    'err.relayHttps': "Use the https relay address",
    'err.sameOrigin': "Stopped: that address is not the provider you configured (%s). Nothing was sent.",
    'common.search.clear': 'Clear search'
  }
};

function t(key) {
  const table = I18N[lang] || I18N.ar;
  const v = table[key];
  if (v != null) return v;
  const en = I18N.en[key];
  return en != null ? en : key;
}

function tf(key) {
  let out = t(key);
  const args = Array.prototype.slice.call(arguments, 1);
  args.forEach(a => { out = out.replace('%s', a).replace('%k', a).replace('%c', a); });
  return out;
}

function applyI18n() {
  $$('[data-i18n]').forEach(n => { const v = t(n.dataset.i18n); if (v) n.textContent = v; });
  $$('[data-i18n-ph]').forEach(n => { n.placeholder = t(n.dataset.i18nPh); });
  $$('[data-i18n-aria]').forEach(n => { n.setAttribute('aria-label', t(n.dataset.i18nAria)); });
}

function setLang(next, persist) {
  lang = next === 'en' ? 'en' : 'ar';
  if (persist) { state.lang = lang; save(); }
  const root = document.documentElement;
  root.lang = lang;
  root.dir = lang === 'ar' ? 'rtl' : 'ltr';
  const lb = $('#langBtn');
  if (lb) lb.textContent = lang === 'ar' ? 'EN' : 'ع';
  $$('#lockLang button').forEach(b => b.setAttribute('aria-pressed', b.dataset.lang === lang ? 'true' : 'false'));
  applyI18n();
  refreshLockText();
  if (!locked) {
    renderKeys();
    renderModels();
    renderChats();
    renderChatTop();
    renderChat();
    if (wiz && !$('#wiz').hidden) renderWizard();
  }
}

/* ---------------- small helpers ---------------- */

function uid() {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h);
}

function hueOf(str) { return hash(str) % 360; }

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(msg, ms = 2600) {
  const el0 = $('#toast');
  el0.textContent = String(msg).slice(0, 300);
  el0.hidden = false;
  clearTimeout(el0._t);
  el0._t = setTimeout(() => { el0.hidden = true; }, ms);
}

function initials(name) {
  const clean = String(name).replace(/^[A-Za-z0-9]+:\s*/, ' ');
  const tokens = clean.split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (!tokens.length) return '?';
  if (tokens.length === 1) {
    const w = tokens[0];
    const digit = w.match(/\d/);
    if (digit && w.length > 2) return (w[0] + digit[0]).toUpperCase();
    return w.slice(0, 2).toUpperCase();
  }
  const first = tokens[0][0], last = tokens[tokens.length - 1][0];
  return (first !== last ? first + last : first + tokens[1][0]).toUpperCase();
}

let iconSeq = 0;
function iconSVG(seed, name) {
  const h = hueOf(seed);
  const h2 = (h + 44) % 360;
  const id = 'g' + (++iconSeq);
  const letters = initials(name);
  const fs = letters.length > 1 ? 15.5 : 19;
  const variant = hash(seed) % 4;
  let deco;
  if (variant === 0) deco = '<circle cx="35" cy="9" r="15" fill="#fff" opacity=".14"/>';
  else if (variant === 1) deco = '<path d="M-6 32 L22 46 L50 28 L50 50 L-6 50 Z" fill="#000" opacity=".13"/>';
  else if (variant === 2) deco = '<rect x="27" y="-7" width="24" height="24" rx="7" fill="#fff" opacity=".13" transform="rotate(20 39 5)"/>';
  else deco = '<circle cx="8" cy="40" r="17" fill="#000" opacity=".10"/>';
  return '<svg viewBox="0 0 44 44" aria-hidden="true"><defs><linearGradient id="' + id + '" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0" stop-color="hsl(' + h + ' 78% 63%)"/><stop offset="1" stop-color="hsl(' + h2 + ' 72% 47%)"/>' +
    '</linearGradient></defs><rect width="44" height="44" rx="13" fill="url(#' + id + ')"/>' + deco +
    '<text x="22" y="22" text-anchor="middle" dominant-baseline="central" font-family="-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif" font-size="' + fs + '" font-weight="800" fill="#0b0d12" opacity=".92">' + esc(letters) + '</text></svg>';
}

function keyById(id) { return state.keys.find(k => k.id === id); }

function shortLabel(k) {
  const map = { openai: 'OpenAI-compatible', gemini: 'Gemini', anthropic: 'Claude', byteplus: 'BytePlus', wavespeed: 'WaveSpeed', wavespeed_llm: 'WaveSpeed LLM', runware: 'Runware', custom: 'Custom' };
  return map[k.provider] || k.provider;
}

function safeKind(k) { return KINDS.includes(k) ? k : 'other'; }

function originOf(base) {
  try { return new URL(base).origin; } catch (e) { return ''; }
}

function modelRef(keyId, modelId) { return keyId + '::' + modelId; }

/* ---------------- conversations ---------------- */

function currentConv() {
  if (!state.active || !state.active.convId) return null;
  return state.chats[state.active.convId] || null;
}

function convById(id) { return (id && state.chats[id]) || null; }

function clipTitle(text) {
  const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  return clean.length > TITLE_MAX ? clean.slice(0, TITLE_MAX).trim() + '\u2026' : clean;
}

function convTitle(conv) {
  if (!conv) return '';
  if (conv.title) return conv.title;
  const first = (conv.messages || []).find(m => m.role === 'user' && m.text);
  return first ? clipTitle(first.text) : t('chat.untitled');
}

function sortedConvs() {
  return Object.keys(state.chats)
    .map(id => state.chats[id])
    .filter(c => c && Array.isArray(c.messages))
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
}

function newestConv() {
  const all = sortedConvs();
  return all.length ? all[0] : null;
}

function convCountLabel(conv) {
  const n = (conv.messages || []).filter(m => m.role === 'user').length;
  return n + ' ' + t('chat.messages');
}

function modelKeyOf(conv) { return conv ? modelRef(conv.keyId, conv.modelId) : ''; }

/* ---------------- favourites ---------------- */

function isFav(keyId, modelId) {
  return state.favs.indexOf(modelRef(keyId, modelId)) >= 0;
}

function toggleFav(keyId, modelId) {
  const ref = modelRef(keyId, modelId);
  const at = state.favs.indexOf(ref);
  if (at >= 0) state.favs.splice(at, 1); else state.favs.push(ref);
  save();
  renderModels();
  toast(at >= 0 ? t('models.favOff') : t('models.favOn'));
}

/* ---------------- encrypted store ---------------- */

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(DB_STORE)) r.result.createObjectStore(DB_STORE); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function idbGet(k) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(k);
    tx.onsuccess = () => res(tx.result);
    tx.onerror = () => rej(tx.error);
  });
}

async function idbSet(k, v) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).put(v, k);
    tx.onsuccess = () => res(true);
    tx.onerror = () => rej(tx.error);
  });
}

async function deriveKek(passphrase, salt, iterations) {
  const enc = new TextEncoder();
  const material = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

async function newVaultKeys(passphrase) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const kek = await deriveKek(passphrase, salt, KDF_ITER);
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const kekIv = crypto.getRandomValues(new Uint8Array(12));
  const wrappedKey = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: kekIv }, kek, raw);
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  return { vault: { salt, iterations: KDF_ITER, kekIv, wrappedKey }, key, raw };
}

async function encryptState(obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, dataKey, bytes);
  return { v: SCHEMA, iv, ct, kdf: { salt: vault.salt, iterations: vault.iterations, kekIv: vault.kekIv, wrappedKey: vault.wrappedKey } };
}

async function decryptState(rec, passphrase) {
  const kek = await deriveKek(passphrase, rec.kdf.salt, rec.kdf.iterations);
  const raw = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.kdf.kekIv }, kek, rec.kdf.wrappedKey));
  const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, key, rec.ct);
  return { key, raw, vault: { salt: rec.kdf.salt, iterations: rec.kdf.iterations, kekIv: rec.kdf.kekIv, wrappedKey: rec.kdf.wrappedKey }, data: JSON.parse(new TextDecoder().decode(bytes)) };
}

let activePass = null;

function validateState(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('not an object');
  if (!Array.isArray(obj.keys)) obj.keys = [];
  if (!obj.models || typeof obj.models !== 'object') obj.models = {};
  if (!obj.chats || typeof obj.chats !== 'object') obj.chats = {};
  obj.relay = typeof obj.relay === 'string' ? obj.relay : '';
  obj.lang = (obj.lang === 'ar' || obj.lang === 'en') ? obj.lang : '';
  obj.favs = Array.isArray(obj.favs) ? obj.favs.filter(x => typeof x === 'string').slice(0, 500) : [];
  obj.keys = obj.keys.filter(k => k && typeof k.id === 'string' && typeof k.name === 'string' && typeof k.key === 'string' && PROVIDERS[k.provider]);
  Object.keys(obj.chats).forEach(id => {
    const c = obj.chats[id];
    if (!c || !Array.isArray(c.messages)) { delete obj.chats[id]; return; }
    c.messages = c.messages.filter(m => m && typeof m.text === 'string' && (m.role === 'user' || m.role === 'assistant'));
    c.messages.forEach(m => { if (!m.id) m.id = uid(); });
    if (!c.id) c.id = id;                            // v2 conversations were keyed by key+model
    if (typeof c.title !== 'string') c.title = '';
    if (!c.created) c.created = c.ts || Date.now();
    if (!c.ts) c.ts = c.created;
    if (!c.modelName) c.modelName = c.modelId || '';
    c.kind = safeKind(c.kind);
    if (c.draft == null) c.draft = '';
    if (typeof c.draft !== 'string') c.draft = '';
    // a reply left mid-stream by a closed tab is not streaming any more
    const last = c.messages[c.messages.length - 1];
    if (last && last.role === 'assistant' && last.streaming) {
      last.streaming = false;
      last.chip = 'failed';
      last.retryable = true;
      if (!last.text) last.text = t('chat.interrupted');
    }
  });
  if (obj.active && (!obj.active.convId || !obj.chats[obj.active.convId])) obj.active = null;
  if (!obj.tab || ['keys', 'models', 'chats', 'chat'].indexOf(obj.tab) < 0) obj.tab = 'keys';
  obj.v = SCHEMA;
  return obj;
}

async function save() {
  if (locked || !dataKey) return false;
  clearTimeout(saveTimer);
  return new Promise(resolve => {
    saveTimer = setTimeout(async () => {
      try {
        const rec = await encryptState(state);
        await idbSet(DB_KEY, rec);
        resolve(true);
      } catch (e) {
        toast(t('lock.saveFail') + (e.message || e), 5000);
        resolve(false);
      }
    }, 220);
  });
}

async function saveNow() {
  if (locked || !dataKey) return false;
  try { await idbSet(DB_KEY, await encryptState(state)); return true; }
  catch (e) { toast(t('lock.saveFail') + (e.message || e), 5000); return false; }
}

/* ---------------- destination validation ---------------- */

function privateHost(host) {
  const h = host.toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.local')) return true;
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  return false;
}

function validateBase(raw, provider) {
  const text = String(raw || '').trim();
  if (!text) throw new Error(t('wiz.baseRequired'));
  let u;
  try { u = new URL(text); } catch (e) { throw new Error(t('err.urlFull')); }
  if (!u.protocol || !u.host) throw new Error(t('err.urlBad'));
  if (u.username || u.password) throw new Error(t('err.urlUser'));
  if (u.search) throw new Error(t('err.urlQuery'));
  if (u.hash) throw new Error(t('err.urlHash'));
  const warnings = [];
  const priv = privateHost(u.hostname);
  if (u.protocol !== 'https:' && !priv) throw new Error(t('err.https'));
  if (u.protocol === 'http:') warnings.push(t('err.warnHttp'));
  if (priv) warnings.push(t('err.warnPriv'));
  const known = (KNOWN_HOSTS[provider] || []).includes(u.hostname.toLowerCase());
  if (!known && provider !== 'custom' && provider !== 'openai') {
    warnings.push(tf('err.warnHost', u.hostname));
  }
  return { url: u.origin + u.pathname.replace(/\/+$/, ''), origin: u.origin, host: u.host, warnings };
}

function baseOf(key) {
  const b = validateBase(key.base || (PROVIDERS[key.provider] && PROVIDERS[key.provider].base), key.provider);
  return b.url;
}

function sameOriginUrl(url, base) {
  let target, b;
  try { b = new URL(base); target = new URL(url, base); } catch (e) { throw new Error('Could not build the request address'); }
  if (target.origin !== b.origin) throw new Error(tf('err.sameOrigin', b.origin));
  return target.toString();
}

function safeModelId(id) {
  const s = String(id == null ? '' : id);
  if (!s || s.length > 200) throw new Error('That model id is not usable');
  if (s.includes('..') || s.includes('//') || s.startsWith('/') || s.includes('\\')) throw new Error('That model id is not a plain id');
  if (!/^[A-Za-z0-9._:\/-]+$/.test(s)) throw new Error('That model id has characters the app will not send');
  return s.split('/').map(encodeURIComponent).join('/');
}

function safeTaskId(id) {
  const s = String(id == null ? '' : id);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(s)) throw new Error('The provider returned a task id the app will not use');
  return s;
}

/* ---------------- requests ---------------- */

function sleep(ms, signal) {
  return new Promise((res, rej) => {
    const timer = setTimeout(res, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(timer); rej(domAbort()); }, { once: true });
  });
}

function domAbort() { return new DOMException('Aborted', 'AbortError'); }

const RELAY_HEADERS = new Set(['authorization', 'x-api-key', 'x-goog-api-key', 'anthropic-version', 'anthropic-dangerous-direct-browser-access', 'content-type', 'accept']);

function validateRelay(raw) {
  const text = String(raw || '').trim();
  if (!text) throw new Error(t('wiz.relayRequired'));
  let u;
  try { u = new URL(text); } catch (e) { throw new Error(t('err.relayFull')); }
  if (u.username || u.password) throw new Error(t('err.relayUser'));
  if (u.search || u.hash) throw new Error(t('err.relayQuery'));
  if (u.protocol !== 'https:' && !privateHost(u.hostname)) throw new Error(t('err.relayHttps'));
  return { url: u.origin + u.pathname.replace(/\/+$/, ''), host: u.host };
}

async function apiFetch(url, opts, base, cfg) {
  const safe = sameOriginUrl(url, base);
  const common = { redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' };
  let target = safe;
  let o = Object.assign({}, opts, common);

  if (state.relay) {
    const relay = validateRelay(state.relay);
    const headers = {};
    Object.entries(opts.headers || {}).forEach(([k, v]) => {
      if (RELAY_HEADERS.has(String(k).toLowerCase()) && typeof v === 'string') headers[k] = v;
    });
    o = Object.assign({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: safe,
        method: String(opts.method || 'GET').toUpperCase(),
        headers,
        body: typeof opts.body === 'string' ? opts.body : null
      })
    }, common);
    target = relay.url + '/relay';
  }
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (cfg && cfg.signal) {
    if (cfg.signal.aborted) throw domAbort();
    cfg.signal.addEventListener('abort', onAbort, { once: true });
  }
  const connectMs = (cfg && cfg.connectMs) || CONNECT_TIMEOUT_MS;
  let timer = setTimeout(() => ac.abort(new DOMException('Timed out connecting', 'TimeoutError')), connectMs);
  try {
    const res = await fetch(target, Object.assign({}, o, { signal: ac.signal }));
    clearTimeout(timer); timer = null;
    return res;
  } catch (e) {
    if (e && e.name === 'TypeError') {
      const err = new Error(state.relay
        ? tf('err.reachRelay', validateRelay(state.relay).host)
        : tf('err.reach', originOf(safe)));
      err.corsHint = !state.relay;
      err.network = true;
      throw err;
    }
    if (e && e.name === 'TimeoutError') {
      const err = new Error(tf('err.timeout', Math.round(connectMs / 1000)));
      err.network = true;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
    if (cfg && cfg.signal) cfg.signal.removeEventListener('abort', onAbort);
  }
}

async function readTextCapped(res, cap) {
  const buf = await res.arrayBuffer();
  if (buf.byteLength > cap) throw new Error('The provider sent more data than the app will read in one response.');
  return new TextDecoder().decode(buf);
}

async function readJson(res, cap) {
  const text = await readTextCapped(res, cap || MAX_JSON_BODY);
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) { throw new Error('The provider sent something that is not JSON.'); }
}

function errorFrom(body, status, fallback) {
  if (body && body.error) {
    const e = body.error;
    if (typeof e === 'string') return e;
    if (e.message) return String(e.message);
  }
  if (body && body.message) return String(body.message);
  return fallback || ('HTTP ' + status);
}

async function jfetch(url, opts, base, cfg) {
  const res = await apiFetch(url, opts, base, cfg);
  const body = await readJson(res);
  if (!res.ok) {
    const err = new Error(errorFrom(body, res.status));
    err.status = res.status;
    throw err;
  }
  return body;
}

async function getWithRetry(url, opts, base, cfg) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await apiFetch(url, opts, base, cfg);
      if (res.status === 429 || res.status >= 500) {
        last = new Error('The provider answered HTTP ' + res.status + '.');
        last.status = res.status;
        if (i < 2) { await sleep(600 * Math.pow(2, i) + Math.random() * 300, cfg && cfg.signal); continue; }
        throw last;
      }
      const body = await readJson(res);
      if (!res.ok) {
        const err = new Error(errorFrom(body, res.status));
        err.status = res.status;
        throw err;
      }
      return body;
    } catch (e) {
      last = e;
      if (e.name === 'AbortError') throw e;
      if (e.status && e.status < 500 && e.status !== 429) throw e;
      if (i < 2) { await sleep(600 * Math.pow(2, i) + Math.random() * 300, cfg && cfg.signal); continue; }
      throw e;
    }
  }
  throw last;
}

/* ---------------- SSE ---------------- */

async function sseStream(res, onEvent, cfg) {
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('application/json')) {
    const body = await readJson(res);
    onEvent({ __whole: body });
    return;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const idleMs = (cfg && cfg.idleMs) || IDLE_TIMEOUT_MS;
  const signal = cfg && cfg.signal;

  const readWithIdle = () => new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { reader.cancel(); } catch (e) {}
      reject(new Error(tf('err.quiet', Math.round(idleMs / 1000))));
    }, idleMs);
    const onAb = () => {
      if (done) return;
      done = true; clearTimeout(timer);
      try { reader.cancel(); } catch (e) {}
      reject(domAbort());
    };
    if (signal) signal.addEventListener('abort', onAb, { once: true });
    reader.read().then(r => {
      if (done) return;
      done = true; clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAb);
      resolve(r);
    }, e => { if (done) return; done = true; clearTimeout(timer); reject(e); });
  });

  const dispatch = chunk => {
    for (const line of chunk.split('\n')) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { onEvent(JSON.parse(data)); } catch (e) { /* keep-alive or partial frame */ }
    }
  };

  while (true) {
    const r = await readWithIdle();
    if (r.done) break;
    buf += dec.decode(r.value, { stream: true }).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      dispatch(buf.slice(0, idx));
      buf = buf.slice(idx + 2);
    }
  }
  buf += dec.decode();
  if (buf.trim()) dispatch(buf.replace(/\r\n/g, '\n'));
}

/* ---------------- discovery ---------------- */

function guessKind(id) {
  const s = String(id).toLowerCase();
  if (/(sora|veo|kling|seedance|hunyuan-video|wan-?2|wan2|pika|luma|video|t2v|i2v|omni-1)/.test(s)) return 'video';
  if (/(dall-e|dalle|flux|sdxl|sd3|stable-diffusion|imagen|nano-banana|image|midjourney|ideogram|recraft|z-image|photo)/.test(s)) return 'image';
  return 'chat';
}

function normModels(rows, mapper) {
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    if (out.length >= MAX_MODELS_PER_KEY) break;
    let m;
    try { m = mapper(row); } catch (e) { continue; }
    if (!m || !m.id || typeof m.id !== 'string') continue;
    const id = m.id.slice(0, 200);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name: String(m.name || id).slice(0, 120), kind: safeKind(m.kind) });
  }
  return out;
}

async function discoverOpenAI(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  const list = Array.isArray(body) ? body : (body && (body.data || body.models)) || [];
  return normModels(Array.isArray(list) ? list : [], m => {
    const id = m.id || m.name;
    let kind = guessKind(id);
    const arch = m.architecture;
    if (arch && Array.isArray(arch.output_modalities) && arch.output_modalities.length) {
      const out = arch.output_modalities;
      kind = out.includes('video') ? 'video' : out.includes('image') ? 'image' : out.includes('audio') ? 'audio' : 'chat';
    }
    return { id, name: m.name && m.name !== id ? m.name : id, kind };
  });
}

async function discoverGemini(key, cfg) {
  const base = baseOf(key);
  const rows = [];
  let page = '';
  for (let i = 0; i < 4; i++) {
    const url = base + '/models?pageSize=200' + (page ? '&pageToken=' + encodeURIComponent(page) : '');
    const body = await getWithRetry(url, { headers: { 'x-goog-api-key': key.key } }, base, cfg);
    (Array.isArray(body && body.models) ? body.models : []).forEach(m => rows.push(m));
    page = body && body.nextPageToken;
    if (!page || rows.length >= MAX_MODELS_PER_KEY) break;
  }
  return normModels(rows, m => {
    const id = String(m.name || '').replace(/^models\//, '');
    const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
    let kind = 'chat';
    if (methods.includes('predictLongRunning') || /veo|omni-1|video/.test(id)) kind = 'video';
    else if (/-image|imagen|image-preview/.test(id)) kind = 'image';
    else if (!methods.includes('generateContent')) kind = 'other';
    return { id, name: m.displayName || id, kind };
  });
}

async function discoverAnthropic(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/v1/models?limit=100', {
    headers: {
      'x-api-key': key.key,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true'
    }
  }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => ({ id: m.id, name: m.display_name || m.id, kind: 'chat' }));
}

async function discoverByteplus(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => {
    const d = String(m.domain || '').toLowerCase();
    const kind = d.includes('video') ? 'video' : d.includes('image') ? 'image' : d.includes('audio') ? 'audio'
      : (d.includes('embedding') || d.includes('3d')) ? 'other' : 'chat';
    return { id: m.id || m.name, name: m.name || m.id, kind };
  });
}

async function discoverWaveSpeed(key, cfg) {
  const base = baseOf(key);
  const body = await getWithRetry(base + '/models', { headers: { Authorization: 'Bearer ' + key.key } }, base, cfg);
  return normModels(Array.isArray(body && body.data) ? body.data : [], m => {
    const kind0 = String(m.type || '').toLowerCase();
    const kind = kind0.includes('video') ? 'video' : kind0.includes('image') ? 'image' : kind0.includes('audio') ? 'audio' : 'chat';
    return { id: m.model_id || m.name, name: m.model_id || m.name, kind };
  });
}

async function discoverRunware(key, cfg) {
  const base = baseOf(key);
  const res = await apiFetch(base, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify([{ taskType: 'modelSearch', taskUUID: uuid(), limit: 100, offset: 0 }])
  }, base, cfg);
  const body = await readJson(res);
  if (!res.ok) throw new Error(errorFrom(body, res.status));
  const rows = Array.isArray(body && body.data) ? body.data : [];
  return normModels(rows, m => {
    const id = m.air || m.model || m.id;
    const cat = String(m.category || m.type || '').toLowerCase();
    const kind = cat.includes('video') ? 'video' : (cat.includes('text') || cat.includes('llm')) ? 'chat' : 'image';
    return { id, name: m.name || id, kind };
  });
}

async function discoverNone() { return []; }

async function loadModels(key, quiet) {
  key.status = 'loading';
  key.error = '';
  key.hint = '';
  renderKeys();
  if (!quiet) renderModels();
  try {
    const list = await PROVIDERS[key.provider].discover(key, {});
    state.models[key.id] = { ts: Date.now(), list };
    key.status = 'live';
    key.count = list.length;
    key.error = '';
    await save();
    renderKeys();
    renderModels();
    if (!quiet) toast(list.length + ' ' + t('keys.status.live') + ' \u00b7 ' + key.name);
    return { ok: true, count: list.length };
  } catch (e) {
    const msg = (e.message || String(e)).slice(0, 300);
    key.status = 'error';
    key.hint = (e.corsHint && !state.relay) ? 'relay' : '';
    key.error = msg;
    state.models[key.id] = state.models[key.id] || { ts: 0, list: [] };
    await save();
    renderKeys();
    renderModels();
    if (!quiet && key.hint) toast(key.name + ': ' + t('wiz.err.relay'), 5200);
    else if (!quiet) toast(t('keys.status.error') + ': ' + msg, 5200);
    return { ok: false, message: msg, corsHint: !!e.corsHint, status: e.status || 0, network: !!e.network };
  }
}

/* ---------------- chat ---------------- */

function buildOpenAIContent(m) {
  const atts = m.atts || [];
  const imgs = atts.filter(a => a.kind === 'image');
  if (!imgs.length) return m.text || '';
  const parts = [];
  if (m.text) parts.push({ type: 'text', text: m.text });
  imgs.forEach(a => parts.push({ type: 'image_url', image_url: { url: a.dataUrl } }));
  return parts;
}

function geminiParts(m) {
  const parts = [];
  if (m.text) parts.push({ text: m.text });
  (m.atts || []).forEach(a => {
    if (a.kind === 'image' || a.kind === 'audio') parts.push({ inline_data: { mime_type: a.mime, data: a.b64 } });
    else if (a.kind === 'text') parts.push({ text: '\n\n[file ' + a.name + ']\n' + a.text });
  });
  return parts.length ? parts : [{ text: '' }];
}

function contentText(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(p => (typeof p === 'string' ? p : (p && p.text) || '')).join('');
  return '';
}

function openaiDelta(ev) {
  if (ev.__whole) {
    const ch = ev.__whole.choices && ev.__whole.choices[0];
    const content = ch && ((ch.message && ch.message.content) || ch.text);
    return contentText(content);
  }
  const ch = ev.choices && ev.choices[0];
  if (!ch) return '';
  const d = ch.delta || ch.message;
  return contentText(d && d.content);
}

async function chatOpenAI(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = { model, stream: true, messages: msgs.map(m => ({ role: m.role, content: buildOpenAIContent(m) })) };
  const res = await apiFetch(base + '/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  await sseStream(res, ev => { const txt = openaiDelta(ev); if (txt) onDelta(txt); }, { signal });
}

async function chatGemini(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = { contents: msgs.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: geminiParts(m) })) };
  const res = await apiFetch(base + '/models/' + safeModelId(model) + ':streamGenerateContent?alt=sse', {
    method: 'POST',
    headers: { 'x-goog-api-key': key.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  let blocked = '';
  await sseStream(res, ev => {
    if (ev.__whole) {
      const w = ev.__whole;
      if (w.promptFeedback && w.promptFeedback.blockReason) blocked = 'Gemini blocked this prompt: ' + w.promptFeedback.blockReason;
      const c = w.candidates && w.candidates[0];
      if (c) {
        if (c.finishReason && c.finishReason !== 'STOP' && c.finishReason !== 'MAX_TOKENS' && !c.content) blocked = 'Gemini stopped: ' + c.finishReason;
        (c.content && c.content.parts || []).forEach(p => { if (p.text) onDelta(p.text); });
      }
      return;
    }
    if (ev.promptFeedback && ev.promptFeedback.blockReason) { blocked = 'Gemini blocked this prompt: ' + ev.promptFeedback.blockReason; return; }
    const c = ev.candidates && ev.candidates[0];
    if (!c) return;
    (c.content && c.content.parts || []).forEach(p => { if (p.text) onDelta(p.text); });
  }, { signal });
  if (blocked) throw new Error(blocked);
}

async function chatAnthropic(key, model, msgs, onDelta, signal) {
  const base = baseOf(key);
  const body = {
    model, max_tokens: 4096, stream: true,
    messages: msgs.map(m => {
      const imgs = (m.atts || []).filter(a => a.kind === 'image');
      if (!imgs.length) return { role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text || '' };
      return {
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: [{ type: 'text', text: m.text || '' }].concat(imgs.map(a => ({
          type: 'image', source: { type: 'base64', media_type: a.mime, data: a.b64 }
        })))
      };
    })
  };
  const res = await apiFetch(base + '/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': key.key,
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body),
    signal
  }, base, { signal });
  if (!res.ok) throw new Error(errorFrom(await readJson(res).catch(() => null), res.status));
  let midError = '';
  await sseStream(res, ev => {
    if (ev.__whole) {
      (ev.__whole.content || []).forEach(b => { if (b.type === 'text' && b.text) onDelta(b.text); });
      return;
    }
    if (ev.type === 'error') { midError = (ev.error && ev.error.message) || 'the stream reported an error'; return; }
    if (ev.type === 'content_block_delta' && ev.delta && typeof ev.delta.text === 'string') onDelta(ev.delta.text);
  }, { signal });
  if (midError) throw new Error('Anthropic stopped mid-reply: ' + midError);
}

/* ---------------- image and video jobs ---------------- */

function setMediaJob(job) { state.mediaJob = job; save(); }

async function pollUntil(fetchStep, signal, onStatus, label) {
  for (let i = 0; i < 140; i++) {
    await sleep(3000, signal);
    onStatus && onStatus('working... ' + Math.round((i + 1) * 3) + 's');
    const r = await fetchStep(signal);
    if (r && r.done) return r.value;
    if (r && r.failed) throw new Error(label + ' ' + r.failed);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function chatTask(key, model, msgs, onDelta, signal, onStatus, kind) {
  const last = msgs[msgs.length - 1];
  const prompt = (last && last.text) || '';
  kind = kind || 'video';
  const base = baseOf(key);
  const convId = state.active ? state.active.convId : null;

  if (key.provider === 'wavespeed') {
    const sub = await jfetch(base + '/' + safeModelId(model), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, size: kind === 'video' ? '720*1280' : '1024*1024' })
    }, base, { signal });
    const id = safeTaskId(sub && sub.data && (sub.data.id || sub.data.taskId));
    setMediaJob({ convId, keyId: key.id, provider: 'wavespeed', model, kind, taskId: id, origin: originOf(base), startedAt: Date.now() });
    const url = base + '/predictions/' + encodeURIComponent(id) + '/result';
    const out = await pollUntil(async s => {
      const r = await getWithRetry(url, { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      const d = (r && r.data) || {};
      if (d.status === 'completed') return { done: true, value: (d.outputs || [])[0] };
      if (['failed', 'cancelled', 'timeout', 'deleted'].includes(d.status)) return { failed: d.status + (d.error ? ': ' + d.error : '') };
      return {};
    }, signal, onStatus, 'the task');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no output');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'runware') {
    const task = {
      taskType: kind === 'video' ? 'videoInference' : 'imageInference',
      taskUUID: uuid(),
      model: safeModelId(model),
      positivePrompt: prompt,
      numberResults: 1,
      outputFormat: kind === 'video' ? 'MP4' : 'WEBP',
      width: 1024,
      height: kind === 'video' ? 576 : 1024
    };
    onStatus && onStatus('working...');
    const r = await jfetch(base, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify([task])
    }, base, { signal });
    const d = (r && r.data && r.data[0]) || {};
    const out = d.videoURL || d.imageURL || (d.imageURLs && d.imageURLs[0]) || (d.videoURLs && d.videoURLs[0]);
    if (!out) throw new Error('No output URL in the response');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'gemini') {
    const sub = await jfetch(base + '/models/' + safeModelId(model) + ':predictLongRunning', {
      method: 'POST',
      headers: { 'x-goog-api-key': key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ instances: [{ prompt }], parameters: { aspectRatio: '9:16', sampleCount: 1 } })
    }, base, { signal });
    const name = safeModelId(sub && sub.name);
    setMediaJob({ convId, keyId: key.id, provider: 'gemini', model, kind, taskId: name, origin: originOf(base), startedAt: Date.now() });
    const out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/' + name, { headers: { 'x-goog-api-key': key.key } }, base, { signal: s });
      if (r && r.done) {
        const resp = r.response || {};
        const sample = ((resp.generateVideoResponse || {}).generatedSamples || resp.predictions || [])[0] || {};
        return { done: true, value: (sample.video && sample.video.uri) || sample.videoUri || sample.uri };
      }
      return {};
    }, signal, onStatus, 'the video');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no video link');
    onDelta(String(out));
    return;
  }

  if (key.provider === 'byteplus') {
    const sub = await jfetch(base + '/contents/generations/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: safeModelId(model), content: [{ type: 'text', text: prompt }] })
    }, base, { signal });
    const id = safeTaskId(sub && sub.id);
    setMediaJob({ convId, keyId: key.id, provider: 'byteplus', model, kind, taskId: id, origin: originOf(base), startedAt: Date.now() });
    const out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/contents/generations/tasks/' + encodeURIComponent(id), { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      if (r && r.status === 'succeeded') return { done: true, value: r.content && r.content.video_url };
      if (r && r.status === 'failed') return { failed: (r.error && (r.error.message || r.error)) || 'with an error' };
      return {};
    }, signal, onStatus, 'the video');
    setMediaJob(null);
    if (!out) throw new Error('Finished with no video link');
    onDelta(String(out));
    return;
  }

  throw new Error('This provider needs a model id typed by hand before it can generate');
}

async function resumeJob(conv, replyMsg) {
  const job = state.mediaJob;
  if (!job || !state.active || job.convId !== state.active.convId) return false;
  const key = keyById(job.keyId);
  if (!key) { setMediaJob(null); return false; }
  const base = baseOf(key);
  if (originOf(base) !== job.origin) { setMediaJob(null); throw new Error('The base URL for this key changed, so the old job cannot be collected.'); }
  replyMsg.status = 'resuming the job started at ' + new Date(job.startedAt).toLocaleTimeString();
  renderChat();
  const onStatus = s => { replyMsg.status = s; renderChat(); };
  let out;
  if (job.provider === 'wavespeed') {
    const url = base + '/predictions/' + encodeURIComponent(safeTaskId(job.taskId)) + '/result';
    out = await pollUntil(async s => {
      const r = await getWithRetry(url, { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      const d = (r && r.data) || {};
      if (d.status === 'completed') return { done: true, value: (d.outputs || [])[0] };
      if (['failed', 'cancelled', 'timeout', 'deleted'].includes(d.status)) return { failed: d.status };
      return {};
    }, null, onStatus, 'the task');
  } else if (job.provider === 'gemini') {
    const name = safeModelId(job.taskId);
    out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/' + name, { headers: { 'x-goog-api-key': key.key } }, base, { signal: s });
      if (r && r.done) {
        const resp = r.response || {};
        const sample = ((resp.generateVideoResponse || {}).generatedSamples || resp.predictions || [])[0] || {};
        return { done: true, value: (sample.video && sample.video.uri) || sample.uri };
      }
      return {};
    }, null, onStatus, 'the video');
  } else if (job.provider === 'byteplus') {
    out = await pollUntil(async s => {
      const r = await getWithRetry(base + '/contents/generations/tasks/' + encodeURIComponent(safeTaskId(job.taskId)), { headers: { Authorization: 'Bearer ' + key.key } }, base, { signal: s });
      if (r && r.status === 'succeeded') return { done: true, value: r.content && r.content.video_url };
      if (r && r.status === 'failed') return { failed: 'failed' };
      return {};
    }, null, onStatus, 'the video');
  } else {
    setMediaJob(null);
    return false;
  }
  setMediaJob(null);
  replyMsg.status = '';
  replyMsg.text = out ? String(out) : 'Finished with no output';
  await save();
  renderChat();
  return true;
}
