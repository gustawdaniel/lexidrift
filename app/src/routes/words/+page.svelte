<script lang="ts">
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import DictionarySearch from "#lib/ui/DictionarySearch.svelte";
	import { LANGS, statsWordUrl, wordUrl, type Lang } from '#lib/langs.js';
	import { calib, days, groupBy, median, num, pc, secs, signed, type CardRow } from '#lib/stats/log.js';
	import WithLog from '#lib/ui/stats/WithLog.svelte';
	import { stats } from '#lib/stats/state.svelte.js';

	// Każde słowo osobno: odpowiedzi w wybranym okresie + aktualny stan FSRS.
	let query = $state('');
	let languages = $state<Lang[]>([...LANGS]);
	export const snapshot = {
		capture: () => ({query, languages: [...languages]}),
		restore: (state: {query: string; languages: Lang[]}) => { query = state.query; languages = state.languages; }
	};
	let sortKey = $state<string>('wrong');
	let asc = $state(false);
	let limit = $state(100);

	interface Row {
		key: string;
		word: string;
		lang: string;
		rank: number | null;
		n: number;
		wrong: number;
		acc: number | null;
		med: number | null;
		hints: number;
		surplus: number | null;
		reviews: number;
		S: number | null;
		D: number | null;
		R: number | null;
		lapses: number | null;
		due: number | null;
	}

	const rows = $derived.by((): Row[] => {
		const log = stats.log;
		if (!log) return [];
		const active = new Set(stats.activeLangs);
		const cards = new Map<number, CardRow>(log.cards.map((c) => [c.wi, c]));
		const answers = groupBy(stats.answers, (a) => a.wi);
		const ids = new Set([...answers.keys(), ...log.cards.filter((c) => active.has(c.lang)).map((c) => c.wi)]);
		return [...ids].map((wi) => {
			const a = answers.get(wi) ?? [];
			const c = cards.get(wi);
			const cal = calib(a.filter((x) => x.committed && x.R !== null));
			const timed = a.filter((x) => x.ok && x.ms).map((x) => x.ms!);
			const first = a[0] ?? c!;
			return {
				key: String(wi),
				word: first.word,
				lang: first.lang,
				rank: first.rank,
				n: a.length,
				wrong: a.filter((x) => !x.ok).length,
				acc: a.length ? a.filter((x) => x.ok).length / a.length : null,
				med: median(timed),
				hints: a.filter((x) => x.hint > 0).length,
				surplus: cal.n ? cal.surplus : null,
				reviews: cal.n,
				S: c?.S ?? null,
				D: c?.D ?? null,
				R: c?.R ?? null,
				lapses: c?.lapses ?? null,
				due: c?.due ?? null
			};
		});
	});

	const columns: { key: keyof Row; label: string; hint: string }[] = [
		{ key: 'rank', label: 'rank', hint: 'position on the frequency list' },
		{ key: 'n', label: 'answers', hint: 'answers in the period' },
		{ key: 'wrong', label: 'wrong', hint: 'wrong answers in the period' },
		{ key: 'acc', label: 'correct', hint: 'share correct (all attempts)' },
		{ key: 'med', label: 'time', hint: 'median time of correct answers' },
		{ key: 'hints', label: 'hints', hint: 'answers with a hint' },
		{ key: 'surplus', label: 'vs expected', hint: 'recalled − FSRS expected, over first-try reviews' },
		{ key: 'S', label: 'lasts', hint: 'stability S: days until recall drops to 90%' },
		{ key: 'D', label: 'difficulty', hint: 'FSRS difficulty D, 1–10' },
		{ key: 'R', label: 'recall now', hint: 'predicted recall now' },
		{ key: 'lapses', label: 'forgotten', hint: 'times forgotten after learning' },
		{ key: 'due', label: 'next', hint: 'next review' }
	];

	const shown = $derived.by(() => {
		const q = query.trim().toLowerCase();
		const filtered = q ? rows.filter((r) => r.word.toLowerCase().includes(q)) : rows;
		const k = sortKey as keyof Row;
		return [...filtered].sort((a, b) => {
			const x = a[k];
			const y = b[k];
			if (x === null || x === undefined) return 1;
			if (y === null || y === undefined) return -1;
			const d = typeof x === 'string' ? x.localeCompare(String(y)) : (x as number) - (y as number);
			return asc ? d : -d;
		});
	});

	function sortBy(k: string) {
		if (sortKey === k) asc = !asc;
		else {
			sortKey = k;
			asc = k === 'word' || k === 'rank' || k === 'surplus' || k === 'acc' || k === 'S' || k === 'R' || k === 'due';
		}
	}
	const arrow = (k: string) => (sortKey === k ? (asc ? ' ↑' : ' ↓') : '');
	const dueFmt = (t: number | null) => {
		if (t === null) return '—';
		const d = Math.round((t - Date.now()) / 86_400_000);
		return d <= 0 ? 'today' : `${d}d`;
	};
