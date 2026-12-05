// Ćwiczenia i ocena odpowiedzi przez tani model (domyślnie gpt-4o-mini).
import {config} from '../config';

const LANG_NAMES: Record<string, string> = {
    en: 'English', de: 'German', es: 'Spanish', pl: 'Polish', ru: 'Russian',
};

export function langName(code: string): string {
    return LANG_NAMES[code] ?? code;
}

async function chatJson<T>(system: string, user: string): Promise<T> {
    if (!config.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not configured on the API');
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${config.OPENAI_API_KEY}`},
        body: JSON.stringify({
            model: config.AI_MODEL,
            temperature: 0.7,
            response_format: {type: 'json_object'},
            messages: [{role: 'system', content: system}, {role: 'user', content: user}],
        }),
    });
    if (!res.ok) throw new Error(`AI request failed: ${res.status} ${(await res.text()).slice(0, 300)}`);
    const data = await res.json() as { choices: { message: { content: string } }[] };
    return JSON.parse(data.choices[0].message.content) as T;
}

export interface ClozeExercise {
    sentence: string;     // zdanie w języku nauki z "___" w miejscu słowa
    answer: string;       // forma, która pasuje w lukę
    translation: string;  // tłumaczenie całego zdania na język ojczysty
    hint: string;         // krótka podpowiedź w języku ojczystym (bez zdradzania odpowiedzi)
}

export async function generateCloze(word: string, lang: string, nativeLang: string, meaning: string): Promise<ClozeExercise> {
    return chatJson<ClozeExercise>(
        'You create short vocabulary exercises for a language learner. Reply with JSON only.',
        `Write one natural, everyday ${langName(lang)} sentence (max 14 words) that uses the word "${word}" (meaning: ${meaning}).
Replace the word (in the form used in the sentence) with "___".
Return JSON: {"sentence": "...", "answer": "<exact form removed>", "translation": "<sentence translated to ${langName(nativeLang)}>", "hint": "<one short hint in ${langName(nativeLang)}, do not reveal the answer>"}.
Use simple vocabulary around the target word.`,
    );
}

export interface AnswerVerdict {
    correct: boolean;     // poprawne (dopuszczalne literówki w akcentach, synonimy pasujące do znaczenia)
    feedback: string;     // jedno-dwa zdania w języku ojczystym: co było nie tak / dlaczego
    correctForm: string;  // poprawna odpowiedź
}

export async function judgeAnswer(params: {
    lang: string; nativeLang: string; expected: string; answer: string; prompt: string;
}): Promise<AnswerVerdict> {
    return chatJson<AnswerVerdict>(
        'You are a precise but kind language tutor. Reply with JSON only.',
        `The learner studies ${langName(params.lang)}. Task shown to them: "${params.prompt}".
Expected answer: "${params.expected}". Learner answered: "${params.answer}".
Accept the answer if it is a correct ${langName(params.lang)} word or form with the same meaning in this context (ignore case and minor accent mistakes). Reject other words, wrong forms that change meaning, or different languages.
Return JSON: {"correct": true|false, "feedback": "<max 2 short sentences in ${langName(params.nativeLang)}; if wrong explain the difference or give a memory hook>", "correctForm": "<best correct answer>"}.`,
    );
}

// Porównanie bez AI: wielkość liter, akcenty i interpunkcja nie mają znaczenia
export function normalize(text: string): string {
    return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N} ]/gu, '').replace(/\s+/g, ' ').trim();
}

export function quickMatch(answer: string, expected: string): boolean {
    const a = normalize(answer);
    if (!a) return false;
    return expected.split(/[,/;]/).map(normalize).filter(Boolean).includes(a);
}
