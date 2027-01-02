<script lang="ts">
	import { LANG_NAME } from '#lib/langs.js';
	import { partsOf, type KnownLang } from '#lib/stats/known.js';
	import LangBadge from '#lib/ui/LangBadge.svelte';
	import Panel from '#lib/ui/stats/Panel.svelte';

	// Ile słów rozumiesz i ile umiesz użyć, w każdym języku. Blade = oszacowane, bez sprawdzenia tych słów.
	let { langs }: { langs: KnownLang[] } = $props();

	const n = (x: number) => (x >= 1000 ? Math.round(x / 100) * 100 : Math.round(x)).toLocaleString('en-GB');
	const pct = (x: number, total: number) => `${Math.max(0, (x / total) * 100)}%`;
</script>

<Panel title="How many words do you know?" sub="Out of the 50,000 most frequent word forms. Each number adds up the chances that you know each word: from your answers where a word was tested, estimated where it was not.">
	<div class="mb-5 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted">
		<span class="flex items-center gap-1.5"><span class="h-2.5 w-2.5 rounded-sm bg-[var(--stage-mature)]"></span>you can use it</span>
		<span class="flex items-center gap-1.5"><span class="h-2.5 w-2.5 rounded-sm bg-[var(--stage-young)]"></span>you only understand it</span>
		<span class="flex items-center gap-1.5"><span class="h-2.5 w-2.5 rounded-sm bg-[var(--stage-mature)] opacity-35"></span>pale: estimated, those words were not tested</span>
	</div>
	<div class="grid gap-x-10 gap-y-8 md:grid-cols-2">
		{#each langs as l (l.lang)}
			<section aria-label={LANG_NAME[l.lang]}>
				<h3 class="flex items-center gap-2 font-semibold"><LangBadge lang={l.lang} />{LANG_NAME[l.lang]}</h3>
				<dl class="mt-2 grid grid-cols-2 gap-4 tabular-nums">
					{#each [['Understand', l.passive], ['Can use', l.active]] as const as [name, s] (name)}
						<div>
							<dt class="text-[13px] text-muted">{name}</dt>
							<dd><span class="text-2xl font-semibold">{n(s.mean)}</span><span class="block text-[13px] text-muted">likely {n(s.lo)} to {n(s.hi)}</span></dd>
						</div>
					{/each}
				</dl>
				<table class="mt-3 w-full text-[13px] tabular-nums">
					<thead class="text-left text-muted"><tr><th class="w-28 pb-1 font-normal">Most frequent</th><th class="pb-1"><span class="sr-only">Share</span></th><th class="w-16 pb-1 text-right font-normal">underst.</th><th class="w-14 pb-1 text-right font-normal">use</th></tr></thead>
					<tbody>
						{#each l.bands as b (b.from)}
							<tr title="Tested: {b.tested.meaning} words for the meaning, {b.tested.use} for use">
								<td class="py-1 text-muted">{b.from.toLocaleString('en-GB')}–{b.to.toLocaleString('en-GB')}</td>
								<td class="py-1">
									<div class="flex h-3 overflow-hidden rounded-sm bg-[var(--viz-mid)]">
										{#each partsOf(b) as p, i (i)}<span class="{p.skill === 'use' ? 'bg-[var(--stage-mature)]' : 'bg-[var(--stage-young)]'} {p.sure ? '' : 'opacity-35'}" style="width:{pct(p.words, b.total)}"></span>{/each}
									</div>
								</td>
								<td class="py-1 text-right">{n(b.passive.mean)}</td>
								<td class="py-1 text-right">{n(b.active.mean)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
				<p class="mt-2 text-[13px] text-muted">
					Quick checks so far: {l.checks.meaning} of meaning, {l.checks.use} of use.{#if !l.checks.use}{' '}For words you have not started, “can use” is still a guess.{/if}
				</p>
			</section>
		{/each}
	</div>
	<p class="mt-6 text-[13px] text-muted">Your sessions ask up to five quick checks a day per language, about the words that make these numbers most certain, and fewer once more checks would change little. They do not take the place of new words.</p>
</Panel>
