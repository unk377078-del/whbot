// Polymorphic Message Engine - Anti-Ban Multi-Layer Message & Media Mutator
// Generates unique visual formatting, phrasing, synonyms, bullet styles, and hashes for every single message.

const SYNONYMS = [
    // عروض وتخفيضات
    {
        words: ['عروض اليوم', 'عروضنا اليوم', 'أقوى العروض', 'عروض حصرية', 'تخفيضات وعروض اليوم', 'عروضنا المميزة اليوم'],
        match: /\b(عروض اليوم|عروضنا اليوم|أقوى العروض|عروض حصرية|تخفيضات وعروض اليوم)\b/gi
    },
    {
        words: ['عرض خاص', 'عرض مميز', 'عرض حصري', 'فرصة مميزة'],
        match: /\b(عرض خاص|عرض مميز|عرض حصري|فرصة مميزة)\b/gi
    },
    {
        words: ['عروض', 'خصومات', 'تخفيضات', 'أقوى العروض'],
        match: /\b(عروض|خصومات|تخفيضات)\b/gi
    },

    // الأسعار
    {
        words: ['أسعار اليوم', 'جدول الأسعار اليومي', 'قائمة الأسعار اليوم', 'أسعارنا المحدثة اليوم', 'أسعار اليوم المحدثة'],
        match: /\b(أسعار اليوم|جدول الأسعار|قائمة الأسعار|أسعارنا اليوم)\b/gi
    },
    {
        words: ['الأسعار', 'قائمة الأسعار', 'جدول الأسعار', 'أسعارنا'],
        match: /\b(الأسعار|الاسعار)\b/gi
    },
    {
        words: ['ممتازة', 'مميزة', 'تنافسية', 'خاصة جداً'],
        match: /\b(ممتازة|ممتازه|مميزة|مميزه|تنافسية)\b/gi
    },

    // التواصل والطلب
    {
        words: ['للتواصل والاستفسار', 'للطلب والحجز المباشر', 'للاستفسار وتأكيد الأوردر', 'للتواصل معنا وطلب الكمية'],
        match: /\b(للتواصل والاستفسار|للحجز والاستفسار|للطلب والاستفسار|للتواصل والطلب)\b/gi
    },
    {
        words: ['للتواصل', 'للطلب والتواصل', 'للتواصل معنا', 'لخدمتك والتواصل'],
        match: /\b(للتواصل|للتواصل معنا)\b/gi
    },
    {
        words: ['للطلب', 'للحجز', 'لتأكيد طلبك', 'لطلب الأوردر'],
        match: /\b(للطلب|للطلبات|للحجز)\b/gi
    },
    {
        words: ['كلمنا', 'تواصل معنا', 'ابعتلنا رسالة', 'راسلنا مباشرة'],
        match: /\b(اتصل بنا|كلمنا|تواصل معنا|ابعتلنا)\b/gi
    },

    // الجودة والمنتجات
    {
        words: ['طازة يومياً', 'فريش وطازجة', 'طازة أول بأول', 'فريش'],
        match: /\b(طازة|طازجة|فريش)\b/gi
    },
    {
        words: ['أعلى جودة', 'جودة ممتازة مضمونة', 'أفضل جودة', 'نخب أول عالي الجودة'],
        match: /\b(أعلى جودة|أفضل جودة|جودة عالية|جودة ممتازة)\b/gi
    },
    {
        words: ['التوصيل متاح', 'خدمة التوصيل السريع متاحة', 'متاح التوصيل فوري', 'التوصيل متاح لجميع الأماكن'],
        match: /\b(التوصيل|خدمة التوصيل|الشحن)\b/gi
    },
    {
        words: ['سريعاً', 'في أسرع وقت', 'فوري', 'بدون تأخير'],
        match: /\b(فوري|سريع|في أسرع وقت)\b/gi
    },

    // التحيات والنداء
    {
        words: ['أهلاً بك', 'مرحباً بك', 'يسعدنا تواصلكم', 'يا هلا بيك'],
        match: /\b(أهلاً بك|اهلا بك|مرحباً بك|مرحبا بك)\b/gi
    },
    {
        words: ['يا فندم', 'يا غالي', 'عميلنا العزيز', 'أخونا الكريم'],
        match: /\b(يا غالي|يافندم|يا فندم|أستاذنا|عميلنا العزيز)\b/gi
    }
];

