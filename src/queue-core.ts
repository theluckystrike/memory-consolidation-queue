// Pure TypeScript core for Memory Consolidation Queue.
// Zero Obsidian runtime imports: safe for Vitest, golden vectors, and What Pro adds demos.

export type MemoryType = 'decision' | 'lesson' | 'fact' | 'preference' | 'procedure';

export const MEMORY_TYPES: readonly MemoryType[] = [
	'decision',
	'lesson',
	'fact',
	'preference',
	'procedure',
] as const;

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface ExtractedBullet {
	id: string;
	sourcePath: string;
	sourceTitle: string;
	lineIndex: number;
	rawLine: string;
	indent: string;
	marker: string;
	checkbox: string;
	memoryType: MemoryType;
	allMemoryTags: MemoryType[];
	cleanText: string;
	suggestedTitle: string;
	alreadyPromoted: boolean;
}

export interface ExistingMemoryNote {
	path: string;
	title: string;
	memoryType: MemoryType | '';
	bodyText: string;
}

export interface DuplicateCandidate {
	targetPath: string;
	targetTitle: string;
	memoryType: MemoryType | '';
	score: number;
	tokenJaccard: number;
	trigramJaccard: number;
	matchLevel: 'duplicate' | 'near-duplicate';
}

export interface RoutingRule {
	memoryType: MemoryType;
	folder: string;
	template: string;
}

export interface UndoEntry {
	kind: 'created' | 'merged';
	memoryPath: string;
	sourcePath: string;
	sourceLineIndex: number;
	originalSourceLine: string;
	replacedSourceLine: string;
	appendedBlock?: string;
}

export interface UndoRecord {
	batchId: string;
	timestamp: string;
	entries: UndoEntry[];
}

export interface DigestItem {
	action: 'created' | 'merged';
	memoryType: MemoryType;
	targetPath: string;
	targetTitle: string;
	sourcePath: string;
}

export interface ExtractOptions {
	includeAlreadyPromoted?: boolean;
	allowedTypes?: readonly MemoryType[];
}

export interface BuildMemoryNoteOptions {
	title?: string;
	confidence: ConfidenceLevel;
	date: string;
	template?: string;
	isProActive?: boolean;
}

const STOPWORDS = new Set([
	'a',
	'an',
	'and',
	'are',
	'as',
	'at',
	'be',
	'by',
	'for',
	'from',
	'in',
	'into',
	'is',
	'it',
	'of',
	'on',
	'or',
	'our',
	'that',
	'the',
	'this',
	'to',
	'we',
	'with',
]);

