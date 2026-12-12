<script lang="ts" module>
	export interface GridCell {
		rank: number;
		word: string | null;
		color: string;
		detail: string;
		href?: string;
	}
</script>

<script lang="ts">
	import { goto } from '$app/navigation';
	// Mapa słownictwa w stylu kalendarza GitHuba: kwadracik = słowo, kolumna = 10 kolejnych rang,
	// wiersz-blok = 1000 słów (1–1000, 1001–2000…). Kolor = utrwalenie w pamięci, szary = jeszcze nierozpoczęte.
	let { cells, perColumn = 10, perBlock = 1000 }: { cells: GridCell[]; perColumn?: number; perBlock?: number } = $props();

	const SIZE = 9;
	const GAP = 2;
	const STEP = SIZE + GAP;
	const LABEL = 46;
	const blocks = $derived(Array.from({ length: Math.ceil(cells.length / perBlock) }, (_, b) => cells.slice(b * perBlock, (b + 1) * perBlock)));
	const columns = $derived(Math.ceil(Math.min(cells.length, perBlock) / perColumn));
	const blockH = $derived(perColumn * STEP + 14);
	const width = $derived(LABEL + columns * STEP);
	const height = $derived(blocks.length * blockH);
	let hover = $state<GridCell | null>(null);
</script>

<div class="relative">
	<svg viewBox="0 0 {width} {height}" class="h-auto w-full" role="img" aria-label="Vocabulary map by frequency rank">
		{#each blocks as block, b (b)}
			<text x="0" y={b * blockH + 10} class="fill-faint font-mono text-[8px]">{b * perBlock + 1}–{b * perBlock + block.length}</text>
			{#each block as c, i (c.rank)}
				{@const col = Math.floor(i / perColumn)}
				{@const row = i % perColumn}
				<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
				<rect
					x={LABEL + col * STEP}
					y={b * blockH + row * STEP}
					width={SIZE}
					height={SIZE}
					rx="2"
					fill={c.color}
					class={c.href ? 'cursor-pointer' : ''}
					onmouseenter={() => (hover = c)}
					onmouseleave={() => (hover = null)}
					onclick={() => c.href && (c.href.startsWith('/') ? goto(c.href) : window.open(c.href, '_blank', 'noopener'))}
				>
					<title>{c.detail}</title>
				</rect>
			{/each}
		{/each}
	</svg>
	<p class="mt-1 h-4 font-mono text-[11px] text-muted">{hover ? hover.detail : 'hover a square to see the word · click a started word for its learning history, a new one for its definition'}</p>
</div>