const GREETINGS = [
    'صباح الخير والبركة 🌸',
    'أهلاً وسهلاً بحضرتك ✨',
    'مساء الورد والياسمين 🌿',
    'السلام عليكم ورحمة الله 🤝',
    'تحياتنا الطيبة لك يا غالي 💫',
    'يسعد أوقاتك بكل خير 🌟',
    'يا هلا بيك وبكل طلباتك 📦',
    'تحياتنا لحضرتك ونتمنى لك يوم سعيد 🌺'
];

const SIGN_OFFS = [
    'مع تحياتنا وتمنياتنا لك بيوم سعيد ومبارك 🌿',
    'دمتم بخير وصحة وعافية، ويسعدنا دائماً خدمتكم ✨',
    'تحيات إدارة المبيعات، ومتاحون دائماً لخدمتكم 🤝',
    'يومك مبارك وسعيد إن شاء الله، وفي انتظارك 🌸',
    'سعداء دائماً بثقتكم وطلبكم على رأسنا دائماً 💫',
    'بالهنا والشفا مقدماً ونسعد بتواصلكم في أي وقت 👍'
];

const DIVIDERS = [
    '────────────────────',
    '~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~ ~',
    '••••••••••••••••••••',
    '════════════════════',
    '┈ ┈ ┈ ┈ ┈ ┈ ┈ ┈ ┈ ┈'
];

const BULLET_SETS = [
    ['🔹', '🔹'],
    ['🔸', '🔸'],
    ['✦', '✦'],
    ['▫️', '▫️'],
    ['▪️', '▪️'],
    ['⭐', '⭐'],
    ['✔️', '✔️'],
    ['•', '•']
];

const ZERO_WIDTH_CHARS = ['\u200B', '\u200C', '\u200D', '\uFEFF'];

class PolymorphicEngine {
    // 1. Spintax resolution {option1|option2}
    static resolveSpintax(text) {
        if (!text) return '';
        const spintaxRegex = /\{([^{}]+)\}/g;
        let result = text;
        let match;

        while ((match = spintaxRegex.exec(result)) !== null) {
            const fullMatch = match[0];
            const content = match[1];
            if (content.includes('|')) {
                const options = content.split('|');
                const chosen = options[Math.floor(Math.random() * options.length)].trim();
                result = result.replace(fullMatch, chosen);
                spintaxRegex.lastIndex = 0;
            }
        }
        return result;
    }

    // 2. Smart Arabic Synonym Replacement
    static mutateSynonyms(text) {
        if (!text) return text;
        let result = text;

        for (const item of SYNONYMS) {
            if (item.match.test(result)) {
                // 65% chance to swap synonym for natural variance
                if (Math.random() < 0.65) {
                    const chosen = item.words[Math.floor(Math.random() * item.words.length)];
                    result = result.replace(item.match, chosen);
                }
            }
        }
        return result;
    }

    // 3. Bullet points and list marker mutation
    static mutateBulletPoints(text) {
        if (!text) return text;
        const chosenBulletSet = BULLET_SETS[Math.floor(Math.random() * BULLET_SETS.length)];
        const bulletIcon = chosenBulletSet[0];

        // Replace common bullet symbols like -, *, •, 🔹, 🔸 at the beginning of lines
        const lines = text.split('\n');
        const mutatedLines = lines.map(line => {
            const trimmed = line.trim();
            if (/^[-*•🔹🔸▪️▫️✦]\s*/.test(trimmed)) {
                return line.replace(/^(\s*)[-*•🔹🔸▪️▫️✦]\s*/, `$1${bulletIcon} `);
            }
            return line;
        });

        return mutatedLines.join('\n');
    }

