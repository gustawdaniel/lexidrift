import {expect, it} from 'vitest';
import {mixItems} from './contrastOrder';

const items = ['den', 'den', 'den', 'dem', 'dem', 'dem'].map((answer, i) => ({gapped: `${i} ___`, answer, translation: ''}));

it('gives no key away: every order with both words is about equally likely (reported: always 1212)', () => {
    const seen = new Map<string, number>();
    const N = 14_000;
    let sameAsPrevious = 0;
    for (let i = 0; i < N; i++) {
        const mixed = mixItems(items, ['den', 'dem']);
        expect(new Set(mixed.map((m) => m.gapped)).size).toBe(4);
        const key = mixed.map((m) => (m.answer === 'den' ? 1 : 2)).join('');
        seen.set(key, (seen.get(key) ?? 0) + 1);
        sameAsPrevious += Number(key[0] === key[1]);
    }
    expect(seen.size).toBe(14); // 16 układów bez 1111 i 2222
    for (const n of seen.values()) expect(n).toBeGreaterThan(N / 14 * 0.8);
    expect(sameAsPrevious / N).toBeGreaterThan(0.38); // przy "na przemian" było 0
});

it('copes with few sentences for one word', () => {
    const mixed = mixItems(items.slice(2), ['den', 'dem']);
    expect(mixed.filter((m) => m.answer === 'den')).toHaveLength(1);
    expect(mixed).toHaveLength(4);
});
