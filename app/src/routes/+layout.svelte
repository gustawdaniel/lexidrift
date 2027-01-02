<script lang="ts">
	import '../app.css';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import type { Snippet } from 'svelte';
	import { api, errorMessage, type Me } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import { theme } from '#lib/state/theme.svelte.js';
	import UpdateBanner from '#lib/ui/UpdateBanner.svelte';
	import ThemeToggle from '#lib/ui/ThemeToggle.svelte';
	import * as Sentry from '@sentry/browser';

	let { children }: { children: Snippet } = $props();
	let meError = $state<string | null>(null);

	const nav = [
		{ href: '/', label: 'Learn', key: 'l' },
		{ href: '/write', label: 'Write', key: 'e' },
		{ href: '/words', label: 'Words', key: 'w' },
		{ href: '/listen', label: 'Listen', key: 't' },
		{ href: '/stats', label: 'Progress', key: 's' },
		{ href: '/settings', label: 'Settings', key: ',' }
	];
	const isLogin = $derived(page.url.pathname.startsWith('/login'));

	$effect(() => {
		if (!session.loggedIn && !isLogin) {
			const request = page.url.pathname === '/connect' && page.url.searchParams.get('request');
			void goto(request && /^[A-Za-z0-9_-]{43}$/.test(request) ? '/login?connect=' + request : '/login');
		}
	});

	$effect(() => {
		if (!session.loggedIn || session.me) return;
		api<Me>('/v2/me')
			.then((me) => {
				session.me = me;
				if (session.me?.id !== me.id) return; // w międzyczasie zalogowało się inne konto
				Sentry.setUser({ id: me.id }); // tylko id, bez e-maila
			})
			.catch((e) => (meError = errorMessage(e)));
	});

	// skróty jak w openinvoice: T = motyw, g + litera = nawigacja
	let pendingG = false;
	function onkey(e: KeyboardEvent) {
		if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey) return;
		if (pendingG) {
			pendingG = false;
			const target = nav.find((n) => n.key === e.key);
			if (target) void goto(target.href);
			return;
		}
		if (e.key === 'g') pendingG = true;
		else if (e.key === 't' || e.key === 'T') theme.cycle();
	}
</script>

<svelte:window onkeydown={onkey} />

{#if isLogin}
	{@render children()}
{:else if session.loggedIn}
	<div class="min-h-dvh pb-[env(safe-area-inset-bottom,0px)]">
		<header class="sticky top-0 z-30 bg-bg/80 backdrop-blur-xl pt-[env(safe-area-inset-top,0px)]">
			<div class="mx-auto flex h-13 max-w-5xl items-center gap-2 px-3 sm:gap-6 sm:px-4">
				<a href="/" class="hidden shrink-0 text-[17px] font-semibold tracking-tight sm:block" aria-label="lexidrift">
					lexi<span class="text-accent">drift</span>
				</a>
				<nav aria-label="Primary" class="no-scrollbar flex min-w-0 flex-1 items-center justify-between overflow-x-auto sm:flex-none sm:justify-start sm:gap-1">
					{#each nav as item (item.href)}
						{@const active = item.href === '/' ? page.url.pathname === '/' : page.url.pathname.startsWith(item.href)}
						<a
							href={item.href}
							aria-current={active ? 'page' : undefined}
							class="inline-flex h-9 items-center shrink-0 rounded-lg px-1.5 text-[13px] transition-colors sm:px-3 sm:text-sm {active
								? 'font-semibold text-ink'
								: 'text-muted hover:text-ink'}"
							title="Shortcut: g, then {item.key}"
						>
							{item.label}
						</a>
					{/each}
				</nav>
				<div class="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
					<span class="hidden sm:block"><ThemeToggle /></span>
					{#if session.me?.avatar}
						<a href="/settings" class="hidden rounded-full sm:block" aria-label="Settings and account">
							<img src={session.me.avatar} alt="" class="h-8 w-8 rounded-full" referrerpolicy="no-referrer" />
						</a>
					{/if}
				</div>
			</div>
		</header>
		<UpdateBanner />
		<main class="mx-auto max-w-5xl px-3 py-4 sm:px-4 sm:py-8">
			{#if meError}
				<p class="mb-4 notice-bad">Could not load your profile: {meError}</p>
			{/if}
			{@render children()}
		</main>
	</div>
{/if}
