import { Modal, PluginSettingTab, Setting, type App, type SettingDefinitionItem } from 'obsidian';
import {
	proNoticeKind,
	redrawKeepFocus,
	renderProValueCard,
	sponsorsSettingItemsWithWhatPro,
} from './license/github-obsidian';
import { helloSettingItems } from './hello/settings';
import {
	MEMORY_TYPES,
	normalizeVaultPath,
	type ConfidenceLevel,
	type MemoryType,
	type RoutingRule,
} from './queue-core';
import {
	BATCH_CONSOLIDATE_PRO_LEAD,
	DIGEST_LOG_PRO_LEAD,
	PLUGIN_ID,
	PRO_LABEL,
	PRO_UI,
	ROUTING_TEMPLATES_PRO_LEAD,
	isPro,
	proNotice,
} from './pro';
import type MemoryConsolidationQueuePlugin from './main';

export interface MemoryConsolidationSettings {
	inboxFolders: string;
	memoryRootFolder: string;
	defaultConfidence: ConfidenceLevel;
	showConfirmationNotices: boolean;
	/** Pro: Jaccard + trigram similarity threshold for duplicate detection (0.20 - 0.90). */
	duplicateThreshold: number;
	/** Pro: automatically append a summary of each batch promotion to the digest log. */
	enableDigestLog: boolean;
	/** Pro: vault path of the consolidation digest log note. */
	digestLogPath: string;
	/** Pro: per-memory-type destination folders and optional Markdown templates. */
	routingRules: RoutingRule[];
}

export const DEFAULT_ROUTING_RULES: RoutingRule[] = [
	{ memoryType: 'decision', folder: 'Memory/Decisions', template: '' },
	{ memoryType: 'lesson', folder: 'Memory/Lessons', template: '' },
	{ memoryType: 'fact', folder: 'Memory/Facts', template: '' },
	{ memoryType: 'preference', folder: 'Memory/Preferences', template: '' },
	{ memoryType: 'procedure', folder: 'Memory/Procedures', template: '' },
];

export const DEFAULT_SETTINGS: MemoryConsolidationSettings = {
	inboxFolders: '',
	memoryRootFolder: 'Memory',
	defaultConfidence: 'high',
	showConfirmationNotices: true,
	duplicateThreshold: 0.35,
	enableDigestLog: true,
	digestLogPath: 'Memory/Consolidation Digest.md',
	routingRules: DEFAULT_ROUTING_RULES.map((r) => ({ ...r })),
};

function normalizeConfidence(raw: unknown): ConfidenceLevel {
	if (raw === 'low' || raw === 'medium' || raw === 'high') return raw;
	return 'high';
}

function normalizeThreshold(raw: unknown): number {
	const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseFloat(raw) : Number.NaN;
	if (!Number.isFinite(num)) return DEFAULT_SETTINGS.duplicateThreshold;
	return Math.round(Math.max(0.2, Math.min(0.9, num)) * 100) / 100;
}

function normalizeRoutingRules(raw: unknown): RoutingRule[] {
	const byType = new Map<MemoryType, RoutingRule>();
	for (const def of DEFAULT_ROUTING_RULES) {
		byType.set(def.memoryType, { ...def });
	}
	if (Array.isArray(raw)) {
		for (const item of raw) {
			if (!item || typeof item !== 'object') continue;
			const r = item as Record<string, unknown>;
			const t = typeof r.memoryType === 'string' ? r.memoryType.toLowerCase() : '';
			if (!(MEMORY_TYPES as readonly string[]).includes(t)) continue;
			const memType = t as MemoryType;
			const existing = byType.get(memType);
			const folder = typeof r.folder === 'string' ? normalizeVaultPath(r.folder) : existing?.folder ?? '';
			const template = typeof r.template === 'string' ? r.template : '';
			byType.set(memType, {
				memoryType: memType,
				folder: folder || existing?.folder || 'Memory',
				template,
			});
		}
	}
	return MEMORY_TYPES.map((t) => byType.get(t)!);
}

