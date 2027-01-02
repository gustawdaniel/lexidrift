import type {ContrastItem} from './ai';
import {normalize} from './compare';

const CONTRAST_ITEMS = 4;

// Losowy układ odpowiedzi: każdy, w którym oba słowa są choć raz, jest równie prawdopodobny. Stałe "na przemian" (i stałe
// "po równo") było kluczem: wystarczyło znać pierwszą odpowiedź, żeby nie czytać reszty zdań.
export function mixItems(items: ContrastItem[], words: [string, string], random: () => number = Math.random): ContrastItem[] {
    const shuffled = (list: ContrastItem[]) => list.map((it) => ({it, at: random()})).sort((a, b) => a.at - b.at).map(({it}) => it);
    const pools = words.map((w) => shuffled(items.filter((i) => normalize(i.answer) === normalize(w))));
    const size = Math.min(CONTRAST_ITEMS, pools[0].length + pools[1].length);
    const orders = Array.from({length: 2 ** size}, (_, n) => Array.from({length: size}, (_, i) => (n >> i) & 1)).filter((order) => {
        const seconds = order.reduce((a, b) => a + b, 0);
        return seconds >= 1 && size - seconds >= 1 && seconds <= pools[1].length && size - seconds <= pools[0].length;
    });
    const order = orders[Math.floor(random() * orders.length)] ?? [];
    return order.map((which) => pools[which].pop()!);
}
