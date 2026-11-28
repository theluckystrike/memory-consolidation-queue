import { Modal, Notice, type App } from 'obsidian';
import { proNoticeKind, renderProValueCard } from './license/github-obsidian';
import {
	MEMORY_TYPES,
	findDuplicateCandidates,
	type ConfidenceLevel,
	type DuplicateCandidate,
	type ExtractedBullet,
	type MemoryType,
} from './queue-core';
import {
	BATCH_CONSOLIDATE_PRO_LEAD,
	BATCH_UNDO_PRO_LEAD,
	PLUGIN_ID,
	PRO_LABEL,
	PRO_UI,
	isPro,
	proNotice,
} from './pro';
import type MemoryConsolidationQueuePlugin from './main';

interface QueueItemState {
	bullet: ExtractedBullet;
	title: string;
	confidence: ConfidenceLevel;
	selected: boolean;
	duplicates: DuplicateCandidate[];
	/** Empty string means create new note; otherwise target vault path to merge into. */
	mergeTargetPath: string;
}

export class MemoryConsolidationModal extends Modal {
	private items: QueueItemState[] = [];
	private activeFilter: MemoryType | 'all' = 'all';
	private isLoading = true;
	private isBusy = false;
	private isClosed = false;
	private clearBtnEl: HTMLButtonElement | null = null;
	private batchPromoteBtnEl: HTMLButtonElement | null = null;

	constructor(
		app: App,
		private readonly plugin: MemoryConsolidationQueuePlugin,
		private readonly sourcePathFilter?: string,
	) {
		super(app);
	}

	onOpen(): void {
		this.isClosed = false;
		this.modalEl.addClass('mcq-modal');
		this.setTitle(
			this.sourcePathFilter
				? `Memory consolidation queue (${this.sourcePathFilter})`
				: 'Memory consolidation queue',
		);
		this.render();
		void this.loadQueue();
	}

	onClose(): void {
		this.isClosed = true;
		this.contentEl.empty();
	}

	private async loadQueue(): Promise<void> {
		this.isLoading = true;
		this.render();
		try {
			const bullets = await this.plugin.scanQueue(this.sourcePathFilter);
			const proActive = isPro();
			const existingNotes = proActive ? await this.plugin.scanExistingMemoryNotes() : [];
			const threshold = this.plugin.settings.duplicateThreshold;

			this.items = bullets.map((bullet) => {
				const duplicates = proActive
					? findDuplicateCandidates(bullet.cleanText, existingNotes, threshold, 3)
					: [];
				const topDup = duplicates[0];
				return {
					bullet,
					title: bullet.suggestedTitle,
					confidence: this.plugin.settings.defaultConfidence,
					selected: false,
					duplicates,
					mergeTargetPath: topDup && topDup.matchLevel === 'duplicate' ? topDup.targetPath : '',
				};
			});
		} finally {
			this.isLoading = false;
			this.render();
		}
	}

	private visibleItems(): QueueItemState[] {
		if (this.activeFilter === 'all') return this.items;
		return this.items.filter((i) => i.bullet.memoryType === this.activeFilter);
	}

	private updateBatchControls(): void {
		const visible = this.visibleItems();
		const selectedVisibleCount = visible.filter((i) => i.selected).length;
		if (this.clearBtnEl) {
			this.clearBtnEl.disabled = this.isBusy || selectedVisibleCount === 0;
		}
		if (this.batchPromoteBtnEl) {
			this.batchPromoteBtnEl.textContent = `Promote selected (${selectedVisibleCount})`;
			this.batchPromoteBtnEl.disabled = this.isBusy || selectedVisibleCount === 0;
		}
	}

