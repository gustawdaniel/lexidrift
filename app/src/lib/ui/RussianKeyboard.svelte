<script lang="ts">
	import { onDestroy } from 'svelte';
	import { JCUKEN_EXTRAS, JCUKEN_ROWS, PHONETIC_EXTRAS, PHONETIC_ROWS, RU_KEYBOARD_MODES, TRANSLIT_QUICK_KEYS, type KeyCap } from '../russianKeyboard';
	import { prefs } from '../state/prefs.svelte';

	// Wirtualna klawiatura rosyjska + przełącznik trybów dla pola z odpowiedzią po rosyjsku.
	// Na ekranach dotykowych (touch) w trybie phonetic/jcuken dokuje się u dołu ekranu (przy inputmode="none").
	// Na desktopie pokazuje zwijalny panel w stylu russian.typeit.org z podpowiedzią klawiszy QWERTY.
	let {
		touch,
		disabled = false,
		onchar,
		onbackspace,
		onsubmit
	}: {
		touch: boolean;
		disabled?: boolean;
		onchar: (ch: string) => void;
		onbackspace: () => void;
		onsubmit: () => void;
	} = $props();

	let shift = $state(false);
	const mode = $derived(prefs.ruKeyboard);
	const rows = $derived(mode === 'jcuken' ? JCUKEN_ROWS : PHONETIC_ROWS);
	const extras = $derived(mode === 'jcuken' ? JCUKEN_EXTRAS : PHONETIC_EXTRAS);
	const isLayoutMode = $derived(mode === 'phonetic' || mode === 'jcuken');
	const docked = $derived(touch && isLayoutMode);

	// przytrzymanie Backspace powtarza kasowanie
	let repeatDelay: ReturnType<typeof setTimeout> | null = null;
	let repeatTick: ReturnType<typeof setInterval> | null = null;

	function stopRepeat() {
		if (repeatDelay) clearTimeout(repeatDelay);
		if (repeatTick) clearInterval(repeatTick);
		repeatDelay = null;
		repeatTick = null;
	}

	onDestroy(stopRepeat);

	function pressChar(cap: KeyCap, e: PointerEvent) {
		e.preventDefault();
		if (disabled) return;
		onchar(shift ? cap.upper : cap.lower);
		if (shift) shift = false;
	}

	function pressRaw(ch: string, e: PointerEvent) {
		e.preventDefault();
		if (disabled) return;
		onchar(shift ? ch.toUpperCase() : ch);
		if (shift) shift = false;
	}

	function pressSpace(e: PointerEvent) {
		e.preventDefault();
		if (disabled) return;
		onchar(' ');
	}

	function startBackspace(e: PointerEvent) {
		e.preventDefault();
		if (disabled) return;
		onbackspace();
		stopRepeat();
		repeatDelay = setTimeout(() => {
			repeatTick = setInterval(() => onbackspace(), 65);
		}, 420);
	}

	function pressSubmit(e: PointerEvent) {
		e.preventDefault();
		if (disabled) return;
		onsubmit();
	}

	function toggleShift(e: PointerEvent) {
		e.preventDefault();
		if (disabled) return;
		shift = !shift;
	}
</script>

