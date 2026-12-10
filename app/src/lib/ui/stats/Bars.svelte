<script lang="ts">
	// Prosty wykres słupkowy (1–2 serie), bez bibliotek. Wartość null = brak danych (kreska).
	// Obsługuje zarówno hover (desktop), jak i tapnięcie (telefon) oraz pokazuje skalę osi Y.
	export interface Bar {
		label: string;
		value: number | null;
		value2?: number | null;
		note?: string; // np. n=12, w opisie po najechaniu/tapnięciu
	}
	let {
		items,
		height = 120,
		max,
		format = (v: number) => String(Math.round(v * 10) / 10),
		series = ['value', 'value2'],
		labelEvery = 1,
		color = 'bg-accent',
		color2 = 'bg-ok',
		showValues
	}: {
		items: Bar[];
		height?: number;
		max?: number;
		format?: (v: number) => string;
		series?: [string, string] | string[];
		labelEvery?: number;
		color?: string;
		color2?: string;
		showValues?: boolean;
	} = $props();

	let width = $state(320);
	let active = $state<number | null>(null);

	const two = $derived(items.some((i) => i.value2 !== undefined));
	const top = $derived(max ?? Math.max(1e-9, ...items.flatMap((i) => [i.value ?? 0, i.value2 ?? 0])));
	const hasAny = $derived(items.some((i) => (i.value ?? 0) > 0 || (i.value2 ?? 0) > 0));
	const pct = (v: number | null | undefined) => (v === null || v === undefined || v <= 0 ? 0 : Math.max(2, (v / top) * 100));
	const displayValues = $derived(showValues ?? (items.length <= 10 && !two));
	// Na wąskich ekranach rozrzedzamy gęste etykiety osi X, żeby nie ścinały się wzajemnie
	const step = $derived.by(() => {
		const minSlot = width < 420 ? 34 : 28;
		const auto = items.length ? Math.max(1, Math.ceil((items.length * minSlot) / Math.max(160, width))) : 1;
		return Math.max(labelEvery, auto);
	});
	const picked = $derived(active !== null ? items[active] ?? null : null);
</script>

<div class="w-full min-w-0" bind:clientWidth={width}>
	<!-- Pasek skali i aktywnego słupka (działa na dotyku bez hover) -->
	<div class="mb-1.5 flex min-h-4 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 font-mono text-[10px] text-faint">
		{#if picked}
			<span class="text-ink">
				<span class="text-muted">{picked.label}:</span>
				{two ? `${series[0]} ` : ''}{picked.value === null ? '—' : format(picked.value)}{#if two}
					· {series[1]} {picked.value2 === null || picked.value2 === undefined ? '—' : format(picked.value2)}{/if}{#if picked.note}
					<span class="text-faint"> · {picked.note}</span>{/if}
			</span>
		{:else if two}
			<span class="flex items-center gap-3">
				<span><span class="mr-1 inline-block h-2 w-2 rounded-[1px] {color}"></span>{series[0]}</span>
				<span><span class="mr-1 inline-block h-2 w-2 rounded-[1px] {color2}"></span>{series[1]}</span>
			</span>
		{:else}
			<span>tap or hover a bar</span>
		{/if}
		{#if hasAny}
			<span class="ml-auto shrink-0">max {format(top)}</span>
		{/if}
	</div>

	<div class="relative flex items-end gap-[2px] border-b border-line" style="height:{height}px" role="group" aria-label="Bar chart" onpointerleave={() => (active = null)}>
		<!-- delikatna linia 50% skali -->
		<div class="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-line-soft" aria-hidden="true"></div>
		{#each items as it, i (i)}
			{@const isSelected = active === i}
			<button
				type="button"
				class="group relative flex h-full min-w-0 flex-1 cursor-pointer items-end justify-center gap-[1px] border-0 bg-transparent p-0 text-left focus:outline-none"
				aria-label="{it.label}: {it.value === null ? 'no data' : format(it.value)}{it.note ? `, ${it.note}` : ''}"
				onpointerenter={() => (active = i)}
				onclick={() => (active = active === i ? null : i)}
				title="{it.label}: {series[0]} {it.value === null ? '—' : format(it.value)}{two ? ` · ${series[1]} ${it.value2 === null || it.value2 === undefined ? '—' : format(it.value2)}` : ''}{it.note ? ` · ${it.note}` : ''}"
			>
				{#if it.value === null && (!two || it.value2 === null || it.value2 === undefined)}
					<div class="h-px w-full bg-line"></div>
				{:else}
					{#if displayValues && it.value !== null && it.value > 0}
						<span class="pointer-events-none absolute -top-0.5 left-1/2 -translate-x-1/2 font-mono text-[9px] leading-none {isSelected ? 'font-semibold text-ink' : 'text-faint'}">
							{format(it.value)}
						</span>
					{/if}
					<div
						class="w-full rounded-t-[2px] {color} transition-opacity {active === null || isSelected ? 'opacity-85 group-hover:opacity-100' : 'opacity-45'}"
						style="height:{pct(it.value)}%"
					></div>
					{#if two}
						<div
							class="w-full rounded-t-[2px] {color2} transition-opacity {active === null || isSelected ? 'opacity-85 group-hover:opacity-100' : 'opacity-45'}"
							style="height:{pct(it.value2)}%"
						></div>
					{/if}
				{/if}
			</button>
		{/each}
	</div>
	<div class="mt-1 flex gap-[2px] font-mono text-[10px] text-faint">
		{#each items as it, i (i)}
			<div class="min-w-0 flex-1 truncate text-center {active === i ? 'text-ink' : ''}">{i % step === 0 ? it.label : ''}</div>
		{/each}
	</div>
</div>
