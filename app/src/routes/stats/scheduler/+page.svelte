<script lang="ts">
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import { statsWordUrl, type Lang } from '#lib/langs.js';
	import { calibratedDrift } from '#lib/stats/drift.js';
	import { binOf, calib, days, groupBy, makeBins, num, pc, pp, signed, sortRows, wilson, type Answer, type Calib } from '#lib/stats/log.js';
	import { stats, vizColor } from '#lib/stats/state.svelte.js';
	import Bars from '#lib/ui/stats/Bars.svelte';
	import More from '#lib/ui/stats/More.svelte';
	import WithLog from '#lib/ui/stats/WithLog.svelte';
	import Experiments from '#lib/ui/stats/sections/Experiments.svelte';
	import ForgettingLaw from '#lib/ui/stats/sections/ForgettingLaw.svelte';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import LineChart, { type Series } from '#lib/ui/viz/LineChart.svelte';
	import DivBars, { type DivRow } from '#lib/ui/viz/DivBars.svelte';
	import SurplusMatrix, { type Cell } from '#lib/ui/viz/SurplusMatrix.svelte';

	// Na ile wypadasz powyżej / poniżej tego, co przewidział FSRS (R = szansa przypomnienia w chwili pytania).
	// Liczymy tylko odpowiedzi, które poszły do FSRS (pierwsza próba dnia) i miały przewidywanie (nie nowe słowa).
	const rows = $derived(stats.answers.filter((a) => a.committed && a.R !== null));
	const langs = $derived(stats.activeLangs.filter((l) => rows.some((a) => a.lang === l)));
	const byLang = $derived(groupBy(rows, (a) => a.lang));
	const label = (l: string) => l.toUpperCase();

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
	const drift = $derived([...cumulative, ...calibratedDrift(rows).map((d): Series => ({ key: `${d.lang}-calibrated`, label: `${label(d.lang)} calibrated`, color: vizColor(d.lang), dashed: true, points: d.points }))]);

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

	const ratings = $derived(['Again', 'Hard', 'Good', 'Easy'].map((label, i) => ({ label, value: stats.answers.filter((a) => a.committed && a.rating === i + 1).length })));
	const overall = $derived.by(() => {
		const c = calib(rows);
		if (!c.n) return null;
		const gap = `${Math.abs(c.surplusRate! * 100).toFixed(1)} points ${c.surplusRate! < 0 ? 'less' : 'more'} often than predicted (${pc(c.rate)} against ${pc(c.meanP)}, n = ${c.n})`;
		return Math.abs(c.z ?? 0) < 2 ? `Yes, within chance. You recall words ${gap}.` : `Not quite. You recall words ${gap}.`;
	});
</script>

