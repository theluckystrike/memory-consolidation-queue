import type { WhatProFeature } from './license/github-obsidian';

export const PRO_FEATURES: WhatProFeature[] = [
	{
		id: 'batch-duplicates',
		line: 'Batch-promote multiple bullets at once with local Jaccard and trigram duplicate detection (Merge into existing note vs Create new note).',
		gate: { file: 'src/modal.ts', text: 'proNotice(BATCH_CONSOLIDATE_PRO_LEAD)' },
	},
	{
		id: 'custom-routing',
		line: 'Route #decision, #lesson, #fact, #preference, and #procedure bullets to custom folders and Markdown templates.',
		gate: { file: 'src/settings.ts', text: 'proNotice(ROUTING_TEMPLATES_PRO_LEAD)' },
	},
	{
		id: 'consolidation-digest',
		line: 'Append an automatic consolidation digest log recording every created and merged memory note with source backlinks.',
		gate: { file: 'src/settings.ts', text: 'proNotice(DIGEST_LOG_PRO_LEAD)' },
	},
	{
		id: 'atomic-batch-undo',
		line: 'Roll back an entire consolidation batch in one click, restoring exact source bullet lines and undoing created or merged notes safely.',
		gate: { file: 'src/main.ts', text: 'proNotice(BATCH_UNDO_PRO_LEAD)' },
	},
];
