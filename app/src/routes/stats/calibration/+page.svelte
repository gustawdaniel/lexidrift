<script lang="ts">
	import { LANG_FLAG, wordUrl, type Lang } from '#lib/langs.js';
	import { binOf, calib, days, groupBy, makeBins, num, pc, pp, signed, sortRows, wilson, type Answer, type Calib } from '#lib/stats/log.js';
	import { stats, vizColor } from '#lib/stats/state.svelte.js';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import LineChart, { type Series } from '#lib/ui/viz/LineChart.svelte';
	import DivBars, { type DivRow } from '#lib/ui/viz/DivBars.svelte';
	import SurplusMatrix, { type Cell } from '#lib/ui/viz/SurplusMatrix.svelte';

	// Na ile wypadasz powyżej / poniżej tego, co przewidział FSRS (R = szansa przypomnienia w chwili pytania).
	// Liczymy tylko odpowiedzi, które poszły do FSRS (pierwsza próba dnia) i miały przewidywanie (nie nowe słowa).
	const rows = $derived(stats.answers.filter((a) => a.committed && a.R !== null));
	const langs = $derived(stats.activeLangs.filter((l) => rows.some((a) => a.lang === l)));
	const byLang = $derived(groupBy(rows, (a) => a.lang));
	const label = (l: string) => `${LANG_FLAG[l as Lang] ?? ''} ${l}`;

	function verdict(c: Calib): { text: string; cls: string } {
		if (c.n < 20 || c.z === null) return { text: 'too few reviews', cls: 'text-faint' };
		const a = Math.abs(c.z);
		const dir = c.z > 0 ? 'better' : 'worse';
		if (a < 1) return { text: 'as predicted', cls: 'text-muted' };
		if (a < 2) return { text: `slightly ${dir} (could be noise)`, cls: c.z > 0 ? 'text-ok' : 'text-warn' };
		return { text: `clearly ${dir} than predicted`, cls: c.z > 0 ? 'text-ok' : 'text-bad' };
	}

	let calSort = $state<string>('surplusRate');
	let calAsc = $state(true);
	function sortCal(k: string) {
		if (calSort === k) calAsc = !calAsc;
		else {
			calSort = k;
			calAsc = k === 'name' || k === 'surplusRate' || k === 'z' || k === 'brier' || k === 'logLoss';
		}
	}
	const calArrow = (k: string) => (calSort === k ? (calAsc ? ' ↑' : ' ↓') : '');

	const langCalRows = $derived(langs.map((l) => ({ key: l, name: label(l), c: calib(byLang.get(l) ?? []) })));
	const sortedCalRows = $derived(
		sortRows(langCalRows, (r) => (calSort === 'name' ? r.key : (r.c[calSort as keyof Calib] as number | null)), calAsc)
	);
	const table = $derived([...sortedCalRows, ...(langs.length > 1 ? [{ key: 'all', name: 'all', c: calib(rows) }] : [])]);

	// różnica (pp) z 95% CI: ±1.96·√Σp(1−p) / n
	const div = $derived<DivRow[]>(
		table.map(({ key, name, c }) => ({
			key,
			label: name,
			value: c.surplusRate,
			lo: c.n ? c.surplusRate! - (1.96 * c.sd) / c.n : null,
			hi: c.n ? c.surplusRate! + (1.96 * c.sd) / c.n : null,
			note: `n=${c.n} · actual ${pc(c.rate)} vs predicted ${pc(c.meanP)}`
		}))
	);

	// ---- wykres niezawodności ----
	const R_EDGES = [0, 0.5, 0.7, 0.8, 0.85, 0.9, 0.95, 1.0001];
	const rBins = makeBins(R_EDGES, (lo, hi) => `${Math.round(lo * 100)}–${Math.min(100, Math.round(hi * 100))}`);
	const reliability = $derived<Series[]>(
		langs.map((l) => {
			const g = groupBy(byLang.get(l) ?? [], (a) => binOf(rBins, a.R!));
			return {
				key: l,
				label: label(l),
				color: vizColor(l),
				points: rBins
					.map((b, i) => {
						const r = g.get(i) ?? [];
						if (!r.length) return null;
						const ok = r.filter((a) => a.ok).length;
						const ci = wilson(ok, r.length)!;
						const p = r.reduce((s, a) => s + a.R!, 0) / r.length;
						return { x: p, y: ok / r.length, lo: ci[0], hi: ci[1], note: `predicted ${pc(p)} · ${ok}/${r.length} recalled` };
					})
					.filter((p) => p !== null)
			};
		})
	);

	function matrix(edges: number[], labels: string[], value: (a: Answer) => number | null) {
		const bins = makeBins(edges, (_, __, i) => labels[i]);
		return {
			columns: labels,
			cells: langs.map((l) => {
				const g = groupBy((byLang.get(l) ?? []).filter((a) => value(a) !== null), (a) => binOf(bins, value(a)!));
				return bins.map((_, i): Cell => {
					const c = calib(g.get(i) ?? []);
					return { value: c.surplusRate, n: c.n, note: c.n ? `actual ${pc(c.rate)} vs predicted ${pc(c.meanP)}` : undefined };
				});
			})
		};
	}
	const byR = $derived(matrix(R_EDGES, rBins.map((b) => `${b.label}%`), (a) => a.R));
	const byS = $derived(matrix([0, 1, 3, 7, 21, 60, 1e9], ['S<1d', '1–3d', '3–7d', '1–3w', '3w–2m', '2m+'], (a) => a.S));
	const byElapsed = $derived(matrix([0, 1, 2, 4, 8, 16, 32, 1e9], ['<1d', '1d', '2–3d', '4–7d', '8–15d', '16–31d', '32d+'], (a) => a.elapsed));

	// ---- skumulowana nadwyżka w czasie + pasmo ±2σ (wyjście poza = to nie przypadek) ----
	const cumulative = $derived<Series[]>(
		langs.map((l) => {
			let o = 0, e = 0, v = 0;
			const r = byLang.get(l) ?? [];
			const step = Math.max(1, Math.floor(r.length / 300));
			const points: { x: number; y: number; lo: number; hi: number; note: string }[] = [];
			r.forEach((a, i) => {
				o += a.ok ? 1 : 0;
				e += a.R!;
				v += a.R! * (1 - a.R!);
				if (i % step === 0 || i === r.length - 1) {
					const sd = Math.sqrt(v);
					points.push({ x: a.t, y: o - e, lo: -1.96 * sd, hi: 1.96 * sd, note: `after ${i + 1} reviews: ${o} recalled vs ${e.toFixed(1)} expected` });
				}
			});
			return { key: l, label: label(l), color: vizColor(l), points };
		})
	);

	// ---- według rodzaju pytania ----
	const byMode = $derived<DivRow[]>(
		[...groupBy(rows, (a) => a.mode).entries()]
			.sort((a, b) => b[1].length - a[1].length)
			.map(([m, r]) => {
				const c = calib(r);
				return { key: m, label: m, value: c.surplusRate, lo: c.surplusRate! - (1.96 * c.sd) / c.n, hi: c.surplusRate! + (1.96 * c.sd) / c.n, note: `n=${c.n}` };
			})
	);

	// ---- niespodzianki ----
	const beatOdds = $derived(rows.filter((a) => a.ok).sort((a, b) => a.R! - b.R!).slice(0, 10));
	const misses = $derived(rows.filter((a) => !a.ok).sort((a, b) => b.R! - a.R!).slice(0, 10));
	const when = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
	const dateFmt = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
