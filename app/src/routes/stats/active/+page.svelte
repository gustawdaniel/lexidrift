<script lang="ts">
	import { LANG_NAME, statsWordUrl } from '#lib/langs.js';
	import { pc } from '#lib/stats/log.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import { byBand, goalFor, historyOf, inGoal, split, toActivate, writingSummary } from '#lib/stats/vocabulary.js';
	import { vocabulary } from '#lib/stats/vocabulary.svelte.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import Bars from '#lib/ui/stats/Bars.svelte';
	import Metric from '#lib/ui/stats/Metric.svelte';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import WithLog from '#lib/ui/stats/WithLog.svelte';
	import LineChart from '#lib/ui/viz/LineChart.svelte';
	import StackedBars from '#lib/ui/viz/StackedBars.svelte';

	$effect(() => void vocabulary.load());
	const v = $derived(vocabulary.data);
	const langs = $derived(stats.activeLangs);
	const words = $derived((v?.words ?? []).filter((w) => langs.includes(w.lang)));
	const texts = $derived((v?.texts ?? []).filter((t) => langs.includes(t.lang)));
	const all = $derived(split(words));
	const goal = $derived(split(v ? inGoal(v, words) : []));
	const bands = $derived(byBand(words));
	const history = $derived(historyOf(v?.history ?? [], langs));
	const next = $derived(v ? toActivate(v, words, 24) : []);
	const perLang = $derived(v ? langs.map((lang) => {
		const own = words.filter((w) => w.lang === lang);
		return { lang, goal: goalFor(v, lang), all: split(own), aim: split(inGoal(v, own)) };
	}) : []);
	const writing = $derived(writingSummary(texts));
	const n = (x: number) => String(Math.round(x));
	const short = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

	const gapFinding = $derived.by(() => {
		if (goal.understand < 1) return null;
		const tested = goal.use + goal.onlyUnderstand;
		const start = `Of about ${n(goal.understand)} frequent words you understand, you can use about ${n(goal.use)} yourself.`;
		return goal.untested > tested ? `${start} Most of the rest was never tested in use, so the real number may be higher.` : start;
	});
	const trend = $derived.by(() => {
		if (history.length < 15) return null;
		const [then, now] = [history[history.length - 15], history[history.length - 1]];
		const d = (a: number, b: number) => `${b >= a ? 'up' : 'down'} ${n(Math.abs(b - a))}`;
		return `In the last 14 days: words you can use ${d(then.use, now.use)}, words you understand ${d(then.understand, now.understand)}.`;
	});
</script>

