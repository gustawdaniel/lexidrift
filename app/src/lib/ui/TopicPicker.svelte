<script lang="ts">
	// Tematy, o których mogą być zdania. Zdanie codzienne zostaje, gdy temat nie pasuje do słowa.
	const MAX = 8;
	const IDEAS = ['football', 'cooking', 'travel', 'programming', 'science', 'music', 'films', 'running'];
	let { topics = $bindable(), tone = $bindable() }: { topics: string[]; tone: string } = $props();
	let typed = $state('');

	const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
	const ideas = $derived(IDEAS.filter((i) => !topics.some((t) => same(t, i))));
	function add(value: string) {
		const t = value.trim().replace(/\s+/g, ' ').slice(0, 40);
		if (t.length < 2 || topics.length >= MAX || topics.some((x) => same(x, t))) return;
		topics = [...topics, t];
		typed = '';
	}
</script>

<div>
	<label class="label-caps mb-2 block" for="topic">Topics I like</label>
	{#if topics.length}
		<ul class="mb-3 flex flex-wrap gap-2">
			{#each topics as t (t)}
				<li><button type="button" class="btn btn-on" onclick={() => (topics = topics.filter((x) => x !== t))} aria-label="Remove {t}">{t}<span aria-hidden="true">×</span></button></li>
			{/each}
		</ul>
	{/if}
	{#if topics.length < MAX}
		<div class="flex max-w-sm gap-2">
			<input
				id="topic"
				class="field min-w-0 flex-1"
				maxlength="40"
				placeholder="For example: chess"
				bind:value={typed}
				onkeydown={(e) => {
					if (e.key !== 'Enter') return;
					e.preventDefault();
					add(typed);
				}}
			/>
			<button type="button" class="btn shrink-0" onclick={() => add(typed)} disabled={typed.trim().length < 2}>Add</button>
		</div>
		{#if ideas.length && !topics.length}
			<div class="mt-2 flex flex-wrap items-center gap-1 text-[13px] text-muted">
				<span>Ideas:</span>
				{#each ideas as i (i)}<button type="button" class="btn-quiet h-8" onclick={() => add(i)}>{i}</button>{/each}
			</div>
		{/if}
	{/if}
	{#if topics.length}
		<label class="mt-4 mb-1.5 block text-[13px] text-muted" for="tone">Tone of these sentences</label>
		<input id="tone" class="field max-w-sm" maxlength="120" placeholder="For example: dry, absurd humour" bind:value={tone} />
	{/if}
	<p class="mt-2 max-w-prose text-[13px] text-muted">
		About half of the new sentences will be set in these topics, when the word fits. The rest stay everyday, so you learn the word and not one context. Topics and tone are sent to the AI that writes the sentences, so leave out anything private.
	</p>
</div>