</script>

<svelte:head><title>Expectation vs reality · stats · lexidrift</title></svelte:head>

<p class="mb-4 text-sm text-muted">
	Before every review FSRS predicts your chance of recalling the word (R). Here each first-try review is scored against that prediction:
	<span class="font-mono">actual − predicted</span>. Positive = your memory is better than the model thinks (FSRS could space you out more); negative = it forgets faster than planned.
	<span class="font-mono text-faint">n={rows.length} reviews with a prediction</span>
</p>

{#if !rows.length}
	<div class="rounded-xl border border-dashed border-line p-8 text-center font-mono text-xs text-faint">
		No reviews with a prediction yet. They appear from the second day a word is reviewed (new words have no R).
	</div>
{:else}
	<div class="space-y-4">
		<Panel title="per language" hint="expected = Σ predicted R, actual = words recalled. z = (actual − expected)/σ: |z|<2 is within chance. Brier: 0 perfect, 0.25 = coin flip. Lower log-loss = better predictions.">
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-scroll" tabindex="0" role="region" aria-label="Calibration per language">
				<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
					<thead class="text-faint">
						<tr>
							<th class="sticky left-0 z-10 bg-panel py-1.5 pr-3 text-left" aria-sort={calSort === 'name' ? (calAsc ? 'ascending' : 'descending') : 'none'}><button class="cursor-pointer hover:text-ink" onclick={() => sortCal('name')}>lang{calArrow('name')}</button></th>
							{#each [['n', 'n'], ['expected', 'expected'], ['observed', 'actual'], ['surplus', 'surplus'], ['meanP', 'predicted'], ['rate', 'actual %'], ['surplusRate', 'Δ'], ['z', 'z'], ['brier', 'Brier'], ['logLoss', 'log-loss']] as [k, lbl] (k)}
								<th class="px-2 py-1.5 text-right" aria-sort={calSort === k ? (calAsc ? 'ascending' : 'descending') : 'none'}><button class="cursor-pointer hover:text-ink" onclick={() => sortCal(k)}>{lbl}{calArrow(k)}</button></th>
							{/each}
							<th class="py-1.5 pl-3 text-left">verdict</th>
						</tr>
					</thead>
					<tbody>
						{#each table as { key, name, c } (key)}
							{@const v = verdict(c)}
							<tr class="border-t border-line-soft {key === 'all' ? 'font-semibold' : ''}">
								<td class="sticky left-0 z-10 bg-panel py-1.5 pr-3">{#if key !== 'all'}<span class="mr-1 inline-block h-2 w-2 rounded-full" style="background:{vizColor(key)}"></span>{/if}{name}</td>
								<td class="px-2 py-1.5 text-right">{c.n}</td>
								<td class="px-2 py-1.5 text-right">{num(c.expected)}</td>
								<td class="px-2 py-1.5 text-right">{c.observed}</td>
								<td class="px-2 py-1.5 text-right">{signed(c.surplus)}</td>
								<td class="px-2 py-1.5 text-right">{pc(c.meanP, 1)}</td>
								<td class="px-2 py-1.5 text-right">{pc(c.rate, 1)}</td>
								<td class="px-2 py-1.5 text-right text-ink">{pp(c.surplusRate)}</td>
								<td class="px-2 py-1.5 text-right">{signed(c.z, 2)}</td>
								<td class="px-2 py-1.5 text-right">{num(c.brier, 3)}</td>
								<td class="px-2 py-1.5 text-right">{num(c.logLoss, 3)}</td>
								<td class="py-1.5 pl-3 {v.cls}">{v.text}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>

		<Panel
			title="better or worse than expected"
			hint="actual − predicted accuracy, percentage points, with 95% interval. If the whiskers cross zero, the difference may be luck."
			guide={{
				why: 'Tests whether FSRS is well-calibrated for each of your languages individually.',
				read: 'Bars right of zero (blue) = you remember better than FSRS expected; left (red) = you forget faster. Whiskers crossing 0 = statistically indistinguishable from model.',
				action: 'A strongly negative language needs slower intake or better mnemonics (or different explainVia) before intervals can grow.'
			}}
		>
			<DivBars rows={div} format={(v) => pp(v)} />
		</Panel>

		<Panel
			title="reliability diagram"
			hint="each dot = reviews grouped by predicted R; x = mean prediction, y = how often you actually recalled (95% CI). On the dashed diagonal = perfectly calibrated. Above = better than predicted."
			guide={{
				why: 'Standard ML calibration plot — checks whether FSRS predicted probabilities match empirical frequencies.',
				read: 'Dots on the 45° diagonal = perfect calibration; below = model is overconfident; above = model is underconfident.',
				action: 'Needs ~50+ reviews per bin for tight CIs; once mature, systematic bias tells you if FSRS parameters could be tuned.'
			}}
		>
			<LineChart series={reliability} kind="points" xDomain={[0.3, 1]} yDomain={[0, 1]} xFormat={(v) => pc(v)} yFormat={(v) => pc(v)} ref={{ type: 'diagonal' }} xLabel="predicted recall (R before the question)" yLabel="actual recall" height={300} />
		</Panel>

		<Panel title="surplus by prediction level" hint="where exactly the model is off: e.g. red at 90–95% means words FSRS was confident about slipped away more often than it thought">
			<SurplusMatrix rows={langs} columns={byR.columns} cells={byR.cells} rowLabel={label} />
		</Panel>

		<div class="grid gap-4 lg:grid-cols-2">
			<Panel title="surplus by memory stability" hint="S before the review">
				<SurplusMatrix rows={langs} columns={byS.columns} cells={byS.cells} rowLabel={label} />
			</Panel>
			<Panel title="surplus by time since last review" hint="elapsed days">
				<SurplusMatrix rows={langs} columns={byElapsed.columns} cells={byElapsed.cells} rowLabel={label} />
			</Panel>
		</div>

		<Panel
			title="cumulative surplus over time"
			hint="running Σ(recalled − R). A line climbing steadily = consistently beating the model; the shaded band is ±2σ of pure chance (shown when ≤2 languages are visible)."
			guide={{
				why: 'Sequential hypothesis test over time — spots systematic drift or sudden regime changes (fatigue, new rules, better sleep).',
				read: 'Inside the ±2σ cone = normal random fluctuation. Breaking cleanly outside the cone means a real, non-random shift.',
				action: 'Filter to 1–2 languages to inspect the ±2σ band and pinpoint the exact day a language broke upward or downward.'
			}}
		>
			<LineChart series={cumulative} kind="line" xScale="time" xFormat={dateFmt} yFormat={(v) => signed(v)} ref={{ type: 'y', value: 0 }} yLabel="words above expectation" height={260} />
		</Panel>

		<Panel title="by question type" hint="all visible languages pooled">
			<DivBars rows={byMode} format={(v) => pp(v)} />
		</Panel>

		<div class="grid gap-4 lg:grid-cols-2">
			<Panel title="beat the odds" hint="recalled although FSRS gave the lowest chance">
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div class="table-scroll" tabindex="0" role="region" aria-label="Beat the odds">
					<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
						<tbody>
							{#each beatOdds as a, i (i)}
								<tr class="border-t border-line-soft"><td class="py-1.5 pr-2"><a href={wordUrl(a.lang, a.word)} target="_blank" rel="noopener noreferrer" class="hover:text-accent hover:underline" title="Open definition on lexidrift.com">{LANG_FLAG[a.lang]} {a.word} <span class="text-[10px] text-faint">↗</span></a></td><td class="px-2 py-1.5 text-right text-ok">R {pc(a.R)}</td><td class="px-2 py-1.5 text-right text-faint">{days(a.elapsed)} gap</td><td class="py-1.5 pl-2 text-right text-faint">{when(a.t)}</td></tr>
							{:else}<tr><td class="py-2 text-faint">—</td></tr>{/each}
						</tbody>
					</table>
				</div>
			</Panel>
			<Panel title="unexpected misses" hint="forgotten although FSRS was most confident">
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div class="table-scroll" tabindex="0" role="region" aria-label="Unexpected misses">
					<table class="w-full border-collapse font-mono text-xs whitespace-nowrap">
						<tbody>
							{#each misses as a, i (i)}
								<tr class="border-t border-line-soft"><td class="py-1.5 pr-2"><a href={wordUrl(a.lang, a.word)} target="_blank" rel="noopener noreferrer" class="hover:text-accent hover:underline" title="Open definition on lexidrift.com">{LANG_FLAG[a.lang]} {a.word} <span class="text-[10px] text-faint">↗</span></a></td><td class="px-2 py-1.5 text-right text-bad">R {pc(a.R)}</td><td class="px-2 py-1.5 text-right text-faint">{days(a.elapsed)} gap</td><td class="py-1.5 pl-2 text-right text-faint">{when(a.t)}</td></tr>
							{:else}<tr><td class="py-2 text-faint">—</td></tr>{/each}
						</tbody>
					</table>
				</div>
			</Panel>
		</div>
	</div>
{/if}
