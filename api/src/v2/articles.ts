// Świeże tematy do odcinków: kanały RSS/Atom i treść artykułów. Adresy w kanałach podają obcy ludzie,
// więc pobieramy tylko z publicznego internetu (nigdy z sieci serwera) i traktujemy tekst jako dane.
import {lookup} from 'node:dns/promises';
import {BlockList, isIPv6} from 'node:net';

export interface Article {source: string; title: string; url: string; summary: string; published: Date | null}

const FEEDS: [string, string][] = [
    ['Hacker News', 'https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=30'],
    ['Lobsters', 'https://lobste.rs/rss'],
    ['Ars Technica', 'https://feeds.arstechnica.com/arstechnica/index'],
    ['Quanta Magazine', 'https://www.quantamagazine.org/feed/'],
    ['The Conversation', 'https://theconversation.com/global/articles.atom'],
    ['BBC Science', 'https://feeds.bbci.co.uk/news/science_and_environment/rss.xml'],
];
const MAX_BYTES = 2_000_000;
const MAX_AGE_MS = 10 * 86_400_000;

const internal = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) internal.addSubnet(net, bits, 'ipv4');

export function isPublicAddress(ip: string): boolean {
    if (!isIPv6(ip)) return !internal.check(ip, 'ipv4');
    // z IPv6 przepuszczamy tylko zwykłe adresy globalne (2000::/3), bez tuneli niosących IPv4
    return /^[23]/.test(ip) && !/^(2002|64):/i.test(ip) && !/^2001:0?:/i.test(ip);
}

async function assertPublic(url: URL): Promise<void> {
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('unsupported address');
    const found = await lookup(url.hostname.replace(/^\[|\]$/g, ''), {all: true});
    if (!found.length || !found.every((a) => isPublicAddress(a.address))) throw new Error('address is not public');
}

export async function fetchPublic(address: string): Promise<string> {
    let url = new URL(address);
    for (let hop = 0; hop < 5; hop++) {
        await assertPublic(url);
        const res = await fetch(url, {redirect: 'manual', headers: {'User-Agent': 'LexiDrift/1.0'}, signal: AbortSignal.timeout(15_000)});
        const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
        if (next) {
            await res.body?.cancel();
            url = new URL(next, url);
            continue;
        }
        if (!res.ok || !res.body || !/html|xml|json|text/.test(res.headers.get('content-type') ?? 'text')) throw new Error(`cannot read page: ${res.status}`);
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
            chunks.push(chunk);
            if ((size += chunk.length) > MAX_BYTES) break;
        }
        return Buffer.concat(chunks).toString('utf8');
    }
    throw new Error('too many redirects');
}

const ENTITIES: Record<string, string> = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”'};
const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? all;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
});

export function plainText(markup: string): string {
    let m = markup.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|nav|header|footer|aside|form|svg|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ');
    for (const tag of ['article', 'main', 'body']) {
        const start = m.search(new RegExp(`<${tag}\\b`, 'i'));
        const end = m.toLowerCase().lastIndexOf(`</${tag}`);
        if (start >= 0 && end - start > 500) {
            m = m.slice(start, end);
            break;
        }
    }
    return decode(m.replace(/<\/?(p|div|li|h[1-6]|br|tr|pre|blockquote)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' '))
        .replace(/[ \t\r\f\v]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}

export function parseFeed(source: string, raw: string): Article[] {
    const date = (s: string) => (Number.isNaN(Date.parse(s)) ? null : new Date(s));
    if (raw.trimStart().startsWith('{')) {
        const {hits} = JSON.parse(raw) as {hits: {title?: string; url?: string; created_at?: string}[]};
        return hits.flatMap((h) => (h.title && h.url ? [{source, title: h.title, url: h.url, summary: '', published: date(h.created_at ?? '')}] : []));
    }
    return [...raw.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/g)].flatMap(([, , body]) => {
        const field = (...names: string[]) => {
            for (const n of names) {
                const hit = new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`).exec(body);
                if (hit) return hit[1].startsWith('<![CDATA[') ? hit[1].slice(9).replace(/\]\]>\s*$/, '') : decode(hit[1]);
            }
            return '';
        };
        const links = [...body.matchAll(/<link\b([^>]*)\/?>/g)].map((l) => l[1]).filter((a) => /href=/.test(a) && !/rel="(?!alternate)/.test(a));
        const url = (decode(/href="([^"]+)"/.exec(links[0] ?? '')?.[1] ?? '') || field('link')).trim();
        const title = plainText(field('title')).replace(/\s+/g, ' ');
        return title && url ? [{source, title, url, summary: plainText(field('description', 'summary', 'content')).slice(0, 400), published: date(field('pubDate', 'published', 'updated'))}] : [];
    });
}

// Świeże artykuły ze wszystkich źródeł; niedziałające źródło pomijamy
export async function freshArticles(used: Set<string>, now = Date.now()): Promise<Article[]> {
    const lists = await Promise.allSettled(FEEDS.map(async ([name, url]) => parseFeed(name, await fetchPublic(url)).slice(0, 25)));
    lists.forEach((l, i) => l.status === 'rejected' && console.warn(`[episodes] source ${FEEDS[i][0]} skipped:`, String(l.reason)));
    const seen = new Set(used);
    return lists.flatMap((l) => (l.status === 'fulfilled' ? l.value : [])).filter((a) => {
        if (seen.has(a.url) || (a.published && now - a.published.getTime() > MAX_AGE_MS)) return false;
        seen.add(a.url);
        return true;
    });
}
