import { Notice, Plugin, TFile } from 'obsidian';
import type { SponsorsManager } from './license/index';
import { WHAT_PRO_TITLE, createGitHubSponsors, type WhatProModal } from './license/github-obsidian';
import { setupHello, type HelloController } from './hello/index';
import WHATS_NEW from './whats-new.json';
import {
	appendDigestContent,
	applyMergedNoteUndo,
	applySourceUndo,
	buildAtomicMemoryNote,
	buildDigestEntry,
	buildMergedMemoryContent,
	extractMemoryBullets,
	extractMemoryTypeFromFrontmatter,
	findDuplicateCandidates,
	formatLocalIsoDate,
	isPathInFolder,
	isSourceNoteMatch,
	normalizeVaultPath,
	parseFolderList,
	replaceBulletWithBacklink,
	resolveTargetMemoryPath,
	stripFrontmatter,
	type ConfidenceLevel,
	type DigestItem,
	type ExistingMemoryNote,
	type ExtractedBullet,
	type UndoEntry,
	type UndoRecord,
} from './queue-core';
import { MemoryConsolidationModal } from './modal';
import {
	BATCH_CONSOLIDATE_PRO_LEAD,
	BATCH_UNDO_PRO_LEAD,
	SPONSORS,
	UPGRADE_COMMAND_ID,
	UPGRADE_COMMAND_NAME,
	bindPro,
	bindWhatPro,
	isPro,
	openUpgradePage,
	proNotice,
	resetPro,
} from './pro';
import {
	DEFAULT_SETTINGS,
	MemoryConsolidationSettingTab,
	normalizeSettings,
	type MemoryConsolidationSettings,
} from './settings';
import { openWhatPro } from './what-pro';

/** Periodic tick to check if the cached sponsorship is due for a 7-day refresh. Sends no request unless signed in and due. */
const PRO_TICK_MS = 6 * 60 * 60 * 1000;
const MAX_UNDO_HISTORY = 10;

export const OPEN_QUEUE_COMMAND_ID = 'open-consolidation-queue';
export const SCAN_ACTIVE_NOTE_COMMAND_ID = 'scan-active-note';
export const BATCH_CONSOLIDATE_COMMAND_ID = 'batch-consolidate-queue';
export const UNDO_BATCH_COMMAND_ID = 'undo-last-consolidation-batch';
export const WHAT_PRO_COMMAND_ID = 'what-pro-adds';

export interface PromoteBulletRequest {
	bullet: ExtractedBullet;
	title?: string;
	confidence: ConfidenceLevel;
	mergeTargetPath?: string;
}

export default class MemoryConsolidationQueuePlugin extends Plugin {
	settings: MemoryConsolidationSettings = DEFAULT_SETTINGS;
	pro: SponsorsManager | null = null;
	hello: HelloController | null = null;
	private settingTab: MemoryConsolidationSettingTab | null = null;
	private openModals = new Set<{ close: () => void }>();
	private undoStack: UndoRecord[] = [];

	async onload(): Promise<void> {
		await this.loadSettings();

		this.pro = createGitHubSponsors(this.app, this.manifest.id, SPONSORS, this);
		this.pro.init();
		bindPro(this.pro);
		bindWhatPro(() => this.openWhatPro());

		this.app.workspace.onLayoutReady(() => {
			void this.pro?.refresh();
		});
		this.registerInterval(
			window.setInterval(() => {
				void this.pro?.refresh();
			}, PRO_TICK_MS),
		);

		this.addRibbonIcon('layers', 'Open memory consolidation queue', () => {
			this.openQueueModal();
		});

		this.addCommand({
			id: OPEN_QUEUE_COMMAND_ID,
			name: 'Open triage queue',
			callback: () => {
				this.openQueueModal();
			},
		});

		this.addCommand({
			id: SCAN_ACTIVE_NOTE_COMMAND_ID,
			name: 'Scan active note for memory bullets',
			callback: () => {
				const active = this.app.workspace.getActiveFile();
				if (!active || active.extension !== 'md') {
					new Notice('Open a Markdown note first to scan it for memory bullets.');
					return;
				}
				this.openQueueModal(active.path);
			},
		});

		this.addCommand({
			id: BATCH_CONSOLIDATE_COMMAND_ID,
			name: 'Batch consolidate all queued memory bullets (Pro)',
			callback: () => {
				if (!isPro()) {
					proNotice(BATCH_CONSOLIDATE_PRO_LEAD);
					return;
				}
				void this.batchConsolidateAllQueued();
			},
		});

		this.addCommand({
			id: UNDO_BATCH_COMMAND_ID,
			name: 'Undo last consolidation batch (Pro)',
			callback: () => {
				if (!isPro()) {
					proNotice(BATCH_UNDO_PRO_LEAD);
					return;
				}
				void this.undoLastBatch();
			},
		});

		this.addCommand({
			id: WHAT_PRO_COMMAND_ID,
			name: WHAT_PRO_TITLE,
			callback: () => {
				this.openWhatPro();
			},
		});

		this.addCommand({
			id: UPGRADE_COMMAND_ID,
			name: UPGRADE_COMMAND_NAME,
			callback: () => {
				openUpgradePage('command');
			},
		});

		this.settingTab = new MemoryConsolidationSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);

