<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { api, errorMessage } from '#lib/state/api.js';
	import { session } from '#lib/state/session.svelte.js';
	import ThemeToggle from '#lib/ui/ThemeToggle.svelte';

	const request = $derived(page.url.searchParams.get('connect'));
	const destination = $derived(request && /^[A-Za-z0-9_-]{43}$/.test(request) ? '/connect?request=' + request : '/');
	const CLIENT_ID: string =
		import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '659003851076-p3f3osumj0la8ug98t11kf7ihek003bg.apps.googleusercontent.com';

	let button: HTMLDivElement | undefined = $state();
	let busy = $state(false);
	let error = $state('');

	$effect(() => {
		if (session.loggedIn) void goto(destination);
	});

	async function onCredential(response: { credential: string }) {
		busy = true;
		error = '';
		try {
			const res = await api<{ token: string }>('/google-verify', { method: 'POST', body: { credential: response.credential }, auth: false });
			session.login(res.token);
			await goto(destination);
		} catch (e) {
			error = errorMessage(e);
		} finally {
			busy = false;
		}
	}

	$effect(() => {
		if (!button || session.loggedIn) return;
		const target = button;
		let cancelled = false;

		function render(google: GoogleIdentity) {
			if (cancelled) return;
			// FedCM dla przycisku w Chrome (bez starego popupu i błędów COOP), z bezpiecznym fallbackiem dla Safari/Firefox
			google.accounts.id.initialize({ client_id: CLIENT_ID, callback: onCredential, use_fedcm_for_button: true });
			google.accounts.id.renderButton(target, { type: 'standard', shape: 'pill', theme: 'outline', size: 'large', text: 'signin_with' });
		}

		const existing = (window as unknown as { google?: GoogleIdentity }).google;
		if (existing?.accounts?.id) {
			render(existing);
			return () => {
				cancelled = true;
			};
		}

		// ładujemy SDK Google wyłącznie na stronie logowania, żeby nie zaśmiecać konsoli i sieci w całej aplikacji
		let script = document.querySelector<HTMLScriptElement>('script[src="https://accounts.google.com/gsi/client"]');
		const onLoad = () => {
			const g = (window as unknown as { google?: GoogleIdentity }).google;
			if (g?.accounts?.id) render(g);
		};
		if (!script) {
			script = document.createElement('script');
			script.src = 'https://accounts.google.com/gsi/client';
			script.async = true;
			script.defer = true;
			document.head.appendChild(script);
		}
		script.addEventListener('load', onLoad, { once: true });
		return () => {
			cancelled = true;
			script?.removeEventListener('load', onLoad);
		};
	});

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
		{#if error}<p class="mt-3 notice-bad">{error}</p>{/if}
	</div>
</main>
