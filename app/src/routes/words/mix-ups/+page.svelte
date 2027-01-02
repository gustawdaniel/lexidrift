<script lang="ts">
	import { statsWordUrl } from '#lib/langs.js';
	import type { PairPlan } from '#lib/state/api.js';
	import { learn } from '#lib/state/learn.svelte.js';
	import { pc } from '#lib/stats/log.js';
	import ContrastCard from '#lib/ui/ContrastCard.svelte';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import Segmented from '#lib/ui/Segmented.svelte';
	import Metric from '#lib/ui/stats/Metric.svelte';

	// Trening par: najpierw te, które teraz psują najwięcej odpowiedzi
	const RUN = 5;
	type Filter = 'due' | 'training' | 'separated' | 'all';
	let filter = $state<Filter>('due');
	let limit = $state(25);

	const pairs = $derived(learn.mixedUp);
	const count = (s: PairPlan['status']) => pairs.filter((p) => p.status === s).length;
	const shown = $derived(filter === 'all' ? pairs : pairs.filter((p) => p.status === filter));
	const top10 = $derived([...pairs].sort((a, b) => b.mistakes - a.mistakes).slice(0, 10).reduce((s, p) => s + p.mistakes, 0));
	const perHundred = (field: 'recent' | 'previous') => (learn.typed[field] ? pairs.reduce((s, p) => s + p[field].wrong, 0) / learn.typed[field] : null);
	const now = $derived(perHundred('recent'));
	const before = $derived(perHundred('previous'));
	const next = (p: PairPlan) => {
		if (p.status === 'separated') return 'Done';
		if (p.status === 'due') return 'Now';
		const d = Math.max(1, Math.ceil((Date.parse(p.nextAt!) - Date.now()) / 86_400_000));
		return d === 1 ? 'Tomorrow' : `In ${d} days`;
	};
	const rate = (r: PairPlan['recent']) => (r.answers ? pc(r.wrong / r.answers) : '—');
</script>

