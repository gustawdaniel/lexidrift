<script lang="ts">
	// Macierz: wiersze (np. języki) × kolumny (np. poziom przewidzianego R). Komórka = faktyczna − przewidziana trafność,
	// kolor rozbieżny (niebieski = lepiej, czerwony = gorzej, szary = zgodnie z modelem), nasycenie słabnie przy małym n.
	export interface Cell {
		value: number | null; // w ułamku (0.05 = +5 pp)
		n: number;
		note?: string;
	}
	let {
		rows,
		columns,
		cells,
		rowLabel = (r: string) => r
	}: { rows: string[]; columns: string[]; cells: Cell[][]; rowLabel?: (r: string) => string } = $props();

	function bg(c: Cell): string {
		if (c.value === null || !c.n) return 'transparent';
		const strength = Math.min(1, Math.abs(c.value) / 0.25) * Math.min(1, Math.sqrt(c.n / 30));
		const pole = c.value >= 0 ? 'var(--viz-pos)' : 'var(--viz-neg)';
		return `color-mix(in oklab, ${pole} ${Math.round(strength * 85)}%, var(--viz-mid))`;
	}
	const fmt = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(0)}`;
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="table-scroll" tabindex="0" role="region" aria-label="Surplus matrix">
	<table class="w-full border-separate border-spacing-[2px] text-[11px] tabular-nums">
		<thead>
			<tr>
				<th class="sticky left-0 z-10 bg-panel"></th>
				{#each columns as c (c)}<th class="px-1 pb-1 text-center font-normal whitespace-nowrap text-faint">{c}</th>{/each}
			</tr>
		</thead>
		<tbody>
			{#each rows as r, i (r)}
				<tr>
					<td class="sticky left-0 z-10 bg-panel pr-2 whitespace-nowrap text-muted">{rowLabel(r)}</td>
					{#each cells[i] as c, j (j)}
						<td
							class="h-9 min-w-11 rounded text-center {c.value !== null && Math.abs(c.value) > 0.15 && c.n >= 10 ? 'text-white' : 'text-ink'}"
							style="background:{bg(c)}"
							title="{rowLabel(r)} · {columns[j]}: {c.value === null ? 'no data' : `${fmt(c.value)} pp`} · n={c.n}{c.note ? ` · ${c.note}` : ''}"
						>
							{#if c.value !== null && c.n}
								<div>{fmt(c.value)}</div>
								<div class="text-[9px] opacity-70">n={c.n}</div>
							{:else}<span class="text-faint">·</span>{/if}
						</td>
					{/each}
				</tr>
			{/each}
		</tbody>
	</table>
	<p class="mt-1 text-[11px] tabular-nums text-faint">cell = actual − predicted accuracy in percentage points · blue = better than FSRS expected, red = worse · faded = few answers</p>
</div>