const MEMORY_TAG_RE =
	/(^|[\s([{"'])#(decision|lesson|fact|preference|procedure)(?:\/[a-z0-9_-]+)*(?=$|[\s.,;:!?)\]}"'])/gi;

const BULLET_LINE_RE = /^([ \t]*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/;
const PROMOTED_MARKER_RE = /→\s*\[\[[^\]]+\]\]|<!--\s*mcq:promoted\s*-->/;
const FENCE_OPEN_RE = /^[ \t]*(`{3,}|~{3,})([^`]*)$/;

export function isMemoryType(val: string): val is MemoryType {
	return (MEMORY_TYPES as readonly string[]).includes(val);
}

/** Normalizes a vault-relative path: forward slashes, no leading/trailing slash, rejects `..`. */
export function normalizeVaultPath(raw: string): string {
	const cleaned = raw.replace(/\\/g, '/').trim().replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
	if (!cleaned) return '';
	const parts = cleaned.split('/').filter((p) => p !== '' && p !== '.');
	if (parts.some((p) => p === '..')) return '';
	return parts.join('/');
}

/** Returns true if any segment of the path starts with a dot (e.g. `.obsidian`, `.trash`). */
export function hasHiddenPathSegment(path: string): boolean {
	const norm = normalizeVaultPath(path);
	if (!norm) return false;
	return norm.split('/').some((seg) => seg.startsWith('.'));
}

/** Strips trailing `.md` extension for Obsidian wikilinks. */
export function stripMdExtension(path: string): string {
	return normalizeVaultPath(path).replace(/\.md$/i, '');
}

/** Parses a comma- or newline-separated folder list into normalized vault paths. */
export function parseFolderList(raw: string): string[] {
	const out: string[] = [];
	for (const part of raw.split(/[,\n]/)) {
		const norm = normalizeVaultPath(part);
		if (norm && !out.includes(norm)) {
			out.push(norm);
		}
	}
	return out;
}

/** Returns true when `filePath` is inside `folder` (exact prefix match on folder boundary). */
export function isPathInFolder(filePath: string, folder: string): boolean {
	const normFile = normalizeVaultPath(filePath);
	const normFolder = normalizeVaultPath(folder);
	if (!normFile || !normFolder) return false;
	return normFile === normFolder || normFile.startsWith(`${normFolder}/`);
}

/** Determines whether a markdown file should be scanned as an inbox source note. */
export function isSourceNoteMatch(
	path: string,
	inboxFolders: readonly string[],
	memoryRootFolder: string,
	routingFolders: readonly string[],
	digestPath: string,
): boolean {
	const norm = normalizeVaultPath(path);
	if (!norm || !norm.toLowerCase().endsWith('.md')) return false;
	if (hasHiddenPathSegment(norm)) return false;

	const normDigest = normalizeVaultPath(digestPath);
	if (normDigest && norm.toLowerCase() === normDigest.toLowerCase()) return false;

	const excludedFolders = [memoryRootFolder, ...routingFolders]
		.map((f) => normalizeVaultPath(f))
		.filter((f) => f.length > 0);
	for (const ex of excludedFolders) {
		if (isPathInFolder(norm, ex)) return false;
	}

	const normalizedInbox = inboxFolders.map((f) => normalizeVaultPath(f)).filter((f) => f.length > 0);
	if (normalizedInbox.length === 0) return true;
	return normalizedInbox.some((folder) => isPathInFolder(norm, folder));
}

/** Detects CRLF vs LF line endings in a file string. */
export function detectEol(content: string): '\r\n' | '\n' {
	return content.includes('\r\n') ? '\r\n' : '\n';
}

/** Strips YAML frontmatter from note content and returns the body text. */
export function stripFrontmatter(content: string): string {
	const lines = content.split(/\r?\n/);
	if (lines[0]?.trim() !== '---') return content;
	for (let i = 1; i < lines.length; i++) {
		const trimmed = lines[i]?.trim() ?? '';
		if (trimmed === '---' || trimmed === '...') {
			return lines.slice(i + 1).join('\n');
		}
	}
	return content;
}

/** Extracts `memory_type` value from YAML frontmatter if present. */
export function extractMemoryTypeFromFrontmatter(content: string): MemoryType | '' {
	const lines = content.split(/\r?\n/);
	if (lines[0]?.trim() !== '---') return '';
	for (let i = 1; i < lines.length; i++) {
		const line = lines[i] ?? '';
		const trimmed = line.trim();
		if (trimmed === '---' || trimmed === '...') break;
		const m = /^memory_type\s*:\s*["']?([a-z]+)["']?\s*$/i.exec(trimmed);
		if (m && m[1]) {
			const lower = m[1].toLowerCase();
			if (isMemoryType(lower)) return lower;
		}
	}
	return '';
}

/** Masks inline code spans, wikilinks, and URLs with spaces so tag matching ignores them. */
function maskInlineCodeAndUrls(text: string): string {
	return text
		.replace(/`[^`]*`/g, (m) => ' '.repeat(m.length))
		.replace(/\[\[[^\]]+\]\]/g, (m) => ' '.repeat(m.length))
		.replace(/https?:\/\/[^\s)>]+/gi, (m) => ' '.repeat(m.length));
}

/** Removes matched memory tags from a bullet body while preserving other text and non-memory tags. */
function stripMemoryTagsFromBullet(text: string): string {
	// Walk spans outside inline code and URLs so we never mutate code or URLs.
	const masked = maskInlineCodeAndUrls(text);
	const ranges: Array<[number, number]> = [];
	MEMORY_TAG_RE.lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = MEMORY_TAG_RE.exec(masked)) !== null) {
		const prefixLen = match[1]?.length ?? 0;
		const start = match.index + prefixLen;
		const end = match.index + match[0].length;
		ranges.push([start, end]);
	}
	if (ranges.length === 0) return text.trim();

	let out = '';
	let cursor = 0;
	for (const [start, end] of ranges) {
		out += text.slice(cursor, start);
		cursor = end;
	}
	out += text.slice(cursor);
	return out.replace(/\s{2,}/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim();
}

/** Sanitizes a string into a safe Obsidian note filename (without `.md`). */
export function sanitizeNoteFilename(raw: string, fallback = 'memory-note'): string {
	let text = raw
		.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
		.replace(/\[\[([^\]]+)\]\]/g, '$1')
		.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
		.replace(/[*_~`]/g, '')
		.replace(/[\\/:*?"<>|#^[\]]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();

	if (text.length > 64) {
		const cut = text.slice(0, 64);
		const lastSpace = cut.lastIndexOf(' ');
		text = (lastSpace >= 24 ? cut.slice(0, lastSpace) : cut).trim();
	}

	text = text.replace(/^[.\s-]+|[.\s-]+$/g, '');
	return text || fallback;
}

/** Stable deterministic ID for a bullet based on source path and line index. */
function makeBulletId(sourcePath: string, lineIndex: number): string {
	return `${normalizeVaultPath(sourcePath)}::L${lineIndex}`;
}

/**
 * Extracts tagged memory bullets (`#decision`, `#lesson`, `#fact`, `#preference`, `#procedure`)
 * from a Markdown note, skipping YAML frontmatter, fenced code blocks, inline code, and URLs.
 */
export function extractMemoryBullets(
	content: string,
	sourcePath: string,
	sourceTitle: string,
	options: ExtractOptions = {},
): ExtractedBullet[] {
	const normPath = normalizeVaultPath(sourcePath);
	const lines = content.split(/\r?\n/);
	const allowed = new Set<MemoryType>(options.allowedTypes ?? MEMORY_TYPES);
	const includePromoted = options.includeAlreadyPromoted === true;

	let startIdx = 0;
	if (lines[0]?.trim() === '---') {
		for (let i = 1; i < lines.length; i++) {
			const trimmed = lines[i]?.trim() ?? '';
			if (trimmed === '---' || trimmed === '...') {
				startIdx = i + 1;
				break;
			}
		}
	}

	let fenceChar: '`' | '~' | null = null;
	let fenceLen = 0;
	const results: ExtractedBullet[] = [];

	for (let i = startIdx; i < lines.length; i++) {
		const rawLine = lines[i] ?? '';

		// Track fenced code blocks (backtick or tilde).
		if (fenceChar) {
			const trimmed = rawLine.trim();
			if (
				trimmed.length >= fenceLen &&
				trimmed.startsWith(fenceChar.repeat(fenceLen)) &&
				trimmed.replace(new RegExp(`^${fenceChar}+`), '').trim() === ''
			) {
				fenceChar = null;
				fenceLen = 0;
			}
			continue;
		} else {
			const openMatch = FENCE_OPEN_RE.exec(rawLine);
			if (openMatch && openMatch[1]) {
				fenceChar = openMatch[1][0] as '`' | '~';
				fenceLen = openMatch[1].length;
				continue;
			}
		}

		const bulletMatch = BULLET_LINE_RE.exec(rawLine);
		if (!bulletMatch) continue;

		const indent = bulletMatch[1] ?? '';
		const marker = bulletMatch[2] ?? '-';
		const checkbox = bulletMatch[3] ?? '';
		const body = bulletMatch[4] ?? '';

		const alreadyPromoted = PROMOTED_MARKER_RE.test(body);
		if (alreadyPromoted && !includePromoted) continue;

		const masked = maskInlineCodeAndUrls(body);
		const foundTypes: MemoryType[] = [];
		MEMORY_TAG_RE.lastIndex = 0;
		let tagMatch: RegExpExecArray | null;
		while ((tagMatch = MEMORY_TAG_RE.exec(masked)) !== null) {
			const rawType = (tagMatch[2] ?? '').toLowerCase();
			if (isMemoryType(rawType) && allowed.has(rawType) && !foundTypes.includes(rawType)) {
				foundTypes.push(rawType);
			}
		}

		const primaryType = foundTypes[0];
		if (!primaryType) continue;

		const cleanText = stripMemoryTagsFromBullet(body);
		if (!cleanText) continue;

		const suggestedTitle = sanitizeNoteFilename(cleanText, `${primaryType}-memory`);

		results.push({
			id: makeBulletId(normPath, i),
			sourcePath: normPath,
			sourceTitle: sourceTitle || stripMdExtension(normPath).split('/').pop() || normPath,
			lineIndex: i,
			rawLine,
			indent,
			marker,
			checkbox,
			memoryType: primaryType,
			allMemoryTags: foundTypes,
			cleanText,
			suggestedTitle,
			alreadyPromoted,
		});
	}

	return results;
}

/** Escapes double quotes and backslashes for YAML double-quoted scalar values. */
export function escapeYamlDoubleQuoted(val: string): string {
	return val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
}

/** Resolves the destination vault path for a promoted bullet, deduplicating against `existingPaths`. */
export function resolveTargetMemoryPath(
	bullet: Pick<ExtractedBullet, 'memoryType' | 'suggestedTitle'>,
	customTitle: string | undefined,
	baseFolder: string,
	routingRules: readonly RoutingRule[],
	isProActive: boolean,
	existingPaths: ReadonlySet<string>,
): string {
	let folder = normalizeVaultPath(baseFolder) || 'Memory';
	if (isProActive) {
		const rule = routingRules.find((r) => r.memoryType === bullet.memoryType);
		const customFolder = rule ? normalizeVaultPath(rule.folder) : '';
		if (customFolder) {
			folder = customFolder;
		}
	}

	const filename = sanitizeNoteFilename(
		customTitle && customTitle.trim() ? customTitle : bullet.suggestedTitle,
		`${bullet.memoryType}-memory`,
	);

	const lowerExisting = new Set<string>();
	for (const p of existingPaths) {
		lowerExisting.add(normalizeVaultPath(p).toLowerCase());
	}

	let candidate = `${folder}/${filename}.md`;
	let suffix = 2;
	while (lowerExisting.has(candidate.toLowerCase())) {
		candidate = `${folder}/${filename}-${suffix}.md`;
		suffix++;
	}
	return candidate;
}

/** Builds a canonical atomic memory note with structured YAML frontmatter. */
export function buildAtomicMemoryNote(
	bullet: Pick<ExtractedBullet, 'memoryType' | 'sourcePath' | 'sourceTitle' | 'cleanText' | 'suggestedTitle'>,
	options: BuildMemoryNoteOptions,
): string {
	const title =
		options.title && options.title.trim() ? options.title.trim() : bullet.suggestedTitle;
	const sourceNoExt = stripMdExtension(bullet.sourcePath);
	const sourceWikilink = `[[${sourceNoExt}]]`;
	const sourceDisplayLink = `[[${sourceNoExt}|${bullet.sourceTitle}]]`;

	const frontmatter = [
		'---',
		`memory_type: ${bullet.memoryType}`,
		`source: "${escapeYamlDoubleQuoted(sourceWikilink)}"`,
		`created: ${options.date}`,
		`confidence: ${options.confidence}`,
		`last_verified: ${options.date}`,
		'---',
	].join('\n');

	const rawTemplate = options.isProActive && options.template?.trim() ? options.template.trim() : '';
	let body: string;
	if (rawTemplate) {
		const replacements: Record<string, string> = {
			title,
			text: bullet.cleanText,
			source: sourceDisplayLink,
			date: options.date,
			type: bullet.memoryType,
			confidence: options.confidence,
		};
		body = rawTemplate.replace(
			/\{\{(title|text|source|date|type|confidence)\}\}/g,
			(_, key: string) => replacements[key] ?? '',
		);
	} else {
		body = `# ${title}\n\n${bullet.cleanText}\n\n> Source: ${sourceDisplayLink}`;
	}

	return `${frontmatter}\n\n${body.trimEnd()}\n`;
}

/**
 * Merges a bullet into an existing canonical memory note:
 * updates `last_verified` in YAML frontmatter (if present) and appends a dated entry
 * preserving CRLF or LF line endings and all existing human prose.
 */
export function buildMergedMemoryContent(
	existingContent: string,
	bullet: Pick<ExtractedBullet, 'sourcePath' | 'sourceTitle' | 'cleanText'>,
	date: string,
): { updated: string; appendedBlock: string } {
	const eol = detectEol(existingContent);
	const sourceNoExt = stripMdExtension(bullet.sourcePath);
	const sourceDisplayLink = `[[${sourceNoExt}|${bullet.sourceTitle}]]`;

	let base = existingContent;
	const lines = base.split(/\r?\n/);
	if (lines[0]?.trim() === '---') {
		let fmEnd = -1;
		let verifiedIdx = -1;
		for (let i = 1; i < lines.length; i++) {
			const trimmed = lines[i]?.trim() ?? '';
			if (trimmed === '---' || trimmed === '...') {
				fmEnd = i;
				break;
			}
			if (/^last_verified\s*:/i.test(trimmed)) {
				verifiedIdx = i;
			}
		}
		if (fmEnd > 0) {
			if (verifiedIdx > 0) {
				lines[verifiedIdx] = `last_verified: ${date}`;
			} else {
				lines.splice(fmEnd, 0, `last_verified: ${date}`);
			}
			base = lines.join(eol);
		}
	}

	const trimmedBase = base.replace(/(?:\r?\n)+$/, '');
	const appendedBlock = `${eol}${eol}### Consolidated (${date})${eol}- ${bullet.cleanText}${eol}> Source: ${sourceDisplayLink}${eol}`;
	const updated = `${trimmedBase}${appendedBlock}`;
	return { updated, appendedBlock };
}

/**
 * Atomically replaces a source bullet line with a backlinked version, preserving CRLF/LF.
 * Refuses to modify the wrong line if the expected raw line is no longer present.
 */
export function replaceBulletWithBacklink(
	sourceContent: string,
	bullet: Pick<ExtractedBullet, 'lineIndex' | 'rawLine' | 'indent' | 'marker' | 'checkbox' | 'cleanText'>,
	targetPath: string,
	targetTitle: string,
): { updated: string; replacedLine: string; changed: boolean } {
	const eol = detectEol(sourceContent);
	const hasTrailingNewline = sourceContent.endsWith('\n');
	const lines = sourceContent.split(/\r?\n/);
	if (hasTrailingNewline && lines[lines.length - 1] === '') {
		lines.pop();
	}

	let idx = -1;
	if (bullet.lineIndex >= 0 && bullet.lineIndex < lines.length && lines[bullet.lineIndex] === bullet.rawLine) {
		idx = bullet.lineIndex;
	} else {
		idx = lines.findIndex((l) => l === bullet.rawLine);
	}

	if (idx === -1) {
		return { updated: sourceContent, replacedLine: bullet.rawLine, changed: false };
	}

	const targetNoExt = stripMdExtension(targetPath);
	const replacedLine = `${bullet.indent}${bullet.marker} ${bullet.checkbox}${bullet.cleanText} → [[${targetNoExt}|${targetTitle}]]`;
	lines[idx] = replacedLine;

	const joined = lines.join(eol) + (hasTrailingNewline ? eol : '');
	return { updated: joined, replacedLine, changed: true };
}

/** Tokenizes text for Jaccard similarity (lowercase Unicode alphanumeric, stopwords filtered). */
export function tokenizeForJaccard(text: string): Set<string> {
	const cleaned = text
		.toLowerCase()
		.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
		.replace(/\[\[([^\]]+)\]\]/g, '$1')
		.replace(/https?:\/\/\S+/g, ' ')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim();
	if (!cleaned) return new Set();
	const rawTokens = cleaned.split(/\s+/);
	const filtered = rawTokens.filter((t) => t.length > 1 && !STOPWORDS.has(t));
	return new Set(filtered.length > 0 ? filtered : rawTokens);
}

/** Generates character 3-grams (trigrams) for near-duplicate similarity. */
export function trigramsForJaccard(text: string): Set<string> {
	const normalized = text
		.toLowerCase()
		.replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
		.replace(/\[\[([^\]]+)\]\]/g, '$1')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	if (!normalized) return new Set();
	if (normalized.length < 3) return new Set([normalized]);
	const out = new Set<string>();
	for (let i = 0; i <= normalized.length - 3; i++) {
		out.add(normalized.slice(i, i + 3));
	}
	return out;
}

function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
	if (a.size === 0 && b.size === 0) return 0;
	let intersection = 0;
	for (const item of a) {
		if (b.has(item)) intersection++;
	}
	const union = a.size + b.size - intersection;
	return union === 0 ? 0 : intersection / union;
}

function round3(n: number): number {
	return Math.round(n * 1000) / 1000;
}

/** Computes combined token Jaccard (0.55) + character trigram Jaccard (0.45) similarity in [0, 1]. */
export function computeMemorySimilarity(
	a: string,
	b: string,
): { score: number; tokenJaccard: number; trigramJaccard: number } {
	const tokenJaccard = round3(jaccardSimilarity(tokenizeForJaccard(a), tokenizeForJaccard(b)));
	const trigramJaccard = round3(jaccardSimilarity(trigramsForJaccard(a), trigramsForJaccard(b)));
	const score = round3(0.55 * tokenJaccard + 0.45 * trigramJaccard);
	return { score, tokenJaccard, trigramJaccard };
}

/** Strips frontmatter, provenance lines (`> Source: ...`), and consolidation headers before similarity scoring. */
export function stripMemoryBoilerplate(content: string): string {
	return stripFrontmatter(content)
		.split(/\r?\n/)
		.filter((line) => {
			const t = line.trim();
			if (!t) return false;
			if (/^>\s*Source\s*:/i.test(t)) return false;
			if (/^###\s+Consolidated\s*\(/i.test(t)) return false;
			return true;
		})
		.map((line) => line.replace(/^#{1,6}\s+/, '').trim())
		.join('\n')
		.trim();
}

/** Finds existing canonical memory notes that are duplicates or near-duplicates of `bulletText`. */
export function findDuplicateCandidates(
	bulletText: string,
	existingNotes: readonly ExistingMemoryNote[],
	threshold = 0.35,
	maxResults = 3,
): DuplicateCandidate[] {
	const clampedThreshold = Math.max(0.05, Math.min(0.99, threshold));
	const candidates: DuplicateCandidate[] = [];

	for (const note of existingNotes) {
		const cleanedBody = stripMemoryBoilerplate(note.bodyText);
		const titleSim = computeMemorySimilarity(bulletText, note.title);
		const bodySim = cleanedBody ? computeMemorySimilarity(bulletText, cleanedBody) : titleSim;
		const sim = titleSim.score >= bodySim.score ? titleSim : bodySim;
		if (sim.score >= clampedThreshold) {
			candidates.push({
				targetPath: normalizeVaultPath(note.path),
				targetTitle: note.title,
				memoryType: note.memoryType,
				score: sim.score,
				tokenJaccard: sim.tokenJaccard,
				trigramJaccard: sim.trigramJaccard,
				matchLevel: sim.score >= 0.72 ? 'duplicate' : 'near-duplicate',
			});
		}
	}

	candidates.sort((x, y) => {
		if (y.score !== x.score) return y.score - x.score;
		return x.targetPath.localeCompare(y.targetPath);
	});

	return candidates.slice(0, Math.max(1, maxResults));
}

/** Builds a Markdown section for the automatic consolidation digest log (Pro). */
export function buildDigestEntry(batchId: string, date: string, items: readonly DigestItem[]): string {
	if (items.length === 0) return '';
	const lines = [
		`## Consolidation batch ${date} (${batchId})`,
		'',
	];
	for (const item of items) {
		const targetNoExt = stripMdExtension(item.targetPath);
		const sourceNoExt = stripMdExtension(item.sourcePath);
		const verb = item.action === 'merged' ? 'Merged' : 'Created';
		lines.push(
			`- **${verb}** \`${item.memoryType}\` → [[${targetNoExt}|${item.targetTitle}]] (from [[${sourceNoExt}]])`,
		);
	}
	lines.push('');
	return lines.join('\n');
}

/** Appends a digest entry to an existing consolidation digest file, preserving CRLF/LF. */
export function appendDigestContent(existingContent: string, entry: string): string {
	if (!entry.trim()) return existingContent;
	if (!existingContent.trim()) {
		return `# Memory Consolidation Digest\n\n${entry.trimEnd()}\n`;
	}
	const eol = detectEol(existingContent);
	const normalizedEntry = entry.replace(/\r?\n/g, eol).trimEnd();
	const trimmedBase = existingContent.replace(/(?:\r?\n)+$/, '');
	return `${trimmedBase}${eol}${eol}${normalizedEntry}${eol}`;
}

/** Restores the original bullet line in a source note during atomic batch undo, preserving CRLF/LF. */
export function applySourceUndo(
	sourceContent: string,
	entry: Pick<UndoEntry, 'sourceLineIndex' | 'originalSourceLine' | 'replacedSourceLine'>,
): { updated: string; restored: boolean } {
	const eol = detectEol(sourceContent);
	const hasTrailingNewline = sourceContent.endsWith('\n');
	const lines = sourceContent.split(/\r?\n/);
	if (hasTrailingNewline && lines[lines.length - 1] === '') {
		lines.pop();
	}

	let idx = -1;
	if (
		entry.sourceLineIndex >= 0 &&
		entry.sourceLineIndex < lines.length &&
		lines[entry.sourceLineIndex] === entry.replacedSourceLine
	) {
		idx = entry.sourceLineIndex;
	} else {
		idx = lines.findIndex((l) => l === entry.replacedSourceLine);
	}

	if (idx === -1) {
		return { updated: sourceContent, restored: false };
	}

	lines[idx] = entry.originalSourceLine;
	const updated = lines.join(eol) + (hasTrailingNewline ? eol : '');
	return { updated, restored: true };
}

/** Removes the appended merge block from a merged memory note during atomic batch undo. */
export function applyMergedNoteUndo(
	memoryContent: string,
	entry: Pick<UndoEntry, 'appendedBlock'>,
): { updated: string; restored: boolean } {
	const block = entry.appendedBlock;
	if (!block) return { updated: memoryContent, restored: false };
	const idx = memoryContent.lastIndexOf(block);
	if (idx === -1) return { updated: memoryContent, restored: false };
	const eol = detectEol(memoryContent);
	const before = memoryContent.slice(0, idx);
	const after = memoryContent.slice(idx + block.length);
	const combined = `${before}${after}`.replace(/(?:\r?\n)+$/, '') + eol;
	return { updated: combined, restored: true };
}

/** Formats a Date as local YYYY-MM-DD. */
export function formatLocalIsoDate(d: Date = new Date()): string {
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, '0');
	const day = String(d.getDate()).padStart(2, '0');
	return `${y}-${m}-${day}`;
}
