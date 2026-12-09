import { describe, expect, it } from 'vitest';
import {
	JCUKEN_EXTRAS,
	JCUKEN_ROWS,
	PHONETIC_EXTRAS,
	PHONETIC_ROWS,
	applyInsertedText,
	convertAsciiBeforeCursor,
	deleteBeforeCursor,
	insertAtCursor,
	type RuKeyboardMode
} from './russianKeyboard';

function typeWord(input: string, mode: RuKeyboardMode): string {
	let value = '';
	let cursor = 0;
	for (const ch of input) {
		const res = applyInsertedText(value, cursor, cursor, ch, mode);
		if (res.changed) {
			value = res.value;
			cursor = res.cursor;
		} else {
			value = value.slice(0, cursor) + ch + value.slice(cursor);
			cursor += ch.length;
		}
	}
	return value;
}

describe('russianKeyboard layouts', () => {
	it('contains all 33 Russian letters in both phonetic and jcuken layouts without duplicates', () => {
		const expected = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'.split('').sort().join('');
		const phonetic = [...PHONETIC_ROWS.flat(), ...PHONETIC_EXTRAS].map((k) => k.lower).sort().join('');
		const jcuken = [...JCUKEN_ROWS.flat(), ...JCUKEN_EXTRAS].map((k) => k.lower).sort().join('');
		expect(phonetic).toBe(expected);
		expect(jcuken).toBe(expected);
	});
});

describe('phonetic (TypeIt) mapping', () => {
	it('maps words like russian.typeit.org', () => {
		expect(typeWord('privet', 'phonetic')).toBe('привет');
		expect(typeWord('xorowo', 'phonetic')).toBe('хорошо');
		expect(typeWord('qbloko', 'phonetic')).toBe('яблоко');
		expect(typeWord("'izn;", 'phonetic')).toBe('жизнь');
		expect(typeWord('helovek', 'phonetic')).toBe('человек');
		expect(typeWord(']uka', 'phonetic')).toBe('щука');
		expect(typeWord('l[bl[', 'phonetic')).toBe('люблю');
		expect(typeWord('\\to', 'phonetic')).toBe('это');
		expect(typeWord('vs`', 'phonetic')).toBe('всё');
		expect(typeWord('ob=ekt', 'phonetic')).toBe('объект');
	});

	it('preserves uppercase and passes through existing Cyrillic and punctuation', () => {
		expect(typeWord('Privet, мир!', 'phonetic')).toBe('Привет, мир!');
		expect(typeWord('Q W H : " { } | ~ +', 'phonetic')).toBe('Я Ш Ч Ь Ж Ю Щ Э Ё Ъ');
	});
});

describe('jcuken mapping', () => {
	it('maps standard Russian keyboard positions', () => {
		expect(typeWord('ghbdtn', 'jcuken')).toBe('привет');
		expect(typeWord('vjcrdf', 'jcuken')).toBe('москва');
		expect(typeWord('k.,k.', 'jcuken')).toBe('люблю');
		expect(typeWord('`k]r', 'jcuken')).toBe('ёлък');
	});
});

describe('translit digraph mapping', () => {
	it('converts common Russian words with digraphs cleanly', () => {
		expect(typeWord('privet', 'translit')).toBe('привет');
		expect(typeWord('horosho', 'translit')).toBe('хорошо');
		expect(typeWord('chelovek', 'translit')).toBe('человек');
		expect(typeWord("zhizn'", 'translit')).toBe('жизнь');
		expect(typeWord('shchuka', 'translit')).toBe('щука');
		expect(typeWord("schast'e", 'translit')).toBe('счастье');
		expect(typeWord('novye', 'translit')).toBe('новые');
		expect(typeWord('lyublyu', 'translit')).toBe('люблю');
		expect(typeWord('yabloko', 'translit')).toBe('яблоко');
		expect(typeWord('vsyo', 'translit')).toBe('всё');
		expect(typeWord('jeto', 'translit')).toBe('это');
		expect(typeWord("ob''ekt", 'translit')).toBe('объект');
		expect(typeWord("s\"est'", 'translit')).toBe('съесть');
		expect(typeWord('Shchuka', 'translit')).toBe('Щука');
		expect(typeWord('Yabloko', 'translit')).toBe('Яблоко');
	});

	it('handles IME fallback conversion before cursor without breaking surrounding text', () => {
		const res = convertAsciiBeforeCursor('приveт', 5, 'translit');
		expect(res).toEqual({ value: 'привет', cursor: 5, changed: true });

		const sh = convertAsciiBeforeCursor('хороshо', 6, 'translit');
		expect(sh).toEqual({ value: 'хорошо', cursor: 5, changed: true });

		// kolejne literki w trybie IME po jednej literze
		const step1 = convertAsciiBeforeCursor('хороs', 5, 'translit');
		expect(step1).toEqual({ value: 'хорос', cursor: 5, changed: true });
		const step2 = convertAsciiBeforeCursor(step1.value + 'h', 6, 'translit');
		expect(step2).toEqual({ value: 'хорош', cursor: 5, changed: true });
	});
});

describe('cursor helpers', () => {
	it('inserts and deletes at arbitrary cursor positions', () => {
		expect(insertAtCursor('првет', 2, 2, 'и')).toEqual({ value: 'привет', cursor: 3 });
		expect(insertAtCursor('привет', 0, 3, 'со')).toEqual({ value: 'совет', cursor: 2 });
		expect(deleteBeforeCursor('привет', 3, 3)).toEqual({ value: 'првет', cursor: 2 });
		expect(deleteBeforeCursor('привет', 1, 4)).toEqual({ value: 'пет', cursor: 1 });
		expect(deleteBeforeCursor('привет', 0, 0)).toEqual({ value: 'привет', cursor: 0 });
	});
});
