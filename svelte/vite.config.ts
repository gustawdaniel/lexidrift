import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			compilerOptions: {
				runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true)
			},
			// single page app: Caddy serves 200.html for unknown paths
			adapter: adapter({ fallback: '200.html' })
		})
	],
	server: { port: 7100, strictPort: true },
	test: { include: ['src/**/*.test.ts'] }
});