    // 4. Visual Layout Framing (Openings, Dividers, Closings)
    static frameLayout(text, contact = {}, options = {}) {
        if (!text) return text;

        const isGroup = contact.is_group === 1;
        const name = contact.name && contact.name.trim() && !contact.name.includes('@') ? contact.name.trim() : '';

        let opening = '';
        let closing = '';

        // Add dynamic opening if user didn't already write an explicit salutation
        const hasExistingGreeting = /^(صباح|مساء|السلام|أهلاً|اهلا|مرحبا|تحيات|يا هلا)/i.test(text.trim());
        if (!hasExistingGreeting && !isGroup && options.includeGreeting !== false) {
            const rawGreeting = GREETINGS[Math.floor(Math.random() * GREETINGS.length)];
            if (name && Math.random() < 0.6) {
                opening = `${rawGreeting} أ/ ${name}\n`;
            } else {
                opening = `${rawGreeting}\n`;
            }
        }

        // Add dynamic closing if not present
        const hasExistingClosing = /(مع تحيات|دمتم بخير|تحياتنا|يومك مبارك|في أمان الله|شكراً لكم)/i.test(text.trim());
        if (!hasExistingClosing && options.includeClosing !== false) {
            const rawClosing = SIGN_OFFS[Math.floor(Math.random() * SIGN_OFFS.length)];
            const divider = DIVIDERS[Math.floor(Math.random() * DIVIDERS.length)];
            closing = `\n${divider}\n${rawClosing}`;
        }

        return (opening + text + closing).trim();
    }

    // 5. Invisible Zero-Width Salt
    static injectInvisibleSalt(text) {
        if (!text) return text;
        const words = text.split(' ');
        if (words.length <= 1) {
            return text + ZERO_WIDTH_CHARS[Math.floor(Math.random() * ZERO_WIDTH_CHARS.length)];
        }

        const mutated = words.map((w, idx) => {
            if (idx > 0 && Math.random() < 0.40) {
                const char = ZERO_WIDTH_CHARS[Math.floor(Math.random() * ZERO_WIDTH_CHARS.length)];
                return char + w;
            }
            return w;
        });

        const tailSalt = ZERO_WIDTH_CHARS[Math.floor(Math.random() * ZERO_WIDTH_CHARS.length)] +
                         ZERO_WIDTH_CHARS[Math.floor(Math.random() * ZERO_WIDTH_CHARS.length)];

        return mutated.join(' ') + tailSalt;
    }

    // 6. Complete Polymorphic Transform Pipeline for Message
    static transform(rawText, contact = {}, options = {}) {
        if (!rawText) return '';

        // Step 1: Base placeholders
        let processed = this.resolveSpintax(rawText);

        const isGroup = contact.is_group === 1;
        const rawName = contact.name && contact.name.trim() ? contact.name.trim() : '';
        const name = rawName || (isGroup ? 'أعضاء المجموعة' : '');
        const phone = contact.phone || '';
        const tag = contact.tag || '';
        const timeNow = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
        const days = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
        const today = days[new Date().getDay()];

        processed = processed
            .replace(/\{الاسم\}/g, name)
            .replace(/\{name\}/gi, name)
            .replace(/\{الهاتف\}/g, phone)
            .replace(/\{phone\}/gi, phone)
            .replace(/\{التصنيف\}/g, tag)
            .replace(/\{tag\}/gi, tag)
            .replace(/\{الوقت\}/g, timeNow)
            .replace(/\{اليوم\}/g, today);

        // Step 2: Synonym mutation (paraphrasing)
        if (options.mutateSynonyms !== false) {
            processed = this.mutateSynonyms(processed);
        }

        // Step 3: Bullet points mutation
        if (options.mutateBullets !== false) {
            processed = this.mutateBulletPoints(processed);
        }

        // Step 4: Framing with opening & closing (if full polymorphism is active)
        if (options.fullPolymorphism) {
            processed = this.frameLayout(processed, contact, options);
        }

        // Step 5: Invisible Zero-Width Salt
        processed = this.injectInvisibleSalt(processed);

        return processed;
    }

    // 7. Mutate Image/Media Buffer to guarantee unique SHA-256 hash per send
    static mutateMediaBuffer(buffer) {
        if (!buffer || !Buffer.isBuffer(buffer)) return buffer;
        const salt = Buffer.from(`\n#WHBOT_IMG_SALT_${Date.now()}_${Math.random()}`);
        return Buffer.concat([buffer, salt]);
    }
}

module.exports = PolymorphicEngine;
