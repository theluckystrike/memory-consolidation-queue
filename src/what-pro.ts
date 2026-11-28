// Interactive What Pro adds modal configuration with in-memory sample demos.
// Demos run pure queue-core functions on sample strings and never read or modify vault files.
import type { App } from 'obsidian';
import type { SponsorsManager } from './license/index';
import { demoText, showWhatProAdds, type WhatProDemoFeature, type WhatProModal } from './license/github-obsidian';
import {
	applySourceUndo,
	buildAtomicMemoryNote,
	buildDigestEntry,
	extractMemoryBullets,
	findDuplicateCandidates,
	replaceBulletWithBacklink,
	resolveTargetMemoryPath,
	type ExistingMemoryNote,
	type RoutingRule,
} from './queue-core';
import { PRO_FEATURES } from './pro-features';
import { PRO_UI, SPONSORS } from './pro';

const SAMPLE_DAILY = [
	'# 2026-11-27 Daily Log',
	'- Use vault.process for all atomic markdown edits to preserve CRLF endings #decision',
	'- Always skip fenced code blocks when scanning for inline tags #lesson',
	'- Prefer concise sentence-case labels in Obsidian settings tabs #preference',
].join('\n');

const SAMPLE_EXISTING: ExistingMemoryNote[] = [
	{
		path: 'Memory/Decisions/Use vault.process for atomic edits.md',
		title: 'Use vault.process for atomic edits',
		memoryType: 'decision',
		bodyText: 'Use vault.process for atomic markdown edits so CRLF endings and concurrent edits stay safe.',
	},
	{
		path: 'Memory/Procedures/Release checklist.md',
		title: 'Release checklist',
		memoryType: 'procedure',
		bodyText: 'Run unit tests, build production bundle, and verify manifest versions before tagging.',
	},
];

const SAMPLE_ROUTING: RoutingRule[] = [
	{
		memoryType: 'decision',
		folder: 'Memory/Decisions',
		template: '# ADR: {{title}}\n\n## Decision\n{{text}}\n\n## Provenance\n- Source: {{source}}\n- Verified: {{date}} ({{confidence}})',
	},
	{
		memoryType: 'lesson',
		folder: 'Memory/Lessons',
		template: '# Lesson: {{title}}\n\n{{text}}\n\n> Logged {{date}} from {{source}}',
	},
];

const DEMOS: Record<string, (el: HTMLElement) => void> = {
	'batch-duplicates': (el) => {
		const bullets = extractMemoryBullets(SAMPLE_DAILY, 'Daily/2026-11-27.md', '2026-11-27');
		const lines = bullets.map((b) => {
			const matches = findDuplicateCandidates(b.cleanText, SAMPLE_EXISTING, 0.35, 1);
			const top = matches[0];
			if (top) {
				return `[${b.memoryType}] "${b.suggestedTitle}"\n  -> ${top.matchLevel.toUpperCase()} (${Math.round(top.score * 100)}%): Merge into [[${top.targetTitle}]]`;
			}
			return `[${b.memoryType}] "${b.suggestedTitle}"\n  -> No duplicate found: Create new atomic note`;
		});
		demoText(
			el,
			`Batch scanning ${bullets.length} bullets against ${SAMPLE_EXISTING.length} canonical memory notes (100% offline):`,
			lines.join('\n\n'),
		);
	},
	'custom-routing': (el) => {
		const bullets = extractMemoryBullets(SAMPLE_DAILY, 'Daily/2026-11-27.md', '2026-11-27');
		const decision = bullets[0]!;
		const targetPath = resolveTargetMemoryPath(
			decision,
			undefined,
			'Memory',
			SAMPLE_ROUTING,
			true,
			new Set(),
		);
		const note = buildAtomicMemoryNote(decision, {
			confidence: 'high',
			date: '2026-11-27',
			template: SAMPLE_ROUTING[0]!.template,
			isProActive: true,
		});
		demoText(
			el,
			`Routed #decision bullet -> ${targetPath} with custom ADR template:`,
			note.trim(),
		);
	},
	'consolidation-digest': (el) => {
		const digest = buildDigestEntry('batch-20261127-01', '2026-11-27', [
			{
				action: 'merged',
				memoryType: 'decision',
				targetPath: 'Memory/Decisions/Use vault.process for atomic edits.md',
				targetTitle: 'Use vault.process for atomic edits',
				sourcePath: 'Daily/2026-11-27.md',
			},
			{
				action: 'created',
				memoryType: 'lesson',
				targetPath: 'Memory/Lessons/Always skip fenced code blocks.md',
				targetTitle: 'Always skip fenced code blocks',
				sourcePath: 'Daily/2026-11-27.md',
			},
		]);
		demoText(
			el,
			'Appended automatically to Memory/Consolidation Digest.md after batch promotion:',
			digest.trim(),
		);
	},
	'atomic-batch-undo': (el) => {
		const bullets = extractMemoryBullets(SAMPLE_DAILY, 'Daily/2026-11-27.md', '2026-11-27');
		const first = bullets[0]!;
		const promoted = replaceBulletWithBacklink(
			SAMPLE_DAILY,
			first,
			'Memory/Decisions/Use vault.process for atomic edits.md',
			'Use vault.process for atomic edits',
		);
		const undone = applySourceUndo(promoted.updated, {
			sourceLineIndex: first.lineIndex,
			originalSourceLine: first.rawLine,
			replacedSourceLine: promoted.replacedLine,
		});
		demoText(
			el,
			`Atomic batch undo restored exact original line (restored=${String(undone.restored)}):`,
			`After promote:\n${promoted.replacedLine}\n\nAfter 1-click undo:\n${first.rawLine}`,
		);
	},
};

export function whatProFeatures(): WhatProDemoFeature[] {
	return PRO_FEATURES.map((f) => ({
		...f,
		demo:
			DEMOS[f.id] ??
			((el: HTMLElement) => {
				el.createEl('p', { text: f.line });
			}),
	}));
}

export function openWhatPro(app: App, pro: SponsorsManager | null, pluginId: string, pluginName: string): WhatProModal {
	return showWhatProAdds(app, pro, { pluginId, pluginName, features: whatProFeatures(), priceText: PRO_UI.priceText }, SPONSORS);
}