<WithLog>
	{#if vocabulary.error}
		<div class="notice-bad flex flex-wrap items-center justify-between gap-3">
			<span>Could not measure your vocabulary: {vocabulary.error}</span>
			<button type="button" class="btn" onclick={() => vocabulary.load(true)}>Try again</button>
		</div>
	{:else if !v}
		<div class="h-80 animate-pulse rounded-2xl bg-sunken" aria-label="Measuring your vocabulary"></div>
	{:else}
		<div class="space-y-4">
			<div class="metrics">
				<Metric label="You understand" value={n(all.understand)} sub="of {all.started} words started" help="Sum of the chances that you know the meaning now" />
				<Metric label="You can use" value={n(all.use)} sub={all.understand ? `${pc(all.use / all.understand)} of what you understand` : undefined} help="Sum of the chances that you can produce the word from memory now" />
				<Metric label="Only understand" value={n(all.onlyUnderstand)} sub="{n(goal.onlyUnderstand)} of them frequent" help="Tested in use, and the word usually did not come" />
				<Metric label="Not tested in use" value={n(all.untested)} sub="{n(goal.untested)} of them frequent" help="Asked only for the meaning, or produced only on the day you met the word" />
			</div>

			<Panel
				title="Which words can you use, and which do you only understand?"
				finding={gapFinding}
				sub="Words by how common they are, from the most frequent on the left."
				guide={{
					why: 'Speaking and writing need a small set of very common words, ready at once. Reading and listening need a wide set that you only have to recognise.',
					read: 'Each column is what you understand. The solid part you can also produce from memory.',
					action: 'Close the gap on the left. On the right a gap is normal and costs you nothing.'
				}}
				method="Two memories are rebuilt from your answers with the same FSRS model. Giving the meaning counts for understanding. Producing the word (translation, gap, phrase, own text) counts for both, and failing to produce it lowers only use. The first answer of a day counts, and a word is tested in use only once you produced it on a later day than you met it. Numbers are sums of recall chances, only for words practised here, so words you know from elsewhere are missing."
			>
				<StackedBars
					items={bands.map((b) => ({ label: b.label, values: { use: b.use, only: b.onlyUnderstand, untested: b.untested }, note: `${b.started} started` }))}
					segments={[{ key: 'use', label: 'Can use', color: 'var(--stage-mature)' }, { key: 'only', label: 'Only understand', color: 'var(--stage-young)' }, { key: 'untested', label: 'Not tested in use', color: 'var(--viz-axis)' }]}
					format={n}
					height={190}
				/>
			</Panel>

			<Panel title="Which words should you start using?" sub="The most frequent words you understand, but could not produce or were never asked to.">
				{#snippet controls()}<a href="/write" class="btn-primary">Write with them</a>{/snippet}
				{#if next.length}
					<ul class="flex flex-wrap gap-2">
						{#each next as w (w.id)}
							<li><a class="btn font-normal" href={statsWordUrl(w.lang, w.word)} title="{w.active === null ? 'not tested in use' : `use ${pc(w.active)}`}, understand {pc(w.passive)}"><LangBadge lang={w.lang} label={false} />{w.word}</a></li>
						{/each}
					</ul>
				{:else}
					<p class="text-muted">None right now. Every frequent word you understand is also ready to use.</p>
				{/if}
			</Panel>

			<Panel title="Is the gap closing?" finding={trend} sub="Words you understand and words you can use, day by day.">
				<LineChart
					series={[
						{ key: 'understand', label: 'Understand', color: 'var(--effort-review)', points: history.map((h) => ({ x: h.t, y: h.understand })) },
						{ key: 'use', label: 'Can use', color: 'var(--stage-mature)', points: history.map((h) => ({ x: h.t, y: h.use })) }
					]}
					xScale="time"
					xFormat={short}
					yFormat={n}
					height={200}
				/>
			</Panel>

			<Panel title="How does each language look?" sub="Your goal is the number of most frequent words you want to use yourself. Rarer words only have to be understood.">
				{#snippet controls()}<a href="/settings" class="btn">Change goals</a>{/snippet}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div class="table-scroll" tabindex="0" role="region" aria-label="Active and passive words by language">
					<table class="data-table">
						<thead><tr><th>Language</th><th>Understand</th><th>Can use</th><th>Goal</th><th title="Can use, out of the words within the goal that you understand">Usable within goal</th><th>Not tested in use</th></tr></thead>
						<tbody>
							{#each perLang as l (l.lang)}
								<tr>
									<td><LangBadge lang={l.lang} /></td>
									<td>{n(l.all.understand)}</td>
									<td>{n(l.all.use)}</td>
									<td class="text-muted">first {l.goal}</td>
									<td>{l.aim.understand >= 1 ? pc(l.aim.use / l.aim.understand) : '—'}</td>
									<td class="text-muted">{n(l.all.untested)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</Panel>

			<Panel
				title="How well do you write?"
				sub={texts.length ? 'From the texts you wrote in the selected languages.' : undefined}
				method={texts.length ? 'Mistakes are marked by an AI teacher, so compare your own trend rather than single numbers. Time counts only while you type or speak. Different words are those that stayed after the correction and are in the frequency list; forms of one word count separately.' : undefined}
			>
				{#if texts.length}
					<div class="metrics">
						<Metric label="Texts" value={String(writing.texts)} sub="{writing.words} words" />
						<Metric label="Mistakes per 100 words" value={writing.errorsPer100 === null ? '—' : writing.errorsPer100.toFixed(1)} />
						<Metric label="Words per minute" value={writing.perMinute === null ? '—' : writing.perMinute.toFixed(1)} />
						<Metric label="Different words used" value={String(writing.different)} />
					</div>
					{#if texts.length >= 3}
						<div class="mt-6">
							<h3 class="mb-2 text-[13px] text-muted">Mistakes per 100 words, text by text</h3>
							<LineChart
								series={langs.flatMap((l) => {
									const own = texts.filter((t) => t.lang === l && t.words);
									return own.length ? [{ key: l, label: LANG_NAME[l], color: `var(--viz-${l})`, points: own.map((t) => ({ x: t.t, y: (t.errors / t.words) * 100 })) }] : [];
								})}
								xScale="time"
								xFormat={short}
								yFormat={n}
								height={170}
							/>
						</div>
					{/if}
					<div class="mt-6">
						<h3 class="mb-2 text-[13px] text-muted">Different words you used, by how common they are</h3>
						<Bars items={writing.bands.map((b) => ({ label: b.label, value: b.n }))} format={(x) => String(x)} height={110} />
					</div>
				{:else}
					<div class="flex flex-wrap items-center justify-between gap-3">
						<p class="max-w-prose text-muted">Nothing to measure yet. Your own sentences are the best test of active vocabulary.</p>
						<a href="/write" class="btn">Write the first one</a>
					</div>
				{/if}
			</Panel>
		</div>
	{/if}
</WithLog>