	private render(): void {
		if (this.isClosed) return;
		const { contentEl } = this;
		const prevList = contentEl.querySelector<HTMLElement>('.mcq-queue-list');
		const prevScrollTop = prevList?.scrollTop ?? 0;
		contentEl.empty();
		this.clearBtnEl = null;
		this.batchPromoteBtnEl = null;

		const proActive = isPro();
		const visible = this.visibleItems();
		const sourceCount = new Set(this.items.map((i) => i.bullet.sourcePath)).size;
		const duplicateCount = this.items.filter((i) => i.duplicates.length > 0).length;

		const headerBar = contentEl.createDiv({ cls: 'mcq-header-bar' });

		const statsRow = headerBar.createDiv({ cls: 'mcq-stats-row' });
		statsRow.createSpan({ cls: 'mcq-stat-pill', text: `Queued: ${this.items.length}` });
		statsRow.createSpan({ cls: 'mcq-stat-pill', text: `Sources: ${sourceCount}` });
		if (proActive) {
			statsRow.createSpan({ cls: 'mcq-stat-pill', text: `Duplicates: ${duplicateCount}` });
		}

		const filterRow = headerBar.createDiv({ cls: 'mcq-filter-row' });
		const allBtn = filterRow.createEl('button', {
			cls: `mcq-filter-pill${this.activeFilter === 'all' ? ' is-active' : ''}`,
			text: `All (${this.items.length})`,
			attr: { type: 'button', 'data-filter': 'all' },
		});
		allBtn.addEventListener('click', () => {
			this.activeFilter = 'all';
			this.render();
		});

		for (const memType of MEMORY_TYPES) {
			const count = this.items.filter((i) => i.bullet.memoryType === memType).length;
			const label = memType.charAt(0).toUpperCase() + memType.slice(1);
			const btn = filterRow.createEl('button', {
				cls: `mcq-filter-pill${this.activeFilter === memType ? ' is-active' : ''}`,
				text: `${label} (${count})`,
				attr: { type: 'button', 'data-filter': memType },
			});
			btn.addEventListener('click', () => {
				this.activeFilter = memType;
				this.render();
			});
		}

		const batchBar = contentEl.createDiv({ cls: 'mcq-batch-bar' });
		const leftActions = batchBar.createDiv({ cls: 'mcq-batch-actions' });
		const rightActions = batchBar.createDiv({ cls: 'mcq-batch-actions' });

		if (proActive) {
			const selectAllBtn = leftActions.createEl('button', {
				text: 'Select all',
				attr: { type: 'button' },
			});
			selectAllBtn.disabled = this.isBusy || visible.length === 0;
			selectAllBtn.addEventListener('click', () => {
				for (const item of visible) item.selected = true;
				this.render();
			});

			const clearBtn = leftActions.createEl('button', {
				text: 'Clear',
				attr: { type: 'button' },
			});
			this.clearBtnEl = clearBtn;
			clearBtn.disabled = this.isBusy || visible.every((i) => !i.selected);
			clearBtn.addEventListener('click', () => {
				for (const item of visible) item.selected = false;
				this.render();
			});

			const selectedVisibleCount = visible.filter((i) => i.selected).length;
			const batchPromoteBtn = rightActions.createEl('button', {
				cls: 'mod-cta mcq-batch-promote-btn',
				text: `Promote selected (${selectedVisibleCount})`,
				attr: { type: 'button' },
			});
			this.batchPromoteBtnEl = batchPromoteBtn;
			batchPromoteBtn.disabled = this.isBusy || selectedVisibleCount === 0;
			batchPromoteBtn.addEventListener('click', () => {
				void this.handleBatchPromote();
			});

			const undoBtn = rightActions.createEl('button', {
				cls: 'mcq-undo-btn',
				text: 'Undo last batch',
				attr: { type: 'button' },
			});
			undoBtn.disabled = this.isBusy || !this.plugin.hasUndoBatch();
			undoBtn.addEventListener('click', () => {
				void this.handleUndoLastBatch();
			});
		} else {
			const batchProBtn = leftActions.createEl('button', {
				cls: 'mcq-batch-pro-btn',
				text: `Batch consolidate (${PRO_LABEL})`,
				attr: { type: 'button' },
			});
			batchProBtn.addEventListener('click', () => {
				proNotice(BATCH_CONSOLIDATE_PRO_LEAD);
			});

			const undoProBtn = rightActions.createEl('button', {
				cls: 'mcq-undo-pro-btn',
				text: `Undo last batch (${PRO_LABEL})`,
				attr: { type: 'button' },
			});
			undoProBtn.addEventListener('click', () => {
				proNotice(BATCH_UNDO_PRO_LEAD);
			});
		}

		const listEl = contentEl.createDiv({ cls: 'mcq-queue-list' });
		if (this.isLoading) {
			listEl.createDiv({ cls: 'mcq-empty-state', text: 'Scanning notes for tagged memory bullets...' });
		} else if (visible.length === 0) {
			listEl.createDiv({
				cls: 'mcq-empty-state',
				text:
					this.items.length === 0
						? 'No pending memory bullets found. Tag bullets with #decision, #lesson, #fact, #preference, or #procedure.'
						: 'No bullets match this memory type filter.',
			});
		} else {
			for (const item of visible) {
				this.renderCard(listEl, item, proActive);
			}
			if (prevScrollTop > 0) {
				listEl.scrollTop = prevScrollTop;
			}
		}

		if (!this.plugin.pro || proNoticeKind(this.plugin.pro) === 'pitch') {
			const cardWrap = contentEl.createDiv({ cls: 'mcq-pro-card-wrap' });
			renderProValueCard(cardWrap, {
				pluginId: PLUGIN_ID,
				surface: 'queue-modal',
				detail: PRO_UI.proSummary,
			});
		}
	}

