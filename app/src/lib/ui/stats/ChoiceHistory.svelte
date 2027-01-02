<script lang="ts">
	import { choiceSummary, choiceText, ruleLabels, runs } from '../../stats/choices';
	import { secs, pc, type Choice } from '../../stats/log';
	import CopyReview from '../CopyReview.svelte';
	import LangBadge from '../LangBadge.svelte';
	let { choices, compact = false }: { choices: Choice[]; compact?: boolean } = $props();
	const summary = $derived(choiceSummary(choices));
	const groups = $derived(runs(choices));
	let limit = $state(10);
	const time = (t: string) => new Date(t).toLocaleTimeString();
</script>

<section class="space-y-3">
	<div class="card space-y-2 p-4">
		<h2 class="font-semibold">Mix-ups · two choices</h2>
		<p class="tabular-nums">{summary.correct}/{summary.count} correct · {summary.count ? pc(summary.correct / summary.count,1) : '—'} · median {secs(summary.median)} · {(summary.ms/1000).toFixed(1)} s active</p>
		<p class="text-sm text-muted">{summary.assisted} with rule visible · {summary.count-summary.assisted} without · {summary.skipped} skipped. Scored separately from regular answers.</p>
		{#if compact}<a class="text-sm text-accent-ink" href="/words/mix-ups/history">All sentence attempts →</a>{/if}
	</div>
	{#if !compact}
		{#each groups.slice(0,limit) as group (group[0].runId)}
			{@const first = group[0]}
			{@const s = choiceSummary(group)}
			<article class="card space-y-3 p-4">
				<CopyReview label="Copy this pair for ChatGPT" review={() => choiceText(group)} />
				<h3 class="font-semibold"><LangBadge lang={first.lang} /> {first.words.join(' / ')} · {s.correct}/{s.count} correct</h3>
				<p class="text-xs text-muted">{new Date(first.shownAt).toLocaleString()} · Test {first.step+1} · {s.count} of {first.total} answered</p>
				<p class="text-sm text-muted">Rule · {first.ruleText}</p>
				<ol class="divide-y divide-line-soft">
					{#each group as c}
						<li class="space-y-1 py-3">
							<div class="flex flex-wrap justify-between gap-2">
								<p class="font-medium" lang={c.lang}>{c.index+1}. {c.prompt}</p>
								<span class="text-sm tabular-nums" title={c.timeTakenMs + ' ms'}>{(c.timeTakenMs/1000).toFixed(2)} s active</span>
							</div>
							<p class="text-sm text-muted">{c.translation}</p>
							<p class="text-sm"><strong class={c.correct === null ? 'text-muted' : c.correct ? 'text-ok' : 'text-bad'}>{c.correct === null ? 'Skipped' : c.correct ? 'Correct' : 'Incorrect'}</strong>
								· Your choice: {c.answer ?? '—'} · Expected: {c.expected}</p>
							<p class="text-xs text-muted">{time(c.shownAt)} → {time(c.answeredAt)} · {(c.wallTimeMs/1000).toFixed(2)} s total · {(c.pausedMs/1000).toFixed(2)} s paused ({c.pauseCount}) · Rule: {ruleLabels[c.rule]}</p>
						</li>
					{/each}
				</ol>
			</article>
		{/each}
		{#if groups.length > limit}<button class="btn" onclick={() => limit += 10}>Show more</button>{/if}
	{/if}
</section>
