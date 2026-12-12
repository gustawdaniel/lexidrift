<script lang="ts">
	import { LANG_FLAG, statsWordUrl, wordUrl } from '#lib/langs.js';
	import { calib, days, groupBy, median, num, pc, secs, signed, type CardRow } from '#lib/stats/log.js';
	import { stats } from '#lib/stats/state.svelte.js';

	// Każde słowo osobno: odpowiedzi w wybranym okresie + aktualny stan FSRS.
	let query = $state('');
	let sortKey = $state<string>('surplus');
	let asc = $state(true);
	let limit = $state(100);

	interface Row {
		key: string;
		word: string;
		lang: string;
		rank: number | null;
		n: number;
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
		{ key: 'n', label: 'n', hint: 'answers in the period' },
		{ key: 'acc', label: 'acc', hint: 'share correct (all attempts)' },
		{ key: 'med', label: 'time', hint: 'median time of correct answers' },
		{ key: 'hints', label: 'hints', hint: 'answers with a hint' },
		{ key: 'surplus', label: 'O−E', hint: 'recalled − FSRS expected, over first-try reviews' },
		{ key: 'S', label: 'S', hint: 'stability now' },
		{ key: 'D', label: 'D', hint: 'difficulty 1–10' },
		{ key: 'R', label: 'R', hint: 'predicted recall now' },
		{ key: 'lapses', label: 'lapses', hint: 'times forgotten after learning' },
		{ key: 'due', label: 'due', hint: 'next review' }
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

<svelte:head><title>Words · stats · lexidrift</title></svelte:head>

<div class="mb-3 flex flex-wrap items-center gap-2">
	<input class="field h-9 w-full text-sm sm:h-8 sm:max-w-60" placeholder="search word…" bind:value={query} />
	<span class="font-mono text-[11px] text-faint sm:ml-auto">{shown.length} words · tap a column to sort · worst O−E first</span>
</div>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="table-scroll rounded-xl border border-line bg-panel" tabindex="0" role="region" aria-label="Words statistics">
	<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
		<thead class="text-faint">
			<tr>
				<th class="sticky left-0 z-10 bg-panel px-2.5 py-2 text-left" aria-sort={sortKey === 'word' ? (asc ? 'ascending' : 'descending') : 'none'}>
					<button class="cursor-pointer hover:text-ink" onclick={() => sortBy('word')}>word{arrow('word')}</button>
				</th>
				{#each columns as c (c.key)}
					<th class="px-2 py-2 text-right" title={c.hint} aria-sort={sortKey === c.key ? (asc ? 'ascending' : 'descending') : 'none'}>
						<button class="cursor-pointer hover:text-ink" onclick={() => sortBy(c.key)}>{c.label}{arrow(c.key)}</button>
					</th>
				{/each}
			</tr>
		</thead>
		<tbody>
			{#each shown.slice(0, limit) as r (r.key)}
				<tr class="group border-t border-line-soft hover:bg-sunken">
					<td class="sticky left-0 z-10 bg-panel px-2.5 py-1.5 group-hover:bg-sunken">
						<a href={statsWordUrl(r.lang, r.word)} class="hover:text-accent hover:underline" title="Your learning history of this word">{LANG_FLAG[r.lang as keyof typeof LANG_FLAG] ?? ''} {r.word}</a>
						<a href={wordUrl(r.lang, r.word)} target="_blank" rel="noopener noreferrer" class="ml-1 text-[10px] text-faint opacity-60 group-hover:opacity-100 hover:text-accent" title="Open definition on lexidrift.com">↗</a>
					</td>
					<td class="px-2 py-1.5 text-right text-faint">{r.rank ?? '—'}</td>
					<td class="px-2 py-1.5 text-right">{r.n}</td>
					<td class="px-2 py-1.5 text-right {r.acc === null ? '' : r.acc >= 0.85 ? 'text-ok' : r.acc < 0.72 ? 'text-bad' : ''}">{pc(r.acc)}</td>
					<td class="px-2 py-1.5 text-right">{secs(r.med)}</td>
					<td class="px-2 py-1.5 text-right text-muted">{r.hints || ''}</td>
					<td class="px-2 py-1.5 text-right {r.surplus === null ? '' : r.surplus < -0.5 ? 'text-bad' : r.surplus > 0.5 ? 'text-ok' : ''}" title="{r.reviews} reviews with a prediction">{signed(r.surplus, 2)}</td>
					<td class="px-2 py-1.5 text-right">{days(r.S)}</td>
					<td class="px-2 py-1.5 text-right">{num(r.D)}</td>
					<td class="px-2 py-1.5 text-right">{pc(r.R)}</td>
					<td class="px-2 py-1.5 text-right">{r.lapses ?? '—'}</td>
					<td class="px-2 py-1.5 text-right">{dueFmt(r.due)}</td>
				</tr>
			{:else}
				<tr><td colspan="12" class="py-6 text-center text-faint">no words</td></tr>
			{/each}
		</tbody>
	</table>
</div>
{#if shown.length > limit}
	<button class="btn mt-3" onclick={() => (limit += 200)}>show more ({shown.length - limit} left)</button>
{/if}