<WithLog>
	{#if !rows.length}
		<div class="card p-8 text-muted">No predictions to check yet. They start on the second day a word is reviewed.</div>
	{:else}
		<div class="space-y-4">
			<Panel title="Does the scheduler predict you correctly?" finding={overall} sub="Words it expected you to recall against words you did." method="expected = Σ predicted R, actual = words recalled. z = (actual − expected)/σ: |z|<2 is within chance. Brier: 0 perfect, 0.25 = coin flip. Lower log-loss = better predictions.">
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-scroll" tabindex="0" role="region" aria-label="Calibration per language">
				<table class="data-table">
					<thead>
						<tr>
							<th class="sticky left-0 z-10 bg-panel text-left" aria-sort={calSort === 'name' ? (calAsc ? 'ascending' : 'descending') : 'none'}><button onclick={() => sortCal('name')}>lang{calArrow('name')}</button></th>
							{#each [['n', 'n'], ['expected', 'expected'], ['observed', 'actual'], ['surplus', 'surplus'], ['meanP', 'predicted'], ['rate', 'actual %'], ['surplusRate', 'Δ'], ['z', 'z'], ['brier', 'Brier'], ['logLoss', 'log-loss']] as [k, lbl] (k)}
								<th aria-sort={calSort === k ? (calAsc ? 'ascending' : 'descending') : 'none'}><button onclick={() => sortCal(k)}>{lbl}{calArrow(k)}</button></th>
							{/each}
							<th class="text-left">verdict</th>
						</tr>
					</thead>
					<tbody>
						{#each table as { key, name, c } (key)}
							{@const v = verdict(c)}
							<tr class="{key === 'all' ? 'font-semibold' : ''}">
								<td class="sticky left-0 z-10 bg-panel text-left">{#if key !== 'all'}<span class="mr-1 inline-block h-2 w-2 rounded-full" style="background:{vizColor(key)}"></span>{/if}{name}</td>
								<td>{c.n}</td>
								<td>{num(c.expected)}</td>
								<td>{c.observed}</td>
								<td>{signed(c.surplus)}</td>
								<td>{pc(c.meanP, 1)}</td>
								<td>{pc(c.rate, 1)}</td>
								<td class="text-ink">{pp(c.surplusRate)}</td>
								<td>{signed(c.z, 2)}</td>
								<td>{num(c.brier, 3)}</td>
								<td>{num(c.logLoss, 3)}</td>
								<td class="{v.cls}">{v.text}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</Panel>
			<ForgettingLaw />
			<Panel
			title="Can you trust the predicted probability?"
			sub="On the diagonal the prediction is exact. Above it you do better than predicted."
			method="each dot = reviews grouped by predicted R; x = mean prediction, y = how often you actually recalled (95% CI). On the dashed diagonal = perfectly calibrated. Above = better than predicted."
			guide={{
				why: 'Standard ML calibration plot — checks whether FSRS predicted probabilities match empirical frequencies.',
				read: 'Dots on the 45° diagonal = perfect calibration; below = model is overconfident; above = model is underconfident.',
				action: 'Needs ~50+ reviews per bin for tight CIs; once mature, systematic bias tells you if FSRS parameters could be tuned.'
			}}
		>
			<LineChart series={reliability} kind="points" xDomain={[0.3, 1]} yDomain={[0, 1]} xFormat={(v) => pc(v)} yFormat={(v) => pc(v)} ref={{ type: 'diagonal' }} xLabel="predicted recall (R before the question)" yLabel="actual recall" height={300} />
		</Panel>
			<Panel
			title="Where do you beat or miss the prediction?"
			sub="Actual minus predicted recall, with 95% intervals. Whiskers over zero may be luck."
			method="actual − predicted accuracy, percentage points, with 95% interval. If the whiskers cross zero, the difference may be luck."
			guide={{
				why: 'Tests whether FSRS is well-calibrated for each of your languages individually.',
				read: 'Bars right of zero (blue) = you remember better than FSRS expected; left (red) = you forget faster. Whiskers crossing 0 = statistically indistinguishable from model.',
				action: 'A strongly negative language needs slower intake or better mnemonics (or different explainVia) before intervals can grow.'
			}}
		>
			<DivBars rows={div} format={(v) => pp(v)} />
		</Panel>
			<Experiments />
			<More count={8}>
				<Panel
					title="What grades does the scheduler get?"
					sub="Each scheduled answer gets a grade from correctness, hints and speed."
					guide={{
						why: 'These grades set your next intervals.',
						read: 'A healthy mix is mostly Good, some Easy and less than 15% Again.',
						action: 'If Again is above 20%, take fewer new words. Many Hard with good accuracy usually means slow typing, not weak memory.'
					}}
				>
					<Bars items={ratings} format={(v) => String(v)} height={120} />
				</Panel>
				<Panel title="At which confidence is it wrong?" sub="Words recalled above or below expectation, by predicted chance." method="where exactly the model is off: e.g. red at 90–95% means words FSRS was confident about slipped away more often than it thought">
			<SurplusMatrix rows={langs} columns={byR.columns} cells={byR.cells} rowLabel={label} />
		</Panel>
				<Panel title="Is it wrong for young or old memories?" sub="The same difference, by how long the memory was expected to last." method="S before the review">
				<SurplusMatrix rows={langs} columns={byS.columns} cells={byS.cells} rowLabel={label} />
			</Panel>
				<Panel title="Is it wrong after short or long breaks?" sub="The same difference, by days since the last review." method="elapsed days">
				<SurplusMatrix rows={langs} columns={byElapsed.columns} cells={byElapsed.cells} rowLabel={label} />
			</Panel>
				<Panel
			title="Is the difference growing?"
			sub="Running total of words recalled above expectation. Solid: plain FSRS, dashed: the forecast calibrated on your answers, counted from 2 January 2027. The dashed line should stay near zero."
			method="running Σ(recalled − R). A line climbing steadily = consistently beating the model; the shaded band is ±2σ of pure chance (shown when one language is visible). Dashed = Σ(recalled without a hint − calibrated R), because that is what the calibration predicts."
			guide={{
				why: 'Sequential hypothesis test over time — spots systematic drift or sudden regime changes (fatigue, new rules, better sleep).',
				read: 'Inside the ±2σ cone = normal random fluctuation. Breaking cleanly outside the cone means a real, non-random shift.',
				action: 'Filter to one language to inspect the ±2σ band and pinpoint the exact day a language broke upward or downward.'
			}}
		>
			<LineChart series={drift} kind="line" xScale="time" xFormat={dateFmt} yFormat={(v) => signed(v)} ref={{ type: 'y', value: 0 }} yLabel="words above expectation" height={260} />
		</Panel>
				<Panel title="Which exercise is harder than predicted?" sub="All visible languages together." method="all visible languages pooled">
			<DivBars rows={byMode} format={(v) => pp(v)} />
		</Panel>
				<div class="grid gap-4 lg:grid-cols-2">
				<Panel title="Remembered against the odds" sub="Recalled although the predicted chance was lowest." method="recalled although FSRS gave the lowest chance">
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div class="table-scroll" tabindex="0" role="region" aria-label="Beat the odds">
					<table class="data-table">
						<tbody>
							{#each beatOdds as a, i (i)}
								<tr><td><a href={statsWordUrl(a.lang, a.word)} class="hover:text-accent hover:underline" title="Your learning history of this word"><LangBadge lang={a.lang as Lang} /> {a.word}</a></td><td class="text-ok">R {pc(a.R)}</td><td class="text-faint">{days(a.elapsed)} gap</td><td class="text-faint">{when(a.t)}</td></tr>
							{:else}<tr><td class="text-faint">—</td></tr>{/each}
						</tbody>
					</table>
				</div>
			</Panel>
				<Panel title="Forgotten unexpectedly" sub="Missed although the predicted chance was highest." method="forgotten although FSRS was most confident">
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div class="table-scroll" tabindex="0" role="region" aria-label="Unexpected misses">
					<table class="data-table">
						<tbody>
							{#each misses as a, i (i)}
								<tr><td><a href={statsWordUrl(a.lang, a.word)} class="hover:text-accent hover:underline" title="Your learning history of this word"><LangBadge lang={a.lang as Lang} /> {a.word}</a></td><td class="text-bad">R {pc(a.R)}</td><td class="text-faint">{days(a.elapsed)} gap</td><td class="text-faint">{when(a.t)}</td></tr>
							{:else}<tr><td class="text-faint">—</td></tr>{/each}
						</tbody>
					</table>
				</div>
			</Panel>
				</div>
			</More>
		</div>
	{/if}
</WithLog>
