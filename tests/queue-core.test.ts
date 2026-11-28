import { describe, expect, it } from 'vitest';
import {
	appendDigestContent,
	applyMergedNoteUndo,
	applySourceUndo,
	buildAtomicMemoryNote,
	buildDigestEntry,
	buildMergedMemoryContent,
	computeMemorySimilarity,
	extractMemoryBullets,
	extractMemoryTypeFromFrontmatter,
	findDuplicateCandidates,
	isSourceNoteMatch,
	normalizeVaultPath,
	parseFolderList,
	replaceBulletWithBacklink,
	resolveTargetMemoryPath,
	sanitizeNoteFilename,
	type ExistingMemoryNote,
	type RoutingRule,
} from '../src/queue-core';
import { proGoUrl } from '../src/pro';
import { DEFAULT_ROUTING_RULES, normalizeSettings } from '../src/settings';

describe('extractMemoryBullets', () => {
	it('extracts all 5 memory tags and skips frontmatter, fenced code blocks, inline code, URLs, and promoted lines', () => {
		const content = [
			'---',
			'tags: [decision, fact]',
			'---',
			'# Daily Note',
			'- Use vault.process for atomic markdown writes #decision',
			'* Always verify CRLF line endings on Windows #lesson',
			'+ SQLite WAL mode supports concurrent readers #fact',
			'1. Prefer sentence case in Obsidian settings #preference',
			'- [ ] Run vitest before every release #procedure/release',
			'```markdown',
			'- Should be skipped inside backtick fence #decision',
			'```',
			'~~~',
			'- Should be skipped inside tilde fence #lesson',
			'~~~',
			'- Inline code `#fact` and URL https://example.com/#preference are ignored',
			'- Already promoted bullet #decision → [[Memory/Existing|Existing]]',
			'- Word boundary check #decisions and foo#fact should not match',
		].join('\n');

		const bullets = extractMemoryBullets(content, 'Daily/2026-11-27.md', '2026-11-27');
		expect(bullets.map((b) => b.memoryType)).toEqual([
			'decision',
			'lesson',
			'fact',
			'preference',
			'procedure',
		]);
		expect(bullets[0]?.cleanText).toBe('Use vault.process for atomic markdown writes');
		expect(bullets[0]?.lineIndex).toBe(4);
		expect(bullets[4]?.checkbox).toBe('[ ] ');
		expect(bullets[4]?.cleanText).toBe('Run vitest before every release');
	});

	it('preserves non-memory user tags while stripping memory tags', () => {
		const content = '- Keep core pure #decision #architecture';
		const bullets = extractMemoryBullets(content, 'Daily/today.md', 'today');
		expect(bullets).toHaveLength(1);
		expect(bullets[0]?.cleanText).toBe('Keep core pure #architecture');
	});

	it('supports CRLF source files cleanly', () => {
		const content = '# Log\r\n- Never block main thread #lesson\r\n- Check mobile layout #preference\r\n';
		const bullets = extractMemoryBullets(content, 'Daily/win.md', 'win');
		expect(bullets).toHaveLength(2);
		expect(bullets[0]?.rawLine).toBe('- Never block main thread #lesson');
		expect(bullets[1]?.lineIndex).toBe(2);
	});
});

describe('buildAtomicMemoryNote & resolveTargetMemoryPath', () => {
	it('generates structured YAML frontmatter with required fields and proper escaping', () => {
		const [bullet] = extractMemoryBullets(
			'- Use "strict" TypeScript mode #decision',
			'Daily/2026-11-27.md',
			'2026-11-27',
		);
		const note = buildAtomicMemoryNote(bullet!, {
			confidence: 'high',
			date: '2026-11-27',
		});

		expect(note).toContain('memory_type: decision');
		expect(note).toContain('source: "[[Daily/2026-11-27]]"');
		expect(note).toContain('created: 2026-11-27');
		expect(note).toContain('confidence: high');
		expect(note).toContain('last_verified: 2026-11-27');
		expect(note).toContain('> Source: [[Daily/2026-11-27|2026-11-27]]');
		expect(extractMemoryTypeFromFrontmatter(note)).toBe('decision');
	});

	it('applies Pro custom routing folders, custom templates, and filename deduplication', () => {
		const [bullet] = extractMemoryBullets(
			'- Prefer local-first tools #preference',
			'Inbox/notes.md',
			'notes',
		);
		const rules: RoutingRule[] = [
			{
				memoryType: 'preference',
				folder: 'Memory/Prefs',
				template: '# Pref: {{title}}\n\nType={{type}} Conf={{confidence}}\n{{text}}\nRef: {{source}} ({{date}})',
			},
		];
		const existing = new Set(['Memory/Prefs/Prefer local-first tools.md']);
		const freePath = resolveTargetMemoryPath(bullet!, undefined, 'Memory', rules, false, existing);
		const proPath = resolveTargetMemoryPath(bullet!, undefined, 'Memory', rules, true, existing);

		expect(freePath).toBe('Memory/Prefer local-first tools.md');
		expect(proPath).toBe('Memory/Prefs/Prefer local-first tools-2.md');

		const note = buildAtomicMemoryNote(bullet!, {
			confidence: 'medium',
			date: '2026-11-27',
			template: rules[0]!.template,
			isProActive: true,
		});
		expect(note).toContain('# Pref: Prefer local-first tools');
		expect(note).toContain('Type=preference Conf=medium');
		expect(note).toContain('Ref: [[Inbox/notes|notes]] (2026-11-27)');
	});

	it('sanitizes illegal characters in note filenames', () => {
		expect(sanitizeNoteFilename('Use `vault.process`: A/B *test* [[Link|Alias]]')).toBe(
			'Use vault.process A B test Alias',
		);
	});
});