		this.hello = setupHello(this, WHATS_NEW);
	}

	onunload(): void {
		for (const modal of [...this.openModals]) {
			modal.close();
		}
		this.openModals.clear();
		this.undoStack = [];
		resetPro();
	}

	async loadSettings(): Promise<void> {
		const loaded: unknown = await this.loadData();
		this.settings = normalizeSettings(loaded);
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	trackModal<T extends { close: () => void; onClose: () => void }>(modal: T): T {
		this.openModals.add(modal);
		const origOnClose = modal.onClose.bind(modal);
		modal.onClose = () => {
			this.openModals.delete(modal);
			origOnClose();
		};
		return modal;
	}

	openQueueModal(sourcePathFilter?: string): MemoryConsolidationModal {
		const modal = this.trackModal(new MemoryConsolidationModal(this.app, this, sourcePathFilter));
		modal.open();
		return modal;
	}

	openWhatPro(): WhatProModal {
		return this.trackModal(openWhatPro(this.app, this.pro, this.manifest.id, this.manifest.name));
	}

	hasUndoBatch(): boolean {
		return this.undoStack.length > 0;
	}

	/** Scans matching inbox notes (or a single filtered note) for pending memory bullets. */
	async scanQueue(sourcePathFilter?: string): Promise<ExtractedBullet[]> {
		const inboxFolders = parseFolderList(this.settings.inboxFolders);
		const routingFolders = isPro() ? this.settings.routingRules.map((r) => r.folder) : [];
		const files = this.app.vault.getMarkdownFiles();
		const targetFiles = sourcePathFilter
			? files.filter((f) => normalizeVaultPath(f.path) === normalizeVaultPath(sourcePathFilter))
			: files.filter((f) =>
					isSourceNoteMatch(
						f.path,
						inboxFolders,
						this.settings.memoryRootFolder,
						routingFolders,
						this.settings.digestLogPath,
					),
				);

		targetFiles.sort((a, b) => a.path.localeCompare(b.path));
		const allBullets: ExtractedBullet[] = [];
		for (const file of targetFiles) {
			const content = await this.app.vault.cachedRead(file);
			const found = extractMemoryBullets(content, file.path, file.basename);
			allBullets.push(...found);
		}
		return allBullets;
	}

	/** Scans existing canonical memory notes for Pro local duplicate detection. */
	async scanExistingMemoryNotes(): Promise<ExistingMemoryNote[]> {
		const folders = new Set<string>();
		const root = normalizeVaultPath(this.settings.memoryRootFolder);
		if (root) folders.add(root);
		for (const r of this.settings.routingRules) {
			const norm = normalizeVaultPath(r.folder);
			if (norm) folders.add(norm);
		}
		const digestNorm = normalizeVaultPath(this.settings.digestLogPath).toLowerCase();
		const folderList = [...folders];
		const files = this.app.vault.getMarkdownFiles().filter((f) => {
			const norm = normalizeVaultPath(f.path);
			if (norm.toLowerCase() === digestNorm) return false;
			return folderList.some((folder) => isPathInFolder(norm, folder));
		});

		const notes: ExistingMemoryNote[] = [];
		for (const file of files) {
			const content = await this.app.vault.cachedRead(file);
			notes.push({
				path: file.path,
				title: file.basename,
				memoryType: extractMemoryTypeFromFrontmatter(content),
				bodyText: stripFrontmatter(content),
			});
		}
		return notes;
	}

	/** Ensures every parent folder segment of `vaultPath` exists before creating a file. */
	private async ensureParentFolders(vaultPath: string): Promise<void> {
		const norm = normalizeVaultPath(vaultPath);
		const parts = norm.split('/');
		parts.pop();
		if (parts.length === 0) return;

		let current = '';
		for (const part of parts) {
			current = current ? `${current}/${part}` : part;
			if (!this.app.vault.getAbstractFileByPath(current)) {
				try {
					await this.app.vault.createFolder(current);
				} catch {
					// Folder may have been created concurrently.
				}
			}
		}
	}

	private async executePromotion(
		req: PromoteBulletRequest,
		date: string,
	): Promise<{ undo: UndoEntry; digest: DigestItem } | null> {
		const { bullet } = req;
		const sourceFile = this.app.vault.getAbstractFileByPath(bullet.sourcePath);
		if (!(sourceFile instanceof TFile)) {
			return null;
		}

		// Pre-flight check: verify the exact source bullet line still exists before creating or merging any note.
		const currentSource = await this.app.vault.read(sourceFile);
		if (!currentSource.split(/\r?\n/).includes(bullet.rawLine)) {
			return null;
		}

		const proActive = isPro();
		const mergePath = proActive && req.mergeTargetPath ? normalizeVaultPath(req.mergeTargetPath) : '';
		const mergeFile = mergePath ? this.app.vault.getAbstractFileByPath(mergePath) : null;

		let finalPath = '';
		let finalTitle = '';
		let kind: 'created' | 'merged' = 'created';
		let appendedBlock: string | undefined;

		if (mergeFile instanceof TFile) {
			kind = 'merged';
			finalPath = mergeFile.path;
			finalTitle = mergeFile.basename;
			await this.app.vault.process(mergeFile, (existing) => {
				const merged = buildMergedMemoryContent(existing, bullet, date);
				appendedBlock = merged.appendedBlock;
				return merged.updated;
			});
		} else {
			kind = 'created';
			const existingPaths = new Set(this.app.vault.getMarkdownFiles().map((f) => f.path));
			finalPath = resolveTargetMemoryPath(
				bullet,
				req.title,
				this.settings.memoryRootFolder,
				this.settings.routingRules,
				proActive,
				existingPaths,
			);
			const rule = proActive
				? this.settings.routingRules.find((r) => r.memoryType === bullet.memoryType)
				: undefined;
			const finalBasename = finalPath.split('/').pop()?.replace(/\.md$/i, '') ?? bullet.suggestedTitle;
			finalTitle = finalBasename;
			const content = buildAtomicMemoryNote(bullet, {
				title: req.title?.trim() || finalBasename,
				confidence: req.confidence,
				date,
				template: rule?.template,
				isProActive: proActive,
			});
			await this.ensureParentFolders(finalPath);
			await this.app.vault.create(finalPath, content);
		}

		let replacedLine = bullet.rawLine;
		let changed = false;
		await this.app.vault.process(sourceFile, (sourceContent) => {
			const res = replaceBulletWithBacklink(sourceContent, bullet, finalPath, finalTitle);
			replacedLine = res.replacedLine;
			changed = res.changed;
			return res.updated;
		});

		if (!changed) {
			return null;
		}

		return {
			undo: {
				kind,
				memoryPath: finalPath,
				sourcePath: bullet.sourcePath,
				sourceLineIndex: bullet.lineIndex,
				originalSourceLine: bullet.rawLine,
				replacedSourceLine: replacedLine,
				appendedBlock,
			},
			digest: {
				action: kind,
				memoryType: bullet.memoryType,
				targetPath: finalPath,
				targetTitle: finalTitle,
				sourcePath: bullet.sourcePath,
			},
		};
	}

	/** Promotes a single bullet into a canonical atomic memory note (Free or Pro merge). */
	async promoteSingleBullet(bullet: ExtractedBullet, opts: Omit<PromoteBulletRequest, 'bullet'>): Promise<boolean> {
		const date = formatLocalIsoDate();
		const res = await this.executePromotion({ bullet, ...opts }, date);
		if (!res) {
			new Notice('Could not promote bullet because the source line changed.');
			return false;
		}
		if (this.settings.showConfirmationNotices) {
			const verb = res.digest.action === 'merged' ? 'Merged into' : 'Promoted to';
			new Notice(`${verb} ${res.digest.targetPath}`);
		}
		return true;
	}

	/** Batch-consolidates multiple selected bullets (Pro), writes digest log, and records atomic undo. */
	async promoteBatch(requests: readonly PromoteBulletRequest[]): Promise<string[]> {
		if (!isPro()) {
			proNotice(BATCH_CONSOLIDATE_PRO_LEAD);
			return [];
		}
		const date = formatLocalIsoDate();
		const batchId = `batch-${Date.now().toString(36)}`;
		const undoEntries: UndoEntry[] = [];
		const digestItems: DigestItem[] = [];
		const promotedIds: string[] = [];

		for (const req of requests) {
			const res = await this.executePromotion(req, date);
			if (res) {
				undoEntries.push(res.undo);
				digestItems.push(res.digest);
				promotedIds.push(req.bullet.id);
			}
		}

		if (undoEntries.length > 0) {
			this.undoStack.push({
				batchId,
				timestamp: new Date().toISOString(),
				entries: undoEntries,
			});
			if (this.undoStack.length > MAX_UNDO_HISTORY) {
				this.undoStack.shift();
			}

			if (this.settings.enableDigestLog) {
				await this.appendToDigestLog(batchId, date, digestItems);
			}

			if (this.settings.showConfirmationNotices) {
				const createdCount = digestItems.filter((d) => d.action === 'created').length;
				const mergedCount = digestItems.filter((d) => d.action === 'merged').length;
				new Notice(
					`Consolidated ${digestItems.length} bullets (${createdCount} created, ${mergedCount} merged).`,
				);
			}
		}

		return promotedIds;
	}

	/** Command helper: scans all queued bullets and batch-consolidates them with auto duplicate detection (Pro). */
	private async batchConsolidateAllQueued(): Promise<void> {
		const bullets = await this.scanQueue();
		if (bullets.length === 0) {
			new Notice('No pending memory bullets to consolidate.');
			return;
		}
		const existing = await this.scanExistingMemoryNotes();
		const requests: PromoteBulletRequest[] = bullets.map((bullet) => {
			const dups = findDuplicateCandidates(bullet.cleanText, existing, this.settings.duplicateThreshold, 1);
			const top = dups[0];
			return {
				bullet,
				title: bullet.suggestedTitle,
				confidence: this.settings.defaultConfidence,
				mergeTargetPath: top && top.matchLevel === 'duplicate' ? top.targetPath : '',
			};
		});
		await this.promoteBatch(requests);
	}

	private async appendToDigestLog(batchId: string, date: string, items: readonly DigestItem[]): Promise<void> {
		const entry = buildDigestEntry(batchId, date, items);
		if (!entry) return;
		const digestPath = normalizeVaultPath(this.settings.digestLogPath) || DEFAULT_SETTINGS.digestLogPath;
		const existing = this.app.vault.getAbstractFileByPath(digestPath);
		if (existing instanceof TFile) {
			await this.app.vault.process(existing, (content) => appendDigestContent(content, entry));
		} else {
			await this.ensureParentFolders(digestPath);
			await this.app.vault.create(digestPath, appendDigestContent('', entry));
		}
	}

	/** Rolls back the last batch consolidation atomically (Pro). */
	async undoLastBatch(): Promise<boolean> {
		if (!isPro()) {
			proNotice(BATCH_UNDO_PRO_LEAD);
			return false;
		}
		const record = this.undoStack.pop();
		if (!record) {
			new Notice('No recent consolidation batch to undo.');
			return false;
		}

		let restoredCount = 0;
		for (let i = record.entries.length - 1; i >= 0; i--) {
			const entry = record.entries[i]!;
			let entryRestored = false;
			const sourceFile = this.app.vault.getAbstractFileByPath(entry.sourcePath);
			if (sourceFile instanceof TFile) {
				await this.app.vault.process(sourceFile, (content) => {
					const res = applySourceUndo(content, entry);
					entryRestored = res.restored;
					return res.updated;
				});
			}
			if (entryRestored) restoredCount++;

			const memoryFile = this.app.vault.getAbstractFileByPath(entry.memoryPath);
			if (memoryFile instanceof TFile && entryRestored) {
				if (entry.kind === 'created') {
					await this.app.fileManager.trashFile(memoryFile);
				} else if (entry.kind === 'merged') {
					await this.app.vault.process(memoryFile, (content) => applyMergedNoteUndo(content, entry).updated);
				}
			}
		}

		if (this.settings.showConfirmationNotices) {
			new Notice(`Undid consolidation batch (${restoredCount} source lines restored).`);
		}
		return true;
	}
}

export const NOTEMODS_TIER2_META = { cutoff: '2026-12-04T00:00:00Z', oneTimeTier: 690565, monthlyTier: 690564, oneTimeUsd: 29, monthlyUsd: 9 };