<!-- Pasek trybów pod polem tekstowym (ukryty gdy dokowana klawiatura na mobile ma własny pasek u góry) -->
{#if !docked}
	<div class="flex flex-wrap items-center gap-1.5 text-[11px] text-faint">
		<span class="font-mono uppercase tracking-wider">RU:</span>
		{#each RU_KEYBOARD_MODES as m (m.id)}
			<button
				type="button"
				tabindex="-1"
				class="cursor-pointer rounded border px-1.5 py-0.5 transition-colors {mode === m.id
					? 'border-accent bg-accent-soft font-medium text-accent-ink'
					: 'border-line bg-panel text-muted hover:bg-sunken'}"
				title={m.hint}
				aria-pressed={mode === m.id}
				onpointerdown={(e) => {
					e.preventDefault();
					prefs.setRuKeyboard(m.id);
				}}
			>
				{m.short}
			</button>
		{/each}
		{#if isLayoutMode}
			<button
				type="button"
				tabindex="-1"
				class="ml-auto cursor-pointer text-[11px] text-faint hover:text-muted"
				onpointerdown={(e) => {
					e.preventDefault();
					prefs.setRuKeyboardOpen(!prefs.ruKeyboardOpen);
				}}
			>
				{prefs.ruKeyboardOpen ? 'hide keys' : 'show keys'}
			</button>
		{/if}
	</div>
{/if}

<!-- Tryb Translit: szybki pasek liter trudniejszych / dwuznaków -->
{#if mode === 'translit'}
	<div class="flex flex-wrap gap-1">
		{#each TRANSLIT_QUICK_KEYS as item (item.char)}
			<button
				type="button"
				tabindex="-1"
				{disabled}
				class="flex min-w-[2rem] flex-1 cursor-pointer flex-col items-center justify-center rounded border border-line bg-sunken px-1 py-1 leading-none select-none hover:bg-panel active:scale-95 active:bg-accent active:text-on-accent disabled:opacity-50"
				style="touch-action: manipulation"
				title="{item.char} ({item.hint})"
				onpointerdown={(e) => pressRaw(item.char, e)}
			>
				<span class="text-sm font-medium">{shift ? item.char.toUpperCase() : item.char}</span>
				<span class="mt-0.5 font-mono text-[9px] text-faint">{item.hint}</span>
			</button>
		{/each}
	</div>
{/if}

<!-- Desktop: kompaktowa klikalna klawiatura w stylu TypeIt (z podglądem klawiszy QWERTY) -->
{#if isLayoutMode && !docked && prefs.ruKeyboardOpen}
	<div class="space-y-1 rounded-lg border border-line bg-sunken/70 p-2 select-none" role="group" aria-label="Russian virtual keyboard">
		{#each rows as row, ri (ri)}
			<div class="flex gap-1">
				{#if ri === 2}
					<button
						type="button"
						tabindex="-1"
						{disabled}
						class="flex h-9 w-10 shrink-0 cursor-pointer items-center justify-center rounded border text-xs font-medium {shift
							? 'border-accent bg-accent text-on-accent'
							: 'border-line bg-panel text-muted hover:bg-sunken'}"
						aria-label="Shift"
						aria-pressed={shift}
						onpointerdown={toggleShift}
					>
						⇧
					</button>
				{/if}
				{#each row as cap (cap.lower)}
					<button
						type="button"
						tabindex="-1"
						{disabled}
						class="relative flex h-9 min-w-0 flex-1 cursor-pointer items-center justify-center rounded border border-line bg-panel text-sm font-medium text-ink hover:border-accent/60 hover:bg-accent-soft/40 active:scale-95 active:bg-accent active:text-on-accent disabled:opacity-50"
						title={cap.key ? `${cap.lower} (key: ${cap.key})` : cap.lower}
						onpointerdown={(e) => pressChar(cap, e)}
					>
						<span>{shift ? cap.upper : cap.lower}</span>
						{#if cap.key}
							<span class="pointer-events-none absolute top-0.5 right-1 font-mono text-[9px] leading-none text-faint">{cap.key}</span>
						{/if}
					</button>
				{/each}
				{#if ri === 2}
					<button
						type="button"
						tabindex="-1"
						{disabled}
						class="flex h-9 w-11 shrink-0 cursor-pointer items-center justify-center rounded border border-line bg-panel text-xs text-muted hover:bg-sunken active:bg-bad-soft"
						aria-label="Backspace"
						onpointerdown={startBackspace}
						onpointerup={stopRepeat}
						onpointercancel={stopRepeat}
						onpointerleave={stopRepeat}
					>
						⌫
					</button>
				{/if}
			</div>
		{/each}
		<div class="flex gap-1">
			{#each extras as cap (cap.lower)}
				<button
					type="button"
					tabindex="-1"
					{disabled}
					class="relative flex h-8 w-12 shrink-0 cursor-pointer items-center justify-center rounded border border-line bg-panel text-sm font-medium text-ink hover:border-accent/60 hover:bg-accent-soft/40 active:scale-95 active:bg-accent active:text-on-accent disabled:opacity-50"
					title={cap.key ? `${cap.lower} (key: ${cap.key})` : cap.lower}
					onpointerdown={(e) => pressChar(cap, e)}
				>
					<span>{shift ? cap.upper : cap.lower}</span>
					{#if cap.key}
						<span class="pointer-events-none absolute top-0.5 right-1 font-mono text-[9px] leading-none text-faint">{cap.key}</span>
					{/if}
				</button>
			{/each}
			<button
				type="button"
				tabindex="-1"
				{disabled}
				class="flex h-8 flex-1 cursor-pointer items-center justify-center rounded border border-line bg-panel text-xs text-faint hover:bg-sunken active:bg-accent active:text-on-accent disabled:opacity-50"
				onpointerdown={pressSpace}
			>
				space
			</button>
		</div>
	</div>
{/if}

<!-- Telefon (ekran dotykowy): pełnoszerokościowa klawiatura rosyjska dokowana u dołu ekranu -->
{#if docked}
	<!-- odstęp w układzie strony, żeby karta i pole nie chowały się za dokowaną klawiaturą -->
	<div class="h-60" aria-hidden="true"></div>
	<div
		class="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-panel/95 px-1 pt-1.5 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_-4px_20px_rgba(0,0,0,0.12)] backdrop-blur-sm select-none"
		style="touch-action: manipulation"
		role="group"
		aria-label="Russian touch keyboard"
	>
		<div class="mx-auto max-w-lg space-y-1.5">
			<div class="flex items-center gap-1 px-0.5 text-[11px]">
				<span class="font-mono text-faint uppercase">RU</span>
				{#each RU_KEYBOARD_MODES as m (m.id)}
					<button
						type="button"
						tabindex="-1"
						class="rounded border px-2 py-0.5 {mode === m.id
							? 'border-accent bg-accent-soft font-medium text-accent-ink'
							: 'border-line bg-sunken text-muted'}"
						aria-pressed={mode === m.id}
						onpointerdown={(e) => {
							e.preventDefault();
							prefs.setRuKeyboard(m.id);
						}}
					>
						{m.short}
					</button>
				{/each}
			</div>

			{#each rows as row, ri (ri)}
				<div class="flex gap-1">
					{#if ri === 2}
						<button
							type="button"
							tabindex="-1"
							{disabled}
							class="flex h-11 min-w-[2.25rem] flex-[1.2] items-center justify-center rounded-md border text-sm font-medium {shift
								? 'border-accent bg-accent text-on-accent'
								: 'border-line bg-sunken text-ink'}"
							aria-label="Shift"
							aria-pressed={shift}
							onpointerdown={toggleShift}
						>
							⇧
						</button>
					{/if}
					{#each row as cap (cap.lower)}
						<button
							type="button"
							tabindex="-1"
							{disabled}
							class="flex h-11 min-w-0 flex-1 items-center justify-center rounded-md border border-line bg-sunken text-base font-medium text-ink active:scale-95 active:bg-accent active:text-on-accent disabled:opacity-50"
							onpointerdown={(e) => pressChar(cap, e)}
						>
							{shift ? cap.upper : cap.lower}
						</button>
					{/each}
					{#if ri === 2}
						<button
							type="button"
							tabindex="-1"
							{disabled}
							class="flex h-11 min-w-[2.5rem] flex-[1.3] items-center justify-center rounded-md border border-line bg-sunken text-sm text-ink active:bg-bad-soft"
							aria-label="Backspace"
							onpointerdown={startBackspace}
							onpointerup={stopRepeat}
							onpointercancel={stopRepeat}
							onpointerleave={stopRepeat}
						>
							⌫
						</button>
					{/if}
				</div>
			{/each}

			<div class="flex gap-1">
				{#each extras as cap (cap.lower)}
					<button
						type="button"
						tabindex="-1"
						{disabled}
						class="flex h-11 w-12 shrink-0 items-center justify-center rounded-md border border-line bg-sunken text-base font-medium text-ink active:scale-95 active:bg-accent active:text-on-accent disabled:opacity-50"
						onpointerdown={(e) => pressChar(cap, e)}
					>
						{shift ? cap.upper : cap.lower}
					</button>
				{/each}
				<button
					type="button"
					tabindex="-1"
					{disabled}
					class="flex h-11 flex-1 items-center justify-center rounded-md border border-line bg-sunken text-xs text-muted active:bg-accent active:text-on-accent disabled:opacity-50"
					onpointerdown={pressSpace}
				>
					пробел
				</button>
				<button
					type="button"
					tabindex="-1"
					{disabled}
					class="flex h-11 w-20 shrink-0 items-center justify-center rounded-md bg-accent text-sm font-medium text-on-accent active:brightness-110 disabled:opacity-50"
					onpointerdown={pressSubmit}
				>
					Check ⏎
				</button>
			</div>
		</div>
	</div>
{/if}