describe('replaceBulletWithBacklink & CRLF preservation', () => {
	it('replaces the exact bullet line with a backlink and preserves CRLF endings', () => {
		const source = '# Daily\r\n- Use vault.process for atomic edits #decision\r\n- Another line\r\n';
		const [bullet] = extractMemoryBullets(source, 'Daily/2026-11-27.md', '2026-11-27');
		const res = replaceBulletWithBacklink(
			source,
			bullet!,
			'Memory/Use vault.process for atomic edits.md',
			'Use vault.process for atomic edits',
		);

		expect(res.changed).toBe(true);
		expect(res.updated).toBe(
			'# Daily\r\n- Use vault.process for atomic edits → [[Memory/Use vault.process for atomic edits|Use vault.process for atomic edits]]\r\n- Another line\r\n',
		);
		// Re-scanning skips already-promoted bullet.
		expect(extractMemoryBullets(res.updated, 'Daily/2026-11-27.md', '2026-11-27')).toHaveLength(0);
	});

	it('refuses to corrupt the wrong line if the expected bullet was modified', () => {
		const original = '- First bullet #fact\n- Second bullet #lesson\n';
		const [bullet] = extractMemoryBullets(original, 'Daily/a.md', 'a');
		const edited = '- First bullet was rewritten by user\n- Second bullet #lesson\n';
		const res = replaceBulletWithBacklink(edited, bullet!, 'Memory/First.md', 'First');
		expect(res.changed).toBe(false);
		expect(res.updated).toBe(edited);
	});
});

describe('Jaccard & trigram duplicate detection (Pro)', () => {
	const existing: ExistingMemoryNote[] = [
		{
			path: 'Memory/Decisions/Use vault.process for atomic edits.md',
			title: 'Use vault.process for atomic edits',
			memoryType: 'decision',
			bodyText: 'Use vault.process for all atomic markdown edits to preserve CRLF endings safely.',
		},
		{
			path: 'Memory/Procedures/Release checklist.md',
			title: 'Release checklist',
			memoryType: 'procedure',
			bodyText: 'Run unit tests, lint, and build before tagging a release.',
		},
	];

	it('scores identical/near-identical bullets high and unrelated bullets low', () => {
		const high = computeMemorySimilarity(
			'Use vault.process for atomic markdown edits to preserve CRLF endings',
			'Use vault.process for all atomic markdown edits to preserve CRLF endings safely.',
		);
		const low = computeMemorySimilarity(
			'Buy espresso beans for Monday morning',
			'Use vault.process for all atomic markdown edits to preserve CRLF endings safely.',
		);
		expect(high.score).toBeGreaterThan(0.65);
		expect(low.score).toBeLessThan(0.15);
	});

	it('ranks duplicate candidates deterministically above threshold and ignores source boilerplate', () => {
		const candidates = findDuplicateCandidates(
			'Use vault.process for atomic markdown edits to preserve CRLF endings',
			existing,
			0.35,
			3,
		);
		expect(candidates.length).toBeGreaterThanOrEqual(1);
		expect(candidates[0]?.targetPath).toBe('Memory/Decisions/Use vault.process for atomic edits.md');
		expect(candidates[0]?.score).toBeGreaterThanOrEqual(0.35);

		// Short 3-word promoted note with YAML + `> Source:` boilerplate must still match as exact duplicate.
		const [shortBullet] = extractMemoryBullets('- Keep core pure #decision', 'Daily/2026-11-27.md', '2026-11-27');
		const promotedBody = buildAtomicMemoryNote(shortBullet!, { confidence: 'high', date: '2026-11-27' });
		const shortMatches = findDuplicateCandidates(
			'Keep core pure',
			[
				{
					path: 'Memory/Decisions/Keep core pure.md',
					title: 'Keep core pure',
					memoryType: 'decision',
					bodyText: promotedBody,
				},
			],
			0.35,
			3,
		);
		expect(shortMatches).toHaveLength(1);
		expect(shortMatches[0]?.score).toBeGreaterThanOrEqual(0.95);
		expect(shortMatches[0]?.matchLevel).toBe('duplicate');
	});
});

