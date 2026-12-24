<script lang="ts" generics="T extends string | number | boolean">
	// Wybór jednej z kilku opcji — jedyny przełącznik widoku w całej aplikacji
	let { options, value = $bindable(), label, onchange }: { options: readonly (readonly [T, string])[]; value: T; label: string; onchange?: (v: T) => void } = $props();
</script>

<div role="group" aria-label={label} class="inline-flex max-w-full flex-wrap gap-0.5 rounded-lg bg-sunken p-0.5">
	{#each options as [v, text] (String(v))}
		<button
			type="button"
			aria-pressed={value === v}
			class="h-8 cursor-pointer rounded-md px-3 text-[13px] transition-colors {value === v ? 'bg-panel font-medium text-ink shadow-xs' : 'text-muted hover:text-ink'}"
			onclick={() => {
				value = v;
				onchange?.(v);
			}}>{text}</button
		>
	{/each}
</div>