</script>

<DictionarySearch bind:query bind:languages />
<WithLog>
<a class="btn-quiet mb-3 inline-flex" href="/grammar">Grammar practice · Pronouns and German particles</a>
<div class="mb-3 flex flex-wrap items-center gap-2">
	<h2 class="font-semibold">Your learning history</h2>
	<span class="text-xs text-faint sm:ml-auto">{shown.length} words. Click a column to sort, a word to open its history.</span>
</div>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="table-scroll rounded-2xl border border-line bg-panel px-4 py-2 sm:px-6" tabindex="0" role="region" aria-label="Words statistics">
	<table class="data-table">
		<thead>
			<tr>
				<th class="sticky left-0 z-10 bg-panel text-left" aria-sort={sortKey === 'word' ? (asc ? 'ascending' : 'descending') : 'none'}>
					<button onclick={() => sortBy('word')}>word{arrow('word')}</button>
				</th>
				{#each columns as c (c.key)}
					<th title={c.hint} aria-sort={sortKey === c.key ? (asc ? 'ascending' : 'descending') : 'none'}>
						<button onclick={() => sortBy(c.key)}>{c.label}{arrow(c.key)}</button>
					</th>
				{/each}
			</tr>
		</thead>
		<tbody>
			{#each shown.slice(0, limit) as r (r.key)}
				<tr class="group hover:bg-sunken">
					<td class="sticky left-0 z-10 bg-panel text-left group-hover:bg-sunken">
						<a href={statsWordUrl(r.lang, r.word)} class="hover:text-accent hover:underline" title="Your learning history of this word"><LangBadge lang={r.lang as Lang} /> {r.word}</a>
						<a href={wordUrl(r.lang, r.word)} target="_blank" rel="noopener noreferrer" class="ml-1 text-xs text-faint opacity-60 group-hover:opacity-100 hover:text-accent" title="Open definition on lexidrift.com">↗</a>
					</td>
					<td class="text-faint">{r.rank ?? '—'}</td>
					<td>{r.n}</td>
					<td class={r.wrong ? 'text-bad' : 'text-faint'}>{r.wrong}</td>
					<td class="{r.acc === null ? '' : r.acc >= 0.85 ? 'text-ok' : r.acc < 0.72 ? 'text-bad' : ''}">{pc(r.acc)}</td>
					<td>{secs(r.med)}</td>
					<td class="text-muted">{r.hints || ''}</td>
					<td class="{r.surplus === null ? '' : r.surplus < -0.5 ? 'text-bad' : r.surplus > 0.5 ? 'text-ok' : ''}" title="{r.reviews} reviews with a prediction">{signed(r.surplus, 2)}</td>
					<td>{days(r.S)}</td>
					<td>{num(r.D)}</td>
					<td>{pc(r.R)}</td>
					<td>{r.lapses ?? '—'}</td>
					<td>{dueFmt(r.due)}</td>
				</tr>
			{:else}
				<tr><td colspan="13" class="py-6 text-center text-faint">No matching words in your learning history.</td></tr>
			{/each}
		</tbody>
	</table>
</div>
{#if shown.length > limit}
	<button class="btn mt-3" onclick={() => (limit += 200)}>Show more ({shown.length - limit} left)</button>
{/if}
</WithLog>