export function normalizeSettings(raw: unknown): MemoryConsolidationSettings {
	const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
	const memoryRootFolder =
		typeof obj.memoryRootFolder === 'string'
			? normalizeVaultPath(obj.memoryRootFolder) || DEFAULT_SETTINGS.memoryRootFolder
			: DEFAULT_SETTINGS.memoryRootFolder;
	const digestLogPath =
		typeof obj.digestLogPath === 'string'
			? normalizeVaultPath(obj.digestLogPath) || DEFAULT_SETTINGS.digestLogPath
			: DEFAULT_SETTINGS.digestLogPath;
	return {
		inboxFolders: typeof obj.inboxFolders === 'string' ? obj.inboxFolders.trim() : DEFAULT_SETTINGS.inboxFolders,
		memoryRootFolder,
		defaultConfidence: normalizeConfidence(obj.defaultConfidence),
		showConfirmationNotices: obj.showConfirmationNotices !== false,
		duplicateThreshold: normalizeThreshold(obj.duplicateThreshold),
		enableDigestLog: obj.enableDigestLog !== false,
		digestLogPath: digestLogPath.toLowerCase().endsWith('.md') ? digestLogPath : `${digestLogPath}.md`,
		routingRules: normalizeRoutingRules(obj.routingRules),
	};
}

class RoutingRuleEditorModal extends Modal {
	private folder: string;
	private template: string;

