import { browser, expect } from '@wdio/globals';
import { pluginId, reloadPlugin } from './load';

describe('Memory Consolidation Queue end-to-end', () => {
	it('loads and reloads without errors', async () => {
		const state = await reloadPlugin(pluginId);
		expect(state.enabled).toBe(true);
		expect(state.reloaded).toBe(true);
		expect(state.errors).toEqual([]);
	});

	it('opens the Settings tab without errors and renders ProValueCard /pro/go link', async () => {
		await browser.executeObsidian(({ app }) => {
			const setting = (app as unknown as {
				setting: { open: () => void; openTabById: (id: string) => void };
			}).setting;
			setting.open();
			setting.openTabById('memory-consolidation-queue');
		});

		await browser.waitUntil(
			async () =>
				await browser.executeObsidian(({ app }) => {
					const setting = (app as unknown as {
						setting: { activeTab?: { containerEl?: HTMLElement } };
					}).setting;
					const el =
						setting.activeTab?.containerEl ??
						document.querySelector<HTMLElement>('.modal.mod-settings .vertical-tab-content');
					return Boolean(el?.textContent?.includes('Queue and extraction'));
				}),
			{ timeout: 5000, timeoutMsg: 'Settings tab content did not render' },
		);

		const result = await browser.executeObsidian(({ app }) => {
			const setting = (app as unknown as {
				setting: { activeTab?: { containerEl?: HTMLElement }; close: () => void };
			}).setting;
			const el =
				setting.activeTab?.containerEl ??
				document.querySelector<HTMLElement>('.modal.mod-settings .vertical-tab-content');
			const text = el?.textContent ?? '';
			const cta = el?.querySelector<HTMLAnchorElement>('a.pf-pro-value-card-cta');
			const href = cta?.getAttribute('href') ?? '';
			setting.close();
			return { text, href };
		});

		expect(result.text).toContain('Queue and extraction');
		expect(result.text).toContain('Inbox folders');
		expect(result.text).toContain('Custom memory routing and templates (Pro)');
		expect(result.href).toBe('https://notemods.com/pro/go?p=memory-consolidation-queue&s=settings');
	});

	it('scans tagged bullets in the queue modal, promotes one into an atomic memory note, and writes a source backlink', async () => {
		await browser.executeObsidian(async ({ app }) => {
			if (!app.vault.getAbstractFileByPath('Daily')) {
				await app.vault.createFolder('Daily');
			}
			const dailyContent = [
				'# 2026-11-27 Daily Log',
				'- Use vault.process for atomic markdown edits #decision',
				'- Always skip fenced code blocks during tag scans #lesson',
				'```md',
				'- Ignored bullet inside code fence #fact',
				'```',
			].join('\n');
			const existing = app.vault.getAbstractFileByPath('Daily/2026-11-27.md');
			if (existing) await app.vault.modify(existing as never, dailyContent);
			else await app.vault.create('Daily/2026-11-27.md', dailyContent);

			(app as unknown as { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById(
				'memory-consolidation-queue:open-consolidation-queue',
			);
		});

		await browser.waitUntil(
			async () =>
				await browser.execute(() => {
					const cards = document.querySelectorAll('.mcq-modal .mcq-card');
					return cards.length >= 2;
				}),
			{ timeout: 6000, timeoutMsg: 'Consolidation queue modal did not render queued bullet cards' },
		);

		const modalCheck = await browser.execute(() => {
			const statsText = document.querySelector('.mcq-modal .mcq-stats-row')?.textContent ?? '';
			const upgradeHref =
				document.querySelector<HTMLAnchorElement>('.mcq-modal a.pf-pro-value-card-cta')?.getAttribute('href') ??
				'';
			const targetCard = document.querySelector<HTMLElement>(
				'.mcq-modal .mcq-card[data-bullet-id^="Daily/2026-11-27.md::"]',
			);
			const promoteBtn = targetCard?.querySelector<HTMLButtonElement>('.mcq-promote-btn') ?? null;
			promoteBtn?.click();
			return { statsText, upgradeHref, clicked: Boolean(promoteBtn) };
		});

		try {
			expect(modalCheck.clicked).toBe(true);
			expect(modalCheck.statsText).toContain('Queued:');
			expect(modalCheck.upgradeHref).toBe('https://notemods.com/pro/go?p=memory-consolidation-queue&s=queue-modal');

			await browser.waitUntil(
				async () => {
					const check = await browser.executeObsidian(async ({ app }) => {
						const memFile = app.vault.getAbstractFileByPath(
							'Memory/Use vault.process for atomic markdown edits.md',
						);
						const dailyFile = app.vault.getAbstractFileByPath('Daily/2026-11-27.md');
						const memContent = memFile ? await app.vault.read(memFile as never) : '';
						const dailyContent = dailyFile ? await app.vault.read(dailyFile as never) : '';
						return { memContent, dailyContent };
					});
					return (
						check.memContent.includes('memory_type: decision') &&
						check.memContent.includes('source: "[[Daily/2026-11-27]]"') &&
						check.memContent.includes('confidence: high') &&
						check.dailyContent.includes('→ [[Memory/Use vault.process for atomic markdown edits|')
					);
				},
				{ timeout: 6000, timeoutMsg: 'Atomic memory note or source backlink was not written' },
			);
		} finally {
			await browser.execute(() => {
				document.querySelectorAll<HTMLElement>('.modal-close-button').forEach((btn) => btn.click());
				document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
			});
		}
	});

	it('opens What Pro adds modal and runs an interactive demo without errors', async () => {
		await browser.executeObsidian(({ app }) => {
			(app as unknown as { commands: { executeCommandById: (id: string) => void } }).commands.executeCommandById(
				'memory-consolidation-queue:what-pro-adds',
			);
		});

		await browser.waitUntil(
			async () =>
				await browser.execute(() =>
					Array.from(document.querySelectorAll('.modal-title')).some((el) =>
						Boolean(el.textContent?.includes('What Pro adds')),
					),
				),
			{ timeout: 5000, timeoutMsg: 'What Pro adds modal did not open' },
		);

		const result = await browser.execute(() => {
			const modal = Array.from(document.querySelectorAll<HTMLElement>('.modal')).find((m) =>
				Boolean(m.querySelector('.modal-title')?.textContent?.includes('What Pro adds')),
			);
			const title = modal?.querySelector('.modal-title')?.textContent ?? '';
			const tryBtns = Array.from(modal?.querySelectorAll<HTMLButtonElement>('button') ?? []).filter(
				(b) => b.textContent?.trim() === 'Try it',
			);
			for (const btn of tryBtns) btn.click();
			const bodyText = modal?.querySelector('.modal-content')?.textContent ?? '';
			const closeBtn = modal?.querySelector<HTMLElement>('.modal-close-button');
			closeBtn?.click();
			return { title, demoCount: tryBtns.length, bodyText };
		});

		expect(result.title).toContain('What Pro adds');
		expect(result.demoCount).toBe(4);
		expect(result.bodyText).toContain('Use vault.process for atomic edits');
		expect(result.bodyText).toContain('Memory/Consolidation Digest.md');
		expect(result.bodyText).toContain('restored=true');
	});
});
