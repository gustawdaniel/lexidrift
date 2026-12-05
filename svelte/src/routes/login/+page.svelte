<script lang="ts">
	import { goto } from '$app/navigation';
	import { api, errorMessage } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import ThemeToggle from '#lib/ui/ThemeToggle.svelte';

	const CLIENT_ID: string =
		import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '659003851076-p3f3osumj0la8ug98t11kf7ihek003bg.apps.googleusercontent.com';

	let button: HTMLDivElement | undefined = $state();
	let busy = $state(false);
	let error = $state('');

	$effect(() => {
		if (session.loggedIn) void goto('/');
	});

	async function onCredential(response: { credential: string }) {
		busy = true;
		error = '';
		try {
			const res = await api<{ token: string }>('/google-verify', { method: 'POST', body: { credential: response.credential }, auth: false });
			session.login(res.token);
			await goto('/');
		} catch (e) {
			error = errorMessage(e);
		} finally {
			busy = false;
		}
	}

	$effect(() => {
		if (!button) return;
		const target = button;
		const timer = setInterval(() => {
			const google = (window as unknown as { google?: GoogleIdentity }).google;
			if (!google?.accounts?.id) return;
			clearInterval(timer);
			google.accounts.id.initialize({ client_id: CLIENT_ID, callback: onCredential, auto_select: true, use_fedcm_for_prompt: true });
			google.accounts.id.renderButton(target, { type: 'standard', shape: 'pill', theme: 'outline', size: 'large', text: 'signin_with' });
		}, 100);
		return () => clearInterval(timer);
	});

	// zapasowo: token z app.lexidrift.com (ta sama baza i to samo API)
	let pasted = $state('');
	async function useToken(event: SubmitEvent) {
		event.preventDefault();
		error = '';
		try {
			session.login(pasted.trim().replace(/^"|"$/g, ''));
			await api('/v2/me');
			await goto('/');
		} catch (e) {
			session.logout();
			error = `That token did not work: ${errorMessage(e)}`;
		}
	}

	interface GoogleIdentity {
		accounts: { id: { initialize(o: Record<string, unknown>): void; renderButton(el: HTMLElement, o: Record<string, unknown>): void } };
	}
</script>

<svelte:head><title>Log in · lexidrift</title></svelte:head>

<main class="flex min-h-dvh items-center justify-center px-4">
	<div class="w-full max-w-sm">
		<div class="flex items-center justify-between">
			<span class="font-mono text-lg font-medium tracking-tight">lexi<span class="text-accent">drift</span></span>
			<ThemeToggle />
		</div>
		<h1 class="mt-6 text-2xl font-semibold tracking-tight">Several languages, one daily session.</h1>
		<p class="mt-2 text-muted">New words and reviews mixed together, spaced with FSRS, practised in context with AI.</p>
		<div class="mt-8 min-h-11" bind:this={button} aria-busy={busy}></div>
		{#if busy}<p class="mt-3 text-sm text-muted">Signing in…</p>{/if}
		{#if error}<p class="mt-3 rounded-md border border-bad/40 bg-bad-soft px-3 py-2 text-sm text-bad">{error}</p>{/if}
		<details class="mt-8 text-sm text-muted">
			<summary class="cursor-pointer">Sign in with a token</summary>
			<form class="mt-2 flex gap-2" onsubmit={useToken}>
				<input class="field" bind:value={pasted} placeholder="JWT from app.lexidrift.com" />
				<button class="btn">Use</button>
			</form>
		</details>
	</div>
</main>