{#if learn.lesson}
	<div class="max-w-2xl">
		{#if learn.lessonRun}<p class="mb-3 text-[13px] text-muted tabular-nums">Pair {learn.lessonRun.done + 1} of {learn.lessonRun.total}</p>{/if}
		<div class="card p-4 sm:p-7">
			{#key learn.lesson}<ContrastCard lesson={learn.lesson} onfinish={(correct, total) => learn.finishLesson(correct, total)} />{/key}
		</div>
	</div>
{:else}
	<div class="space-y-6">
		<a class="btn inline-flex" href="/words/mix-ups/history">Sentence history · choices and timing →</a>
		{#if learn.lessonError}<p class="notice-bad">{learn.lessonError}</p>{/if}
		{#if !learn.pairsLoaded}
			{#if !learn.lessonError}<div class="h-64 animate-pulse rounded-2xl bg-sunken" aria-label="Loading your mix-ups"></div>{/if}
		{:else if !pairs.length}
			<div class="card space-y-2 p-8">
				<h2 class="font-semibold">No mix-ups yet</h2>
				<p class="max-w-prose text-muted">A pair appears here after you type one word in place of the other twice.</p>
			</div>
		{:else}
			<div class="metrics">
				<Metric label="Caused by 10 pairs" value={pc(learn.wrongTyped ? top10 / learn.wrongTyped : null)} sub="of {learn.wrongTyped} wrong answers, 90 days" help="Share of all wrong typed answers that belong to your ten most frequent mix-ups" />
				<Metric label="Mix-ups per 100 answers" value={now === null ? '—' : (now * 100).toFixed(1)} sub={before === null ? 'last 14 days' : `${(before * 100).toFixed(1)} in the 14 days before`} tone={now !== null && before !== null && now < before ? 'ok' : undefined} />
				<Metric label="Ready to practise" value={String(count('due'))} sub="about {Math.max(1, Math.round(Math.min(RUN, count('due')) * 0.7))} min for {Math.min(RUN, count('due'))}" />
				<Metric label="Kept apart" value={String(count('separated'))} sub="{count('training')} in training" />
			</div>

			<div class="flex flex-wrap items-center justify-between gap-3">
				<Segmented label="Show" options={[['due', `Ready (${count('due')})`], ['training', `In training (${count('training')})`], ['separated', `Kept apart (${count('separated')})`], ['all', 'All']]} bind:value={filter} />
				<button type="button" class="btn-primary h-11 px-6" onclick={() => learn.runLessons(learn.duePairs.slice(0, RUN))} disabled={!learn.duePairs.length || learn.lessonLoading !== null}>
					{learn.lessonLoading ? 'Preparing…' : learn.duePairs.length ? `Practise the worst ${Math.min(RUN, learn.duePairs.length)}` : 'Nothing to practise now'}
				</button>
			</div>

			<div class="card overflow-hidden">
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<div class="table-scroll px-4 py-2 sm:px-6" tabindex="0" role="region" aria-label="Mixed-up pairs">
					<table class="data-table">
						<thead>
							<tr>
								<th>Pair</th>
								<th title="Times you typed one in place of the other in the last 90 days">Mix-ups</th>
								<th title="Mix-ups divided by all answers on these two words">14 days before</th>
								<th title="Mix-ups divided by all answers on these two words">Last 14 days</th>
								<th title="Clean tests in a row, 1, 3, 7 and 21 days apart">Progress</th>
								<th>Next test</th>
								<th><span class="sr-only">Practise</span></th>
							</tr>
						</thead>
						<tbody>
							{#each shown.slice(0, limit) as p (p.lang + p.words.join())}
								<tr>
									<td>
										<span class="inline-flex items-center gap-2 text-[15px]">
											<LangBadge lang={p.lang} />
											{#each p.words as w, i (w)}{#if i}<span class="text-faint">/</span>{/if}<a class="font-medium hover:text-accent" href={statsWordUrl(p.lang, w)}>{w}</a>{/each}
										</span>
									</td>
									<td>{p.mistakes}</td>
									<td class="text-muted" title="{p.previous.wrong} of {p.previous.answers} answers">{rate(p.previous)}</td>
									<td title="{p.recent.wrong} of {p.recent.answers} answers">{rate(p.recent)}</td>
									<td>
										<span class="inline-flex gap-1 align-middle" role="img" aria-label="{p.step} of 4 clean tests">
											{#each [0, 1, 2, 3] as i (i)}<span class="h-1.5 w-4 rounded-full {i < p.step ? 'bg-ok' : 'bg-line'}"></span>{/each}
										</span>
									</td>
									<td class="text-muted">{next(p)}</td>
									<td><button type="button" class="btn h-8" onclick={() => learn.runLessons([p])} disabled={learn.lessonLoading !== null}>{learn.lessonLoading === p.words.join('/') ? 'Preparing…' : 'Practise'}</button></td>
								</tr>
							{:else}
								<tr><td colspan="7" class="py-6 text-muted">{filter === 'due' ? 'Nothing is ready. The next tests come on the days shown under “In training”.' : 'No pairs here yet.'}</td></tr>
							{/each}
						</tbody>
					</table>
				</div>
			</div>
			{#if shown.length > limit}<button type="button" class="btn" onclick={() => (limit += 50)}>Show {Math.min(50, shown.length - limit)} more</button>{/if}

			<details class="text-[13px] leading-relaxed">
				<summary class="inline-flex h-8 cursor-pointer items-center text-muted hover:text-ink">How the training works</summary>
				<dl class="mt-2 max-w-prose space-y-2 rounded-xl bg-sunken p-4 text-muted">
					<div><dt class="font-medium text-ink">Side by side</dt><dd>Seeing two similar words together, with sentences where only one fits, teaches the difference. Repeating each word alone does not.</dd></div>
					<div><dt class="font-medium text-ink">Spaced tests</dt><dd>After a clean test the pair returns in 1, 3, 7 and 21 days, each time with new sentences. A mistake in a test starts it over. Four clean tests close the pair.</dd></div>
					<div><dt class="font-medium text-ink">Real answers decide</dt><dd>Two new mix-ups in normal sessions reopen even a closed pair. Up to three tests a day also appear between your cards.</dd></div>
					<div><dt class="font-medium text-ink">Reading the change</dt><dd>Percentages are mix-ups divided by all answers on the two words. With few answers they jump around, so point at a number to see the counts.</dd></div>
				</dl>
			</details>
		{/if}
	</div>
{/if}
