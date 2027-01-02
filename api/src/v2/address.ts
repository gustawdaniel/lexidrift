// Angielskie "you" nie mówi, czy to tú, usted czy ustedes (du/Sie/ihr, ты/вы). Bez podpisu uczeń zgaduje,
// więc przy tłumaczeniu dopisujemy, do kogo się mówi — tylko gdy zależy od tego brakujące słowo.
export type Address = 'informal' | 'formal' | 'plural' | 'formalOrPlural';

const LABEL: Record<Address, string> = {
    informal: 'informal, to one person',
    formal: 'formal',
    plural: 'to several people',
    formalOrPlural: 'formal, or to several people',
};

const set = (words: string) => new Set(words.split(' '));
const WORDS: Record<string, Partial<Record<Address, Set<string>>>> = {
    es: {
        // z czasowników tylko formy, które nie znaczą nic innego; "está" albo "tiene" może mówić o kimś trzecim
        informal: set('tú tu tus te ti contigo tuyo tuya tuyos tuyas eres estás tienes quieres puedes sabes haces vienes dices'),
        formal: set('usted ud'),
        plural: set('ustedes uds vosotros vosotras vuestro vuestra vuestros vuestras'),
    },
    de: {
        informal: set('du dich dir dein deine deinen deinem deiner deines bist hast kannst willst musst weißt'),
        plural: set('euch euer eure euren eurem eurer eures'),
    },
    ru: {
        informal: set('ты тебя тебе тобой тобою твой твоя твоё твое твои твоего твоему твоим твоём твоем твою твоей твоих твоими'),
        formalOrPlural: set('вы вас вам вами ваш ваша ваше ваши вашего вашему вашим вашем вашу вашей ваших вашими'),
    },
};

const tokensOf = (text: string) => text.match(/\p{L}[\p{L}\p{M}]*/gu) ?? [];

export function addressOf(lang: string, sentence: string, answer: string, translation: string): Address | null {
    const you = /\b(you|yourself|yourselves)\b/i.test(translation);
    const your = /\byours?\b/i.test(translation);
    if (!WORDS[lang] || (!you && !your)) return null;
    const word = answer.toLowerCase();
    for (const [address, words] of Object.entries(WORDS[lang]) as [Address, Set<string>][]) if (words.has(word)) return address;

    // Słowa wieloznaczne (Sie = pan/pani albo oni, su = pana albo jego). Gdy w zdaniu ktoś jest już na "ty",
    // "you" z tłumaczenia dotyczy jego, a nie ćwiczonego słowa — wtedy nic nie dopisujemy.
    const all: string[] = tokensOf(sentence.replace('___', answer));
    const familiar = all.some((w) => WORDS[lang].informal!.has(w.toLowerCase()) || WORDS[lang].plural?.has(w.toLowerCase()));
    if (familiar || (lang === 'de' && word !== 'ihr' && all.includes('ihr'))) return null;
    if (lang === 'es' && (word === 'su' || word === 'sus') && your) return 'formal';
    if (lang === 'de') {
        if ((answer === 'Sie' || answer === 'Ihnen') && you) return 'formal';
        if (/^Ihr(e|en|em|er|es)?$/.test(answer) && your && (!you || all.includes('Sie'))) return 'formal';
        if (word === 'ihr' && you) return 'plural';
    }
    return null;
}

// Potoczne skróty, obok których istnieje pełna forma (hab/habe, щас/сейчас). Bez podpisu "Ich ___ zwei Äpfel" to zwykłe "habe":
// sędzia uznawał zadanie za zepsute, a korektor odrzucał każde nowe zdanie.
const CASUAL: Record<string, Set<string>> = {
    de: set('hab nix nich nen'),
    en: set("gonna wanna gotta kinda gimme lemme dunno ain't"),
    es: set('pa'),
    ru: set('щас ща чё'),
};
const CASUAL_LABEL = 'casual short form';

export function withCasual(lang: string, s: {sentence: string; answer: string; translation: string}): string {
    const word = s.answer.toLowerCase();
    if (!s.translation || s.translation.includes(CASUAL_LABEL) || !CASUAL[lang]?.has(word)) return s.translation;
    // "Hab Geduld!" to tryb rozkazujący, zwykła forma, a nie skrót od "habe"
    if (lang === 'de' && word === 'hab' && !tokensOf(s.sentence).some((w) => w.toLowerCase() === 'ich')) return s.translation;
    return `${s.translation} (${CASUAL_LABEL})`;
}

// Tłumaczenie, które widzi uczeń (i sędzia). Inne języki objaśnień same rozróżniają ty/pan albo opisują znaczenie.
export function withAddress(lang: string, nativeLang: string, s: {sentence: string; answer: string; translation: string}): string {
    const address = nativeLang === 'en' && lang !== 'en' ? addressOf(lang, s.sentence, s.answer, s.translation) : null;
    return address ? `${s.translation} (${LABEL[address]})` : withCasual(lang, s);
}

// Czy ćwiczone słowo samo wybiera formę zwracania się do kogoś — wtedy zdanie musi pokazać, do kogo się mówi
export function choosesAddress(lang: string, word: string): boolean {
    const w = word.toLowerCase();
    return Object.values(WORDS[lang] ?? {}).some((words) => words.has(w)) || (lang === 'de' && ['Sie', 'Ihnen', 'Ihr', 'ihr'].includes(word));
}