	private renderCard(parent: HTMLElement, item: QueueItemState, proActive: boolean): void {
		const card = parent.createDiv({ cls: 'mcq-card', attr: { 'data-bullet-id': item.bullet.id } });

		const top = card.createDiv({ cls: 'mcq-card-top' });
		const meta = top.createDiv({ cls: 'mcq-card-meta' });

		if (proActive) {
			const cb = meta.createEl('input', { attr: { type: 'checkbox' } });
			cb.checked = item.selected;
			cb.disabled = this.isBusy;
			cb.addEventListener('change', () => {
				item.selected = cb.checked;
				this.updateBatchControls();
			});
		}

		meta.createSpan({ cls: 'mcq-type-badge', text: `#${item.bullet.memoryType}` });
		meta.createSpan({
			cls: 'mcq-source-label',
			text: `${item.bullet.sourcePath} · L${item.bullet.lineIndex + 1}`,
		});

		const topDup = item.duplicates[0];
		if (proActive && topDup) {
			top.createSpan({
				cls: 'mcq-dup-badge',
				text: `${Math.round(topDup.score * 100)}% ${topDup.matchLevel}: ${topDup.targetTitle}`,
			});
		}

		card.createEl('p', { cls: 'mcq-bullet-text', text: item.bullet.cleanText });

		const controls = card.createDiv({ cls: 'mcq-card-controls' });

		const titleInput = controls.createEl('input', {
			cls: 'mcq-title-input',
			attr: {
				type: 'text',
				placeholder: 'Atomic memory note title',
				'aria-label': 'Atomic memory note title',
			},
		});
		titleInput.value = item.title;
		titleInput.disabled = this.isBusy || Boolean(item.mergeTargetPath);
		titleInput.addEventListener('input', () => {
			item.title = titleInput.value;
		});

		const confSelect = controls.createEl('select', {
			cls: 'dropdown mcq-confidence-select',
			attr: { 'aria-label': 'Confidence level' },
		});
		for (const level of ['high', 'medium', 'low'] as const) {
			const opt = confSelect.createEl('option', {
				value: level,
				text: `Confidence: ${level}`,
			});
			if (item.confidence === level) opt.selected = true;
		}
		confSelect.disabled = this.isBusy || Boolean(item.mergeTargetPath);
		confSelect.addEventListener('change', () => {
			item.confidence = confSelect.value as ConfidenceLevel;
		});

		let actionSelect: HTMLSelectElement | null = null;
		if (proActive && item.duplicates.length > 0) {
			actionSelect = controls.createEl('select', {
				cls: 'dropdown mcq-action-select',
				attr: { 'aria-label': 'Create or merge target' },
			});
			const createOpt = actionSelect.createEl('option', {
				value: '',
				text: 'Create new note',
			});
			if (!item.mergeTargetPath) createOpt.selected = true;
			for (const dup of item.duplicates) {
				const opt = actionSelect.createEl('option', {
					value: dup.targetPath,
					text: `Merge into ${dup.targetTitle} (${Math.round(dup.score * 100)}%)`,
				});
				if (item.mergeTargetPath === dup.targetPath) opt.selected = true;
			}
			actionSelect.disabled = this.isBusy;
		}

		const promoteBtn = controls.createEl('button', {
			cls: 'mod-cta mcq-promote-btn',
			text: item.mergeTargetPath ? 'Merge' : 'Promote',
			attr: { type: 'button' },
		});
		promoteBtn.disabled = this.isBusy;
		promoteBtn.addEventListener('click', () => {
			void this.handleSinglePromote(item);
		});

		if (actionSelect) {
			actionSelect.addEventListener('change', () => {
				item.mergeTargetPath = actionSelect.value;
				const isMerge = Boolean(item.mergeTargetPath);
				titleInput.disabled = this.isBusy || isMerge;
				confSelect.disabled = this.isBusy || isMerge;
				promoteBtn.textContent = isMerge ? 'Merge' : 'Promote';
			});
		}
	}

	private async handleSinglePromote(item: QueueItemState): Promise<void> {
		if (this.isBusy) return;
		this.isBusy = true;
		this.render();
		try {
			const ok = await this.plugin.promoteSingleBullet(item.bullet, {
				title: item.title,
				confidence: item.confidence,
				mergeTargetPath: isPro() ? item.mergeTargetPath : '',
			});
			if (ok) {
				this.items = this.items.filter((i) => i.bullet.id !== item.bullet.id);
			}
		} catch (err) {
			new Notice(`Could not promote bullet: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			this.isBusy = false;
			this.render();
		}
	}

	private async handleBatchPromote(): Promise<void> {
		if (!isPro()) {
			proNotice(BATCH_CONSOLIDATE_PRO_LEAD);
			return;
		}
		const chosen = this.visibleItems().filter((i) => i.selected);
		if (chosen.length === 0 || this.isBusy) return;
		this.isBusy = true;
		this.render();
		try {
			const promotedIds = await this.plugin.promoteBatch(
				chosen.map((c) => ({
					bullet: c.bullet,
					title: c.title,
					confidence: c.confidence,
					mergeTargetPath: c.mergeTargetPath,
				})),
			);
			const doneSet = new Set(promotedIds);
			this.items = this.items.filter((i) => !doneSet.has(i.bullet.id));
		} catch (err) {
			new Notice(`Batch consolidation failed: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			this.isBusy = false;
			this.render();
		}
	}

	private async handleUndoLastBatch(): Promise<void> {
		if (!isPro()) {
			proNotice(BATCH_UNDO_PRO_LEAD);
			return;
		}
		if (this.isBusy) return;
		this.isBusy = true;
		this.render();
		try {
			await this.plugin.undoLastBatch();
			await this.loadQueue();
		} catch (err) {
			new Notice(`Undo failed: ${err instanceof Error ? err.message : String(err)}`);
		} finally {
			this.isBusy = false;
			this.render();
		}
	}
}
