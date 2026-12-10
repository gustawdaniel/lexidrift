<script lang="ts">
	import '../app.css';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import type { Snippet } from 'svelte';
	import { api, errorMessage, type Me } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import { theme } from '#lib/state/theme.svelte.js';
	import ThemeToggle from '#lib/ui/ThemeToggle.svelte';
	import * as Sentry from '@sentry/browser';

	let { children }: { children: Snippet } = $props();
	let meError = $state<string | null>(null);

	const nav = [
		{ href: '/', label: 'Learn', key: 'g l' },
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
			<div class="mx-auto flex {page.url.pathname.startsWith('/stats') ? 'max-w-5xl' : 'max-w-2xl'} flex-wrap items-center gap-x-4 px-3 sm:h-12 sm:flex-nowrap sm:px-4">
				<div class="flex h-12 min-w-0 flex-1 items-center gap-2 sm:flex-none">
					<a href="/" class="shrink-0 font-mono text-[15px] font-medium tracking-tight">lexi<span class="text-accent">drift</span></a>
					<div class="ml-auto flex shrink-0 items-center gap-2 sm:hidden">
						<ThemeToggle />
						{#if session.me?.avatar}
							<img src={session.me.avatar} alt="" class="h-7 w-7 rounded-full" referrerpolicy="no-referrer" />
						{/if}
						<button class="btn h-8 px-2.5 text-xs" onclick={logout}>Log out</button>
					</div>
				</div>
				<nav
					aria-label="Primary"
					class="grid w-full grid-cols-4 border-t border-line-soft sm:flex sm:w-auto sm:gap-1 sm:border-t-0"
				>
					{#each nav as item (item.href)}
						{@const active = item.href === '/' ? page.url.pathname === '/' : page.url.pathname.startsWith(item.href)}
						<a
							href={item.href}
							aria-current={active ? 'page' : undefined}
							class="relative flex min-h-10 items-center justify-center px-2 py-1 text-[13px] transition-colors sm:min-h-0 sm:rounded-md {active
								? 'font-medium text-ink sm:bg-sunken'
								: 'text-muted hover:text-ink'}"
							title={item.key}
						>
							{item.label}
							{#if active}
								<span class="pointer-events-none absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent sm:hidden" aria-hidden="true"></span>
							{/if}
						</a>
					{/each}
				</nav>
				<div class="ml-auto hidden shrink-0 items-center gap-2 sm:flex">
					<ThemeToggle />
					{#if session.me?.avatar}
						<img src={session.me.avatar} alt="" class="h-7 w-7 rounded-full" referrerpolicy="no-referrer" />
					{/if}
					<button class="btn h-8" onclick={logout}>Log out</button>
				</div>
			</div>
		</header>
		<main class="mx-auto {page.url.pathname.startsWith('/stats') ? 'max-w-5xl' : 'max-w-2xl'} px-3 py-4 sm:px-4 sm:py-6">
			{#if meError}
				<p class="mb-4 rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">Could not load your profile: {meError}</p>
			{/if}
			{@render children()}
		</main>
	</div>
{/if}
