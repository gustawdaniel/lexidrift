// Mapa strony dla wyszukiwarek: strona główna, listy frekwencyjne i wszystkie podstrony słów.
import {getDefinitions, wordPath} from '../lib/definitions';
import {getWords} from '../lib/mongo';
import {languages} from '../lib/languages';

const SITE = 'https://lexidrift.com';
const PAGE_SIZE = 1000; // jak w src/pages/{lang}/[...page].astro

export async function GET() {
    const paths = ['/', '/methods/', '/words/', '/legal/', '/partners/'];
    for (const lang of languages) {
        const pages = Math.ceil((await getWords({lang})).length / PAGE_SIZE);
        for (let i = 1; i <= pages; i++) paths.push(i === 1 ? `/${lang}/` : `/${lang}/${i}/`);
    }
    for (const d of await getDefinitions()) paths.push(wordPath(d.lang, d.word));

    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths
        .map((p) => `  <url><loc>${SITE}${p.replace(/&/g, '&amp;')}</loc></url>`)
        .join('\n')}\n</urlset>\n`;
    return new Response(body, {headers: {'Content-Type': 'application/xml'}});
}
