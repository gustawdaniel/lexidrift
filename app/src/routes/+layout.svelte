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
		{ href: '/', label: 'Learn', key: 'g l' },
		{ href: '/songs', label: 'Songs', key: 'g m' },
		{ href: '/stats', label: 'Stats', key: 'g s' },
		{ href: '/listen', label: 'Listen', key: 'g t' },
		{ href: '/settings', label: 'Settings', key: 'g ,' }
	];
	const isLogin = $derived(page.url.pathname.startsWith('/login'));

	$effect(() => {
		if (!session.loggedIn && !isLogin) void goto('/login');
	});

	$effect(() => {
		if (!session.loggedIn || session.me) return;
		api<Me>('/v2/me')
			.then((me) => {
				session.me = me;
				Sentry.setUser({ id: me.id }); // tylko id, bez e-maila
			})
			.catch((e) => (meError = errorMessage(e)));
	});

	function logout() {
		session.logout();
		void goto('/login');
	}

	// skróty jak w openinvoice: T = motyw, g+l/s/, = nawigacja
	let pendingG = false;
	function onkey(e: KeyboardEvent) {
		if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.metaKey || e.ctrlKey) return;
		if (pendingG) {
			pendingG = false;
			if (e.key === 'l') void goto('/');
			if (e.key === 'm') void goto('/songs');
			if (e.key === 's') void goto('/stats');
			if (e.key === 't') void goto('/listen');
			if (e.key === ',') void goto('/settings');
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
		<header class="border-b border-line bg-panel pt-[env(safe-area-inset-top,0px)]">
			<div class="mx-auto flex h-11 {page.url.pathname.startsWith('/stats') ? 'max-w-5xl' : page.url.pathname.startsWith('/songs') ? 'max-w-4xl' : 'max-w-2xl'} items-center gap-2 px-3 sm:h-12 sm:gap-4 sm:px-4">
				<a href="/" class="shrink-0 font-mono text-[15px] font-medium tracking-tight" aria-label="lexidrift">
					<span class="sm:hidden">l<span class="text-accent">d</span></span><span class="hidden sm:inline">lexi<span class="text-accent">drift</span></span>
				</a>
				<nav aria-label="Primary" class="flex min-w-0 items-center gap-0.5 sm:gap-1">
					{#each nav as item (item.href)}
						{@const active = item.href === '/' ? page.url.pathname === '/' : page.url.pathname.startsWith(item.href)}
						<a
							href={item.href}
							aria-current={active ? 'page' : undefined}
							class="rounded-md px-1.5 py-1 text-[12px] transition-colors sm:px-2 sm:text-[13px] {active
								? 'bg-sunken font-medium text-ink'
								: 'text-muted hover:text-ink'}"
							title={item.key}
						>
							{item.label}
						</a>
					{/each}
				</nav>
				<div class="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
					<ThemeToggle />
					{#if session.me?.avatar}
						<img src={session.me.avatar} alt="" class="hidden h-7 w-7 rounded-full sm:block" referrerpolicy="no-referrer" />
					{/if}
					<button
						class="btn h-7 w-7 px-0 sm:h-8 sm:w-auto sm:px-3"
						onclick={logout}
						aria-label="Log out"
						title="Log out"
					>
						<svg class="sm:hidden" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
							<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
							<polyline points="16 17 21 12 16 7"></polyline>
							<line x1="21" y1="12" x2="9" y2="12"></line>
						</svg>
						<span class="hidden sm:inline">Log out</span>
					</button>
				</div>
			</div>
		</header>
		<UpdateBanner />
		<main class="mx-auto {page.url.pathname.startsWith('/stats') ? 'max-w-5xl' : page.url.pathname.startsWith('/songs') ? 'max-w-4xl' : 'max-w-2xl'} px-3 py-2.5 sm:px-4 sm:py-5">
			{#if meError}
				<p class="mb-4 rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">Could not load your profile: {meError}</p>
			{/if}
			{@render children()}
		</main>
	</div>
{/if}
