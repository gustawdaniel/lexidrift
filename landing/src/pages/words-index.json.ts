// Statyczny indeks wszystkich zdefiniowanych słówek (generowany przy buildzie dla wyszukiwarki /words/).
import {getDefinitions, partOfSpeech, wordPath} from '../lib/definitions';

export async function GET() {
	const defs = await getDefinitions();
	// kompaktowy format kolumnowy: [lang, word, rank, en, pl, pos, path]
	const items = defs.map((d) => [
		d.lang,
		d.word,
		d.rank,
		d.lang === 'en' ? (d.translation.pl ?? '') : (d.translation.en ?? ''),
		d.lang === 'pl' ? '' : (d.translation.pl ?? ''),
		partOfSpeech(d) ?? '',
		wordPath(d.lang, d.word),
	]);
	return new Response(JSON.stringify({total: items.length, items}), {
		headers: {'Content-Type': 'application/json; charset=utf-8'},
	});
}