describe('merge, digest log, and atomic batch undo safety (Pro)', () => {
	it('merges into existing note updating last_verified, preserving CRLF, and cleanly undoes', () => {
		const existing = [
			'---',
			'memory_type: decision',
			'created: 2026-10-01',
			'last_verified: 2026-10-01',
			'---',
			'',
			'# Atomic writes',
			'',
			'Human notes here.',
			'',
		].join('\r\n');
		const [bullet] = extractMemoryBullets(
			'- Always keep CRLF when rewriting files #decision',
			'Daily/2026-11-27.md',
			'2026-11-27',
		);

		const merged = buildMergedMemoryContent(existing, bullet!, '2026-11-27');
		expect(merged.updated).toContain('last_verified: 2026-11-27');
		expect(merged.updated).toContain('Human notes here.');
		expect(merged.updated).toContain('### Consolidated (2026-11-27)');
		expect(merged.updated.includes('\r\n')).toBe(true);

		const undone = applyMergedNoteUndo(merged.updated, { appendedBlock: merged.appendedBlock });
		expect(undone.restored).toBe(true);
		expect(undone.updated).not.toContain('### Consolidated (2026-11-27)');
		expect(undone.updated).toContain('Human notes here.');
	});

	it('restores original source bullet line atomically on undo', () => {
		const source = '- Keep core pure #decision\r\n- Second line\r\n';
		const [bullet] = extractMemoryBullets(source, 'Daily/2026-11-27.md', '2026-11-27');
		const promoted = replaceBulletWithBacklink(source, bullet!, 'Memory/Keep core pure.md', 'Keep core pure');
		const undone = applySourceUndo(promoted.updated, {
			sourceLineIndex: bullet!.lineIndex,
			originalSourceLine: bullet!.rawLine,
			replacedSourceLine: promoted.replacedLine,
		});
		expect(undone.restored).toBe(true);
		expect(undone.updated).toBe(source);
	});

	it('builds and appends consolidation digest entries cleanly', () => {
		const entry = buildDigestEntry('batch-1', '2026-11-27', [
			{
				action: 'created',
				memoryType: 'decision',
				targetPath: 'Memory/Decisions/Keep core pure.md',
				targetTitle: 'Keep core pure',
				sourcePath: 'Daily/2026-11-27.md',
			},
		]);
		const first = appendDigestContent('', entry);
		expect(first).toContain('# Memory Consolidation Digest');
		expect(first).toContain('**Created** `decision` → [[Memory/Decisions/Keep core pure|Keep core pure]]');
	});
});

describe('path matching, settings normalization, and Pro attribution', () => {
	it('excludes memory folders, digest log, and hidden paths from inbox scanning', () => {
		const inbox = parseFolderList('Daily, Sessions');
		expect(isSourceNoteMatch('Daily/2026-11-27.md', inbox, 'Memory', ['Memory/Decisions'], 'Memory/Digest.md')).toBe(
			true,
		);
		expect(
			isSourceNoteMatch('Memory/Decisions/A.md', [], 'Memory', ['Memory/Decisions'], 'Memory/Digest.md'),
		).toBe(false);
		expect(isSourceNoteMatch('.obsidian/plugins/a.md', [], 'Memory', [], 'Memory/Digest.md')).toBe(false);
		expect(normalizeVaultPath('../escape.md')).toBe('');
	});

	it('handles multi-level nested tags, ignores heading wikilinks, and preserves $ patterns in Pro templates', () => {
		const content = [
			'- See [[#decision]] for context without triggering extraction',
			'- Ship v2 using `$&` and {{date}} literally #procedure/release/v2',
		].join('\n');
		const bullets = extractMemoryBullets(content, 'Daily/nested.md', 'nested');
		expect(bullets).toHaveLength(1);
		expect(bullets[0]?.memoryType).toBe('procedure');

		const note = buildAtomicMemoryNote(bullets[0]!, {
			confidence: 'high',
			date: '2026-11-27',
			template: '# {{title}}\n\nBody: {{text}}\nDate: {{date}}',
			isProActive: true,
		});
		expect(note).toContain('Body: Ship v2 using `$&` and {{date}} literally');
		expect(note).toContain('Date: 2026-11-27');
	});

	it('computes Unicode-aware similarity for accented notes', () => {
		const sim = computeMemorySimilarity('Préférer les résumés locaux', 'Préférer les résumés locaux en Markdown');
		expect(sim.score).toBeGreaterThan(0.6);
	});

	it('normalizes settings safely and builds /pro/go attribution URLs', () => {
		const s = normalizeSettings({ duplicateThreshold: 9.9, defaultConfidence: 'invalid' });
		expect(s.duplicateThreshold).toBe(0.9);
		expect(s.defaultConfidence).toBe('high');
		expect(s.routingRules).toHaveLength(DEFAULT_ROUTING_RULES.length);
		expect(proGoUrl('settings')).toBe('https://notemods.com/pro/go?p=memory-consolidation-queue&s=settings');
	});
});
