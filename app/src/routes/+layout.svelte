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
		<header class="sticky top-0 z-30 border-b border-line bg-panel pt-[env(safe-area-inset-top,0px)]">
			<div class="mx-auto flex h-13 {page.url.pathname.startsWith('/stats') ? 'max-w-5xl' : page.url.pathname.startsWith('/songs') ? 'max-w-4xl' : 'max-w-2xl'} items-center gap-2 px-3 sm:gap-6 sm:px-4">
				<a href="/" class="shrink-0 text-[17px] font-semibold tracking-tight" aria-label="lexidrift">
					<span class="sm:hidden">l<span class="text-accent">d</span></span><span class="hidden sm:inline">lexi<span class="text-accent">drift</span></span>
				</a>
				<nav aria-label="Primary" class="flex min-w-0 items-center gap-0.5 sm:gap-1">
					{#each nav as item (item.href)}
						{@const active = item.href === '/' ? page.url.pathname === '/' : page.url.pathname.startsWith(item.href)}
						<a
							href={item.href}
							aria-current={active ? 'page' : undefined}
							class="inline-flex h-9 items-center rounded-lg px-2 text-[13px] transition-colors sm:px-3 sm:text-sm {active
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
						<a href="/settings" class="hidden rounded-full sm:block" aria-label="Settings and account">
							<img src={session.me.avatar} alt="" class="h-8 w-8 rounded-full" referrerpolicy="no-referrer" />
						</a>
					{/if}
				</div>
			</div>
		</header>
		<UpdateBanner />
		<main class="mx-auto {page.url.pathname.startsWith('/stats') ? 'max-w-5xl' : page.url.pathname.startsWith('/songs') ? 'max-w-4xl' : 'max-w-2xl'} px-3 py-4 sm:px-4 sm:py-8">
			{#if meError}
				<p class="mb-4 rounded-lg border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">Could not load your profile: {meError}</p>
			{/if}
			{@render children()}
		</main>
	</div>
{/if}