	constructor(
		app: App,
		private readonly rule: RoutingRule,
		private readonly onSave: (updated: RoutingRule) => void,
	) {
		super(app);
		this.folder = rule.folder;
		this.template = rule.template;
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle(`Routing rule for #${this.rule.memoryType}`);

		new Setting(contentEl)
			.setName('Destination folder')
			.setDesc('Vault folder where promoted notes of this memory type are created.')
			.addText((text) =>
				text
					.setPlaceholder(`Memory/${this.rule.memoryType}`)
					.setValue(this.folder)
					.onChange((val) => {
						this.folder = val;
					}),
			);

		new Setting(contentEl)
			.setName('Custom note template')
			.setDesc(
				'Optional Markdown body template. Placeholders: {{title}}, {{text}}, {{source}}, {{date}}, {{type}}, {{confidence}}. Leave blank for the default format.',
			)
			.addTextArea((area) => {
				area.inputEl.addClass('mcq-routing-textarea');
				area
					.setPlaceholder('# {{title}}\n\n{{text}}\n\n> Source: {{source}}')
					.setValue(this.template)
					.onChange((val) => {
						this.template = val;
					});
			});

		new Setting(contentEl)
			.addButton((btn) =>
				btn
					.setButtonText('Save rule')
					.setCta()
					.onClick(() => {
						this.onSave({
							memoryType: this.rule.memoryType,
							folder: normalizeVaultPath(this.folder) || this.rule.folder,
							template: this.template,
						});
						this.close();
					}),
			)
			.addButton((btn) =>
				btn.setButtonText('Cancel').onClick(() => {
					this.close();
				}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

export class MemoryConsolidationSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: MemoryConsolidationQueuePlugin) {
		super(app, plugin);
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const s = this.plugin.settings;
		return [
			...(this.plugin.hello ? helloSettingItems(this.plugin.hello) : []),
			{
				type: 'group',
				heading: 'Queue and extraction',
				items: [
					{
						name: 'Inbox folders',
						desc: 'Comma-separated folders to scan for tagged bullets (for example Daily, Sessions, 00-Inbox). Leave blank to scan all notes outside the memory folder.',
						control: {
							type: 'text',
							key: 'inboxFolders',
							placeholder: 'Daily, Sessions, 00-Inbox',
						},
					},
					{
						name: 'Memory root folder',
						desc: 'Destination folder for canonical atomic memory notes created in free mode.',
						control: {
							type: 'text',
							key: 'memoryRootFolder',
							placeholder: 'Memory',
						},
					},
					{
						name: 'Default confidence',
						desc: 'Initial confidence value written into YAML frontmatter for newly promoted memory notes.',
						control: {
							type: 'dropdown',
							key: 'defaultConfidence',
							options: {
								high: 'High',
								medium: 'Medium',
								low: 'Low',
							},
						},
					},
					{
						name: 'Show confirmation notices',
						desc: 'Show a brief Obsidian notice after promoting, merging, or undoing memory bullets.',
						control: {
							type: 'toggle',
							key: 'showConfirmationNotices',
						},
					},
				],
			},
			{
				type: 'group',
				heading: `Batch consolidation and duplicates (${PRO_LABEL})`,
				items: [
					{
						name: `Duplicate similarity threshold (${PRO_LABEL})`,
						desc: 'Local Jaccard and trigram similarity threshold from 0.20 to 0.90 for flagging duplicate or near-duplicate memory notes.',
						control: {
							type: 'text',
							key: 'duplicateThresholdText',
							placeholder: '0.35',
						},
					},
					{
						name: `Automatic consolidation digest log (${PRO_LABEL})`,
						desc: 'Append a dated summary of every created and merged memory note after each batch consolidation.',
						control: {
							type: 'toggle',
							key: 'enableDigestLog',
						},
					},
					{
						name: `Digest log path (${PRO_LABEL})`,
						desc: 'Vault path for the consolidation digest Markdown note.',
						control: {
							type: 'text',
							key: 'digestLogPath',
							placeholder: 'Memory/Consolidation Digest.md',
						},
					},
				],
			},
			{
				type: 'group',
				heading: `Custom memory routing and templates (${PRO_LABEL})`,
				items: s.routingRules.map((rule) => ({
					name: `#${rule.memoryType} routing`,
					desc: `${rule.folder}/${rule.template.trim() ? ' · Custom template' : ' · Default template'}`,
					action: () => {
						if (!isPro()) {
							proNotice(ROUTING_TEMPLATES_PRO_LEAD);
							return;
						}
						const modal = this.plugin.trackModal(
							new RoutingRuleEditorModal(this.app, rule, (updated) => {
								const next = this.plugin.settings.routingRules.map((r) =>
									r.memoryType === updated.memoryType ? updated : r,
								);
								this.plugin.settings = normalizeSettings({ ...this.plugin.settings, routingRules: next });
								void this.plugin.saveSettings().then(() => this.update());
							}),
						);
						modal.open();
					},
				})),
			},
			{
				name: 'Pro catalog value',
				visible: () => !this.plugin.pro || proNoticeKind(this.plugin.pro) === 'pitch',
				render: (setting: Setting) => {
					setting.settingEl.empty();
					renderProValueCard(setting.settingEl, {
						pluginId: PLUGIN_ID,
						surface: 'settings',
						detail: PRO_UI.proSummary,
					});
				},
			},
			...(this.plugin.pro
				? sponsorsSettingItemsWithWhatPro(this.plugin.pro, PRO_UI, () => this.plugin.openWhatPro())
				: []),
		];
	}

	getControlValue(key: string): unknown {
		if (key === 'duplicateThresholdText') return String(this.plugin.settings.duplicateThreshold);
		return (this.plugin.settings as unknown as Record<string, unknown>)[key];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		if (key === 'duplicateThresholdText') {
			if (!isPro()) {
				proNotice(BATCH_CONSOLIDATE_PRO_LEAD);
				redrawKeepFocus(this);
				return;
			}
			this.plugin.settings = normalizeSettings({
				...this.plugin.settings,
				duplicateThreshold: value as string,
			});
			await this.plugin.saveSettings();
			return;
		}

		if (key === 'enableDigestLog' || key === 'digestLogPath') {
			if (!isPro()) {
				proNotice(DIGEST_LOG_PRO_LEAD);
				redrawKeepFocus(this);
				return;
			}
			this.plugin.settings = normalizeSettings({ ...this.plugin.settings, [key]: value });
			await this.plugin.saveSettings();
			return;
		}

		if (
			key === 'inboxFolders' ||
			key === 'memoryRootFolder' ||
			key === 'defaultConfidence' ||
			key === 'showConfirmationNotices'
		) {
			this.plugin.settings = normalizeSettings({ ...this.plugin.settings, [key]: value });
			await this.plugin.saveSettings();
		}
	}
}
