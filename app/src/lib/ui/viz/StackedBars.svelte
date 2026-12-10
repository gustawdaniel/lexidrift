<script lang="ts" module>
	export interface StackSegment {
		key: string;
		label: string;
		color: string;
	}
	export interface StackItem {
		label: string;
		values: Record<string, number>;
		note?: string;
	}
</script>

<script lang="ts">
	// Skumulowany wykres słupkowy (pionowy dla szeregów czasowych albo poziomy 100% dla lejków/rozkładów per język).
	let {
		items,
		segments,
		orientation = 'vertical',
		normalized = false,
		height = 140,
		format = (v: number) => String(Math.round(v * 10) / 10),
		empty = 'not enough data yet'
	}: {
		items: StackItem[];
		segments: StackSegment[];
		orientation?: 'vertical' | 'horizontal';
		normalized?: boolean;
		height?: number;
		format?: (v: number) => string;
		empty?: string;
	} = $props();

	let width = $state(320);
	let active = $state<number | null>(null);

	const totals = $derived(items.map((it) => segments.reduce((s, seg) => s + Math.max(0, it.values[seg.key] ?? 0), 0)));
	const maxTotal = $derived(Math.max(1e-9, ...totals));
	const hasAny = $derived(totals.some((t) => t > 0));
	const step = $derived.by(() => {
		const minSlot = width < 420 ? 36 : 30;
		return items.length ? Math.max(1, Math.ceil((items.length * minSlot) / Math.max(160, width))) : 1;
	});
	const picked = $derived(active !== null ? { it: items[active], total: totals[active] } : null);
	const pct = (v: number, tot: number) => (tot > 0 ? `${Math.round((v / tot) * 100)}%` : '0%');
</script>

<div class="w-full min-w-0" bind:clientWidth={width}>
	<!-- Legenda segmentów -->
	<div class="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-muted">
		{#each segments as seg (seg.key)}
			<span class="inline-flex items-center gap-1.5">
				<span class="inline-block h-2.5 w-2.5 shrink-0 rounded-[2px]" style="background:{seg.color}"></span>
				{seg.label}
			</span>
		{/each}
		{#if orientation === 'vertical' && hasAny}
			<span class="ml-auto text-[10px] text-faint">{normalized ? '100% share' : `max ${format(maxTotal)}`}</span>
		{/if}
	</div>

	{#if !items.length || !hasAny}
		<div class="flex h-28 items-center justify-center rounded-lg border border-dashed border-line font-mono text-xs text-faint">{empty}</div>
	{:else if orientation === 'horizontal'}
		<!-- Poziomy rozkład (np. Mastery Funnel per język) -->
		<div class="space-y-2.5" role="group" aria-label="Horizontal stacked breakdown" onpointerleave={() => (active = null)}>
			{#each items as it, i (it.label)}
				{@const tot = totals[i]}
				<button
					type="button"
					class="block w-full cursor-pointer border-0 bg-transparent p-0 text-left focus:outline-none"
					onpointerenter={() => (active = i)}
					onclick={() => (active = active === i ? null : i)}
				>
					<div class="mb-1 flex items-baseline justify-between gap-2 font-mono text-xs">
						<span class="text-ink">{it.label}</span>
						<span class="text-[11px] text-faint">{format(tot)}{it.note ? ` · ${it.note}` : ''}</span>
					</div>
					<div class="flex h-5 w-full overflow-hidden rounded-md bg-sunken">
						{#each segments as seg (seg.key)}
							{@const v = Math.max(0, it.values[seg.key] ?? 0)}
							{@const w = normalized ? (tot > 0 ? (v / tot) * 100 : 0) : (v / maxTotal) * 100}
							{#if w > 0}
								<div
									class="flex h-full items-center justify-center overflow-hidden text-[10px] font-mono text-white/95 transition-opacity {active === null || active === i ? 'opacity-95' : 'opacity-55'}"
									style="width:{w}%;background:{seg.color}"
									title="{it.label} · {seg.label}: {format(v)} ({pct(v, tot)})"
								>
									{#if w >= 12}{format(v)}{/if}
								</div>
							{/if}
						{/each}
					</div>
				</button>
			{/each}
		</div>
	{:else}
		<!-- Pionowe słupki skumulowane (np. aktywność dzienna wg kategorii) -->
		<div class="relative flex items-end gap-[2px] border-b border-line" style="height:{height}px" role="group" aria-label="Stacked bar chart" onpointerleave={() => (active = null)}>
			<div class="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-line-soft" aria-hidden="true"></div>
			{#each items as it, i (it.label + i)}
				{@const tot = totals[i]}
				{@const barH = normalized ? (tot > 0 ? 100 : 0) : tot > 0 ? Math.max(2, (tot / maxTotal) * 100) : 0}
				<button
					type="button"
					class="flex h-full min-w-0 flex-1 cursor-pointer flex-col justify-end border-0 bg-transparent p-0 focus:outline-none"
					aria-label="{it.label}: {format(tot)}"
					onpointerenter={() => (active = i)}
					onclick={() => (active = active === i ? null : i)}
				>
					{#if barH > 0}
						<div class="flex w-full flex-col-reverse overflow-hidden rounded-t-[2px] transition-opacity {active === null || active === i ? 'opacity-95' : 'opacity-45'}" style="height:{barH}%">
							{#each segments as seg (seg.key)}
								{@const v = Math.max(0, it.values[seg.key] ?? 0)}
								{#if v > 0}
									<div style="height:{(v / tot) * 100}%;background:{seg.color}"></div>
								{/if}
							{/each}
						</div>
					{:else}
						<div class="h-px w-full bg-line"></div>
					{/if}
				</button>
			{/each}
		</div>
		<div class="mt-1 flex gap-[2px] font-mono text-[10px] text-faint">
			{#each items as it, i (it.label + i)}
				<div class="min-w-0 flex-1 truncate text-center {active === i ? 'text-ink' : ''}">{i % step === 0 ? it.label : ''}</div>
			{/each}
		</div>
	{/if}

	<!-- Pasek szczegółów aktywnego wiersza / słupka -->
	<div class="mt-2 min-h-5 font-mono text-[11px] text-faint">
		{#if picked && picked.it}
			<div class="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-md bg-sunken px-2 py-1 text-ink">
				<span class="font-medium">{picked.it.label}</span>
				<span class="text-faint">total {format(picked.total)}</span>
				{#each segments as seg (seg.key)}
					{@const v = Math.max(0, picked.it.values[seg.key] ?? 0)}
					{#if v > 0}
						<span class="inline-flex items-center gap-1">
							<span class="inline-block h-2 w-2 rounded-full" style="background:{seg.color}"></span>
							<span>{seg.label}: {format(v)} ({pct(v, picked.total)})</span>
						</span>
					{/if}
				{/each}
			</div>
		{:else}
			<span class="text-[10px]">tap or hover a bar for exact breakdown</span>
		{/if}
	</div>
</div>
