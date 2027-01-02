<script lang="ts">
	import { api, ApiError, errorMessage, type Writing } from '#lib/state/api.js';
	import { session } from '../state/session.svelte';
	import CopyReview from '../ui/CopyReview.svelte';
	import { KIND, writingReview } from './writingReview';
	import { markErrors } from './mark.js';

	let { writing, meanings }: { writing: Writing; meanings?: string[] } = $props();
	const a = $derived(writing.assessment);
	const parts = $derived(markErrors(writing.text, a.errors));
	const used = $derived(a.targets.filter((t) => t.used));
	const left = $derived(a.targets.filter((t) => !t.used));

	let queued = $state<Record<string, string>>({});
	async function queue(word: string) {
		queued[word] = 'Adding…';
		try {
			await api('/v2/queue', { method: 'POST', body: { lang: writing.lang, word } });
			queued[word] = 'In your queue';
		} catch (e) {
			queued[word] = e instanceof ApiError && e.status === 409 ? 'Already in your words' : `Not added: ${errorMessage(e)}`;
		}
	}
</script>

<div class="space-y-6">
	<div>
		<CopyReview label="Copy writing and feedback for ChatGPT" review={() => writingReview(writing, session.me?.nativeLanguage ?? 'en', meanings)} />
		<h3 class="mb-1.5 text-[13px] text-muted">Your text</h3>
		<p class="max-w-prose text-[17px] leading-relaxed whitespace-pre-wrap" lang={writing.lang}>
			{#each parts as p, i (i)}{#if p.error}<mark class="rounded bg-bad-soft px-0.5 text-bad" title={p.error.fix}>{p.text}</mark>{:else}{p.text}{/if}{/each}
		</p>
	</div>

	{#if a.errors.length || a.missing.length}
		<div>
			<h3 class="mb-1.5 text-[13px] text-muted">Corrected</h3>
			<p class="max-w-prose text-[17px] leading-relaxed whitespace-pre-wrap" lang={writing.lang}>{a.corrected}</p>
		</div>
	{/if}

	{#if a.errors.length}
		<ul class="divide-y divide-line-soft border-y border-line-soft">
			{#each a.errors as e, i (i)}
				<li class="py-3">
					<p lang={writing.lang}><span class="text-bad line-through">{e.quote}</span> <span class="ml-1 font-medium text-ok">{e.fix || 'leave it out'}</span></p>
					<p class="mt-0.5 text-[13px] text-muted">{KIND[e.kind]}. {e.why}</p>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="font-medium text-ok">No mistakes found.</p>
	{/if}

	{#if a.targets.length}
		<div class="space-y-1">
			<h3 class="text-[13px] text-muted">Words to use</h3>
			{#if used.length}
				<p>You used {#each used as t, i (t.word)}{i ? ', ' : ''}<span class="font-medium {t.problem === 'meaning' ? 'text-bad' : t.problem === 'form' ? 'text-warn' : 'text-ok'}" lang={writing.lang}>{t.word}</span>{t.problem === 'meaning' ? ' (wrong meaning)' : t.problem === 'form' ? ' (wrong form)' : ''}{/each}.</p>
			{/if}
			{#if left.length}<p class="text-muted">Not used: <span lang={writing.lang}>{left.map((t) => t.word).join(', ')}</span>. They will come back in another task.</p>{/if}
		</div>
	{/if}

	{#if a.missing.length}
		<div>
			<h3 class="mb-1.5 text-[13px] text-muted">Words you were missing</h3>
			<ul class="space-y-2">
				{#each a.missing as m (m.said)}
					<li class="flex flex-wrap items-center gap-3">
						<span><span class="text-muted">{m.said}:</span> <span class="font-medium" lang={writing.lang}>{m.word}</span></span>
						{#if queued[m.word]}<span class="text-[13px] text-muted" role="status">{queued[m.word]}</span>
						{:else}<button type="button" class="btn h-8" onclick={() => queue(m.word)}>Learn this word</button>{/if}
					</li>
				{/each}
			</ul>
		</div>
	{/if}
</div>
