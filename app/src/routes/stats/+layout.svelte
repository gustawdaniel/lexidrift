<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import { LANG_FLAG } from '#lib/langs.js';
	import { PERIODS, stats, vizColor } from '#lib/stats/state.svelte.js';

	let { children }: { children: Snippet } = $props();

	const tabs = [
		{ href: '/stats', label: 'Overview' },
		{ href: '/stats/tutor', label: 'AI Tutor & MCP' },
		{ href: '/stats/map', label: 'Word map' },
		{ href: '/stats/vocabulary', label: 'Vocabulary & dynamics' },
		{ href: '/stats/time', label: 'Response time' },
		{ href: '/stats/calibration', label: 'Expectation vs reality' },
		{ href: '/stats/science', label: 'Memory science' },
		{ href: '/stats/words', label: 'Words' }
	];
	const onLogTab = $derived(page.url.pathname !== '/stats' && page.url.pathname !== '/stats/tutor');

	$effect(() => {
		if (onLogTab) void stats.load();
	});

	function exportLog(format: 'json' | 'csv') {
		const log = stats.log;
		if (!log) return;
		let blob: Blob;
		if (format === 'json') blob = new Blob([JSON.stringify(log)], { type: 'application/json' });
		else {
			const cols = ['time', 'lang', 'word', 'rank', 'mode', 'source', 'correct', 'ms', 'median_ms', 'hint', 'R_before', 'committed', 'score', 'rating', 'elapsed_days', 'S_before', 'S_after', 'D_before', 'attempt', 'gap_cards', 'answer_len'];
			const esc = (v: unknown) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
			const lines = log.answers.map((a) =>
				[new Date(a.t).toISOString(), a.lang, a.word, a.rank, a.mode, a.source, a.ok ? 1 : 0, a.ms, a.med, a.hint, a.R, a.committed ? 1 : 0, a.score, a.rating, a.elapsed, a.S, a.Sa, a.D, a.attempt, a.gap, a.len].map(esc).join(',')
			);
			blob = new Blob([[cols.join(','), ...lines].join('\n')], { type: 'text/csv' });
		}
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = `lexidrift-answers-${log.generatedAt.slice(0, 10)}.${format}`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 5000);
	}
</script>

<nav aria-label="Stats sections" class="no-scrollbar mb-4 flex gap-1 overflow-x-auto border-b border-line whitespace-nowrap">
	{#each tabs as t (t.href)}
		{@const active = page.url.pathname === t.href}
		<a
			href={t.href}
			aria-current={active ? 'page' : undefined}
			class="-mb-px inline-flex min-h-10 shrink-0 items-center border-b-2 px-3 py-1.5 text-[13px] transition-colors sm:min-h-0 sm:px-2.5 {active
				? 'border-accent font-medium text-ink'
				: 'border-transparent text-muted hover:text-ink'}">{t.label}</a
		>
	{/each}
</nav>

{#if onLogTab}
	<div class="mb-4 flex flex-wrap items-center justify-between gap-2">
		<div class="flex flex-wrap items-center gap-1.5">
			{#each stats.langs as l (l)}
				{@const on = !stats.hidden.includes(l)}
				<button
					class="inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-xs sm:min-h-0 {on
						? 'border-line bg-panel text-ink'
						: 'border-line-soft text-faint line-through'}"
					onclick={() => stats.toggle(l)}
					aria-pressed={on}
					title="show / hide {l}"
				>
					<span class="inline-block h-2 w-2 rounded-full" style="background:{on ? vizColor(l) : 'var(--line)'}"></span>{LANG_FLAG[l]} {l}
				</button>
			{/each}
		</div>
		<div class="flex flex-wrap items-center gap-1.5">
			<select class="field h-8 w-auto py-0 text-xs sm:h-7" bind:value={stats.period} aria-label="Period">
				{#each PERIODS as p (p.value)}<option value={p.value}>{p.label}</option>{/each}
			</select>
			<button class="btn h-8 px-2.5 text-xs sm:h-7" onclick={() => stats.load(true)} disabled={stats.loading}>{stats.loading ? 'loading…' : 'refresh'}</button>
			<button class="btn h-8 px-2.5 text-xs sm:h-7" onclick={() => exportLog('csv')} disabled={!stats.log} title="every answer as a row — for pandas / R / a spreadsheet">csv</button>
			<button class="btn h-8 px-2.5 text-xs sm:h-7" onclick={() => exportLog('json')} disabled={!stats.log}>json</button>
		</div>
	</div>
	{#if stats.error}
		<p class="rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">{stats.error}</p>
	{:else if !stats.log}
		<div class="h-40 animate-pulse rounded-xl bg-sunken"></div>
	{:else}
		{#if stats.log.truncated}<p class="mb-3 font-mono text-[11px] text-warn">showing the latest 100 000 answers</p>{/if}
		{@render children()}
	{/if}
{:else}
	{@render children()}
{/if}
