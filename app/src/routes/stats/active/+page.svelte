<script lang="ts">
	import { LANG_NAME, statsWordUrl } from '#lib/langs.js';
	import { pc, wilson } from '#lib/stats/log.js';
	import { stats } from '#lib/stats/state.svelte.js';
	import { BANDS, byBand, countLevels, difference, goalFor, gapsOf, historyOf, inGoal, LEVELS, MIN_COMPARE, type Rate, split, sumRates, timeToUse, toActivate, writingSummary } from '#lib/stats/vocabulary.js';
	import { vocabulary } from '#lib/stats/vocabulary.svelte.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import RecallMonitor from '#lib/ui/stats/RecallMonitor.svelte';
	import Bars from '#lib/ui/stats/Bars.svelte';
	import Metric from '#lib/ui/stats/Metric.svelte';
	import Panel from '#lib/ui/stats/Panel.svelte';
	import WithLog from '#lib/ui/stats/WithLog.svelte';
	import More from '#lib/ui/stats/More.svelte';
	import LineChart from '#lib/ui/viz/LineChart.svelte';
	import ScatterPlot from '#lib/ui/viz/ScatterPlot.svelte';
	import StackedBars from '#lib/ui/viz/StackedBars.svelte';

	$effect(() => void vocabulary.load());
	const v = $derived(vocabulary.data);
	const langs = $derived(stats.activeLangs);
	const words = $derived((v?.words ?? []).filter((w) => langs.includes(w.lang)));
	const texts = $derived((v?.texts ?? []).filter((t) => langs.includes(t.lang)));
	const all = $derived(split(words));
	const goal = $derived(split(v ? inGoal(v, words) : []));
	const bands = $derived(byBand(words));
	let view = $state('Overview');
	const gaps = $derived(gapsOf(v?.history ?? [], langs));
	const overlap = (s: ReturnType<typeof split>) => Math.max(0, s.understand - s.onlyUnderstand - s.untested);
	const dual = $derived(v?.memoryModel === 'dual-v1');
	const history = $derived(historyOf(v?.history ?? [], langs));
	const next = $derived(v ? toActivate(v, words, 24) : []);
	const perLang = $derived(v ? langs.map((lang) => {
		const own = words.filter((w) => w.lang === lang);
		return { lang, goal: goalFor(v, lang), all: split(own), aim: split(inGoal(v, own)) };
	}) : []);
	const writing = $derived(writingSummary(texts));
	const n = (x: number) => String(Math.round(x));
	const short = (t: number) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

	const own = <T extends { lang: (typeof langs)[number] }>(rows: T[] | undefined) => (rows ?? []).filter((r) => langs.includes(r.lang));
	const levels = $derived(countLevels(words));
	const ladderFinding = $derived.by(() => {
		if (!words.length) return null;
		const made = levels.asked + levels.newSentence + levels.own;
		return `You can produce ${made} of ${words.length} words you started. ${levels.own ? `${levels.own} of them you have used in your own texts.` : 'None of them has appeared in your own texts yet.'}`;
	});
	const levelRows = $derived(BANDS.map(([lo, hi, label]) => ({ label: `Rank ${label}`, values: countLevels(words.filter((w) => w.rank >= lo && w.rank <= hi)) })).filter((b) => Object.values(b.values).some(Boolean)));

	const novelty = $derived({ fresh: sumRates(own(v?.novelty).map((r) => r.fresh)), seen: sumRates(own(v?.novelty).map((r) => r.seen)) });
	const noveltyFinding = $derived.by(() => {
		const d = difference(novelty.seen, novelty.fresh, wilson);
		if (!d) return `Too early to tell. This needs ${MIN_COMPARE} answers of each kind, and you have ${novelty.fresh.n} in new sentences and ${novelty.seen.n} in familiar ones.`;
		if (!d.sure) return 'No clear difference so far.';
		return d.d > 0 ? `You do better in sentences you have already seen, by about ${pc(d.d)}. Part of what you remember is the sentence.` : 'You do at least as well in new sentences, so you know the words themselves.';
	});
	const SOURCE = { everyday: 'Everyday', interest: 'Your topics', own: 'Your own texts' } as const;
	const sources = $derived(
		(['everyday', 'interest', 'own'] as const).map((key) => {
			const rows = own(v?.sources).filter((r) => r.source === key);
			return { key, now: sumRates(rows.map((r) => r.now)), later: sumRates(rows.map((r) => r.later)) };
		})
	);
	const sourceFinding = $derived.by(() => {
		const [everyday, ...others] = sources;
		const told = others.flatMap((s) => {
			const d = difference(s.later, everyday.later, wilson);
			return d ? [`${SOURCE[s.key]}: ${d.sure ? `${pc(Math.abs(d.d))} ${d.d > 0 ? 'better' : 'worse'} than everyday sentences` : 'no clear difference from everyday sentences'}.`] : [];
		});
		return told.length ? told.join(' ') : `Too early to compare. Each kind needs ${MIN_COMPARE} words asked again on a later day.`;
	});
	const share = (r: Rate) => {
		const ci = wilson(r.ok, r.n);
		return ci ? { value: pc(r.ok / r.n), range: `${pc(ci[0])}–${pc(ci[1])}` } : null;
	};

	const wait = $derived(timeToUse(own(v?.toUse)));
	const waitFinding = $derived(
		wait.curve.length < 2 ? null : wait.median === null ? `Fewer than half of the words you understand have become usable so far (${pc(wait.curve[wait.curve.length - 1].y)}).` : `Half of the words you understand become usable within about ${wait.median < 1.5 ? 'a day' : `${Math.round(wait.median)} days`}.`
	);
	const dots = $derived(
		words.filter((w) => w.passive !== null && w.active !== null).map((w) => ({ id: w.id, x: w.passive!, y: w.active!, r: w.rank <= 1000 ? 5 : 3.5, color: `var(--viz-${w.lang})`, label: w.word, detail: `understand ${pc(w.passive)}, use ${pc(w.active)}, rank ${w.rank}`, href: statsWordUrl(w.lang, w.word) }))
	);

	const gapFinding = $derived.by(() => {
		if (goal.understand < 1) return null;
		const tested = overlap(goal) + goal.onlyUnderstand;
		const start = `Of about ${n(goal.understand)} frequent words you understand, you can use about ${n(overlap(goal))} yourself.`;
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
				<Metric label="Passive" value={n(all.understand)} sub="of {all.started} words started" help="Sum of the chances that you know the meaning now" />
				<Metric label="Active" value={n(all.use)} sub={all.understand ? `${pc(overlap(all) / all.understand)} of what you understand` : undefined} help="Sum of the chances that you can produce the word from memory now" />
				<Metric label="Tested gap" value={n(all.onlyUnderstand)} sub="{n(goal.onlyUnderstand)} of them frequent" help="Sum of the positive differences between passive and active recall for words tested in use" />
				<Metric label="Not tested in use" value={n(all.untested)} sub="{n(goal.untested)} of them frequent" help="Asked only for the meaning, or produced only on the day you met the word" />
			</div>

			<Panel title="Is the gap closing?" finding={trend} sub={view === 'Gap' ? 'The tested gap counts only words with both estimates. Untested words are shown separately.' : dual ? 'Dual FSRS · Estimated words over 42 days, including earlier answers replayed with this model.' : 'Estimated words over 42 days.'}>
				<div class="mb-3 flex flex-wrap gap-2">
					{#each gaps.length ? ['Overview', 'Active', 'Passive', 'Gap'] : ['Overview', 'Active', 'Passive'] as option}
						<button type="button" class="btn-quiet" class:font-bold={option === view} aria-pressed={option === view} onclick={() => view = option}>{option}</button>
					{/each}
				</div>
				{#if view !== 'Gap'}
					<LineChart
						series={[
							{ key: 'understand', label: 'Passive', color: 'var(--effort-review)', points: history.map((h) => ({ x: h.t, y: h.understand })) },
							{ key: 'use', label: 'Active', color: 'var(--stage-mature)', points: history.map((h) => ({ x: h.t, y: h.use })) }
						].filter(s => view === 'Overview' || s.key === (view === 'Active' ? 'use' : 'understand'))}
						xScale="time"
						xFormat={short}
						yFormat={n}
						height={200}
					/>
				{/if}
				{#if gaps.length && (view === 'Overview' || view === 'Gap')}
					{#if view === 'Overview'}
						<h3 class="mt-5 font-semibold">How much is still untested?</h3>
						<p class="mb-2 text-sm text-muted">The tested gap adds up differences where recognition is stronger. The dashed line tracks words still waiting for a production test on a later day.</p>
					{/if}
					<LineChart
						series={[
							{ key: 'gap', label: 'Tested gap', color: 'var(--stage-young)', points: gaps.map(h => ({ x: h.t, y: h.gap })) },
							{ key: 'untested', label: 'Untested in use', dashed: true, color: 'var(--effort-review)', points: gaps.map(h => ({ x: h.t, y: h.untested })) }
						]}
						xScale="time"
						xFormat={short}
						yFormat={n}
						height={180}
					/>
				{/if}
			</Panel>

			<Panel
				title="How far has each word come?"
				finding={ladderFinding}
				sub="Every word stands on the highest step it holds now."
				guide={{
					why: 'Knowing a word is not yes or no. Understanding comes first, producing it on request later, and using it by choice last.',
					read: 'Each bar is a group of words by how common they are. A word falls back when you fail to produce it on a later day.',
					action: 'Look at the frequent groups. If most words stop at “only understood”, write short texts. If they stop at “produced when asked”, new sentences and own texts are the next step.'
				}}
				method="A step counts only on a later day than you met the word, by the first answer of that day and without a hint. A new sentence is one you had never been shown for that word; the text of questions has been stored since 24 December 2026, so this step starts from zero. Own text means you used the word without revealing it and the correction kept it. This step does not expire."
			>
				<StackedBars items={levelRows} segments={LEVELS} orientation="horizontal" normalized format={(x) => String(x)} />
			</Panel>

			<Panel
				title="Which words can you use, and which do you only understand?"
				finding={gapFinding}
				sub="Words by how common they are, from the most frequent on the left."
				guide={{
					why: 'Speaking and writing need a small set of very common words, ready at once. Reading and listening need a wide set that you only have to recognise.',
					read: 'Each column is what you understand. The solid part you can also produce from memory.',
					action: 'Close the gap on the left. On the right a gap is normal and costs you nothing.'
				}}
				method={dual ? 'Two FSRS states estimate recognition and production separately. Each scheduled answer updates the tested skill and can also affect the other. We replay earlier answers with the same model. Active estimates appear after a production attempt on a later day.' : 'Figures sum estimated recall probabilities. Active recall is shown after a production attempt on a later day.'}
			>
				<StackedBars
					items={bands.map((b) => ({ label: b.label, values: { use: overlap(b), only: b.onlyUnderstand, untested: b.untested }, note: `${b.started} started` }))}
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
							<li><a class="btn font-normal" href={statsWordUrl(w.lang, w.word)} title="{w.active === null ? 'not tested in use' : `use ${pc(w.active)}`}, understand {pc(w.passive)}"><LangBadge lang={w.lang} />{w.word}</a></li>
						{/each}
					</ul>
				{:else}
					<p class="text-muted">None right now. Every frequent word you understand is also ready to use.</p>
				{/if}
			</Panel>


			<Panel
				title="Do you know the word, or only the sentence?"
				finding={noveltyFinding}
				method="Compares the first answer of a day, later than the day you met the word, without hints. The two groups are not random: a familiar sentence also means a word you have practised longer, so a small difference proves little."
			>
				<div class="grid gap-3 sm:grid-cols-2">
					{#each [['In a sentence you had never seen', novelty.fresh], ['In a sentence you had seen before', novelty.seen]] as const as [label, r] (label)}
						{@const s = share(r)}
						<Metric {label} value={s?.value ?? '—'} sub={s ? `correct, ${r.n} answers, 95% range ${s.range}` : 'no answers yet'} />
					{/each}
				</div>
			</Panel>

			<Panel
				title="Which sentences help you remember?"
				finding={sourceFinding}
				sub="Whether you still knew the word the next day it came up, after practising it in each kind of sentence."
				method="New sentences are chosen at random between everyday ones and your topics, so this is a fair test on you. Sentences from your own texts are not random: they hold words you could already use, so expect them to look better."
			>
				{#snippet controls()}<a href="/settings" class="btn">Change topics</a>{/snippet}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div class="table-scroll" tabindex="0" role="region" aria-label="Recall by kind of sentence">
					<table class="data-table">
						<thead><tr><th>Sentences</th><th>Correct at once</th><th>Still known next time</th></tr></thead>
						<tbody>
							{#each sources as s (s.key)}
								<tr>
									<td>{SOURCE[s.key]}</td>
									{#each [s.now, s.later] as r, i (i)}
										{@const x = share(r)}
										<td>{#if x}{x.value} <span class="text-faint">{x.range}, {r.n} answers</span>{:else}<span class="text-faint">no answers yet</span>{/if}</td>
									{/each}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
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
									<td>{l.aim.understand >= 1 ? pc(overlap(l.aim) / l.aim.understand) : '—'}</td>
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

			{#if dual && v.monitor}<RecallMonitor monitor={v.monitor} {langs} />{/if}
			<More count={2}>
				<Panel title="How long until a word you understand becomes one you can use?" finding={waitFinding} sub="Share of words you have produced yourself, by days since you first understood them." method="Kaplan–Meier estimate. Words you cannot produce yet count up to today, so new words do not distort the result. The curve stops when fewer than five words are left. It also depends on when the app asks, not only on you.">
					<LineChart series={[{ key: 'use', label: 'Usable', color: 'var(--stage-mature)', points: wait.curve.length > 1 ? wait.curve.map((p) => ({ x: p.x, y: p.y, note: `${p.n} words` })) : [] }]} kind="step" yDomain={[0, 1]} yFormat={pc} xFormat={(d) => `${Math.round(d * 10) / 10} d`} xLabel="days since first understood" height={200} />
				</Panel>
				<Panel title="Where does each word stand?" sub="Each dot is a word tested in use. Bottom right are the words you understand but cannot produce. Large dots are the 1000 most frequent.">
					<ScatterPlot points={dots} xScale="linear" xDomain={[0, 1]} yDomain={[0, 1]} xTicks={[0, 0.25, 0.5, 0.75, 1]} yTicks={[0, 0.25, 0.5, 0.75, 1]} xFormat={pc} yFormat={pc} xLabel="chance you understand it now" yLabel="chance you can use it now" label="Understanding against use, word by word" legend="Tap or hover a dot to see the word" empty="No words tested in use yet" />
				</Panel>
			</More>
		</div>
	{/if}
</WithLog>
