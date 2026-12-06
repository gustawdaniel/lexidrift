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
	<div class="min-h-dvh">
		<header class="border-b border-line bg-panel">
			<div class="mx-auto flex h-12 {page.url.pathname.startsWith('/stats') ? 'max-w-5xl' : 'max-w-2xl'} items-center gap-4 px-4">
				<a href="/" class="font-mono text-[15px] font-medium tracking-tight">lexi<span class="text-accent">drift</span></a>
				<nav class="flex gap-1">
					{#each nav as item (item.href)}
						<a
							href={item.href}
							class="rounded-md px-2 py-1 text-[13px] {(item.href === '/' ? page.url.pathname === '/' : page.url.pathname.startsWith(item.href)) ? 'bg-sunken text-ink' : 'text-muted hover:text-ink'}"
							title={item.key}>{item.label}</a
						>
					{/each}
				</nav>
				<div class="ml-auto flex items-center gap-2">
					<ThemeToggle />
					{#if session.me?.avatar}
						<img src={session.me.avatar} alt="" class="h-7 w-7 rounded-full" referrerpolicy="no-referrer" />
					{/if}
					<button class="btn h-8" onclick={logout}>Log out</button>
				</div>
			</div>
		</header>
		<main class="mx-auto {page.url.pathname.startsWith('/stats') ? 'max-w-5xl' : 'max-w-2xl'} px-4 py-6">
			{#if meError}
				<p class="mb-4 rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">Could not load your profile: {meError}</p>
			{/if}
			{@render children()}
		</main>
	</div>
{/if}
