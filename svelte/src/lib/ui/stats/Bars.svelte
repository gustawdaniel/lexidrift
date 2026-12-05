<script lang="ts">
	// Prosty wykres słupkowy (1–2 serie), bez bibliotek. Wartość null = brak danych (kreska).
	export interface Bar {
		label: string;
		value: number | null;
		value2?: number | null;
		note?: string; // np. n=12, w tooltipie
	}
	let {
		items,
		height = 120,
		max,
		format = (v: number) => String(Math.round(v * 10) / 10),
		series = ['value', 'value2'],
		labelEvery = 1,
		color = 'bg-accent',
		color2 = 'bg-ok'
	}: {
		items: Bar[];
		height?: number;
		max?: number;
		format?: (v: number) => string;
		series?: [string, string] | string[];
		labelEvery?: number;
		color?: string;
		color2?: string;
	} = $props();

	const two = $derived(items.some((i) => i.value2 !== undefined));
	const top = $derived(max ?? Math.max(1e-9, ...items.flatMap((i) => [i.value ?? 0, i.value2 ?? 0])));
	const pct = (v: number | null | undefined) => (v === null || v === undefined ? 0 : Math.max(1.5, (v / top) * 100));
</script>

<div class="w-full">
	<div class="flex items-end gap-[2px] border-b border-line" style="height:{height}px">
		{#each items as it, i (i)}
			<div
				class="group relative flex h-full min-w-0 flex-1 items-end justify-center gap-[1px]"
				title="{it.label}: {series[0]} {it.value === null ? '—' : format(it.value)}{two ? ` · ${series[1]} ${it.value2 === null || it.value2 === undefined ? '—' : format(it.value2)}` : ''}{it.note ? ` · ${it.note}` : ''}"
			>
				{#if it.value === null && (!two || it.value2 === null || it.value2 === undefined)}
					<div class="h-px w-full bg-line"></div>
				{:else}
					<div class="w-full rounded-t-[2px] {color} opacity-80 group-hover:opacity-100" style="height:{pct(it.value)}%"></div>
					{#if two}<div class="w-full rounded-t-[2px] {color2} opacity-80 group-hover:opacity-100" style="height:{pct(it.value2)}%"></div>{/if}
				{/if}
			</div>
		{/each}
	</div>
	<div class="mt-1 flex gap-[2px] font-mono text-[10px] text-faint">
		{#each items as it, i (i)}
			<div class="min-w-0 flex-1 truncate text-center">{i % labelEvery === 0 ? it.label : ''}</div>
		{/each}
	</div>
	{#if two}
		<div class="mt-1 flex gap-3 font-mono text-[10px] text-faint">
			<span><span class="mr-1 inline-block h-2 w-2 {color}"></span>{series[0]}</span>
			<span><span class="mr-1 inline-block h-2 w-2 {color2}"></span>{series[1]}</span>
		</div>
	{/if}
</div>
