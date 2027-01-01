import { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Copy,
  Download,
  LayoutGrid,
  List,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type { GuildEmoji, GuildEmojisResponse } from '../types';
import { EmojiInspectorModal } from './EmojiInspectorModal';
import { UploadEmojiModal } from './UploadEmojiModal';

type FilterMode =
  | 'all'
  | 'flagged'
  | 'duplicates'
  | 'static'
  | 'animated'
  | 'unavailable'
  | 'role_restricted';

type SortMode = 'issues' | 'newest' | 'oldest' | 'name';
type BgMode = 'checker' | 'dark' | 'light';
type ViewMode = 'grid' | 'table';

interface EmojisViewProps {
  data: GuildEmojisResponse | null;
  loading: boolean;
  error: string | null;
  uploadModalOpen: boolean;
  onCloseUploadModal: () => void;
  onOpenUploadModal: () => void;
  onUpload: (payload: { name: string; image: string; roles: string[] }) => Promise<void>;
  onUpdate: (emojiId: string, payload: { name?: string; roles?: string[] }) => Promise<void>;
  onRequestDelete: (emoji: GuildEmoji) => void;
  onNotify: (message: string) => void;
}

function formatShortDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

function severityScore(emoji: GuildEmoji): number {
  let score = 0;
  for (const issue of emoji.issues) {
    if (issue.severity === 'error') score += 100;
    else if (issue.severity === 'warning') score += 10;
    else score += 1;
  }
  return score;
}

function downloadFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function csvCell(value: string): string {
  const escaped = value.replace(/"/g, '""');
  return `"${escaped}"`;
}

function EmojiImage({ emoji, className }: { emoji: GuildEmoji; className: string }) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div className={`flex items-center justify-center rounded bg-surface-elevated font-mono text-[10px] text-ink-subtle ${className}`}>
        :{emoji.name.slice(0, 3)}:
      </div>
    );
  }

  return (
    <img
      src={emoji.cdnUrl}
      alt={emoji.name}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`object-contain ${className}`}
    />
  );
}

export function EmojisView({
  data,
  loading,
  error,
  uploadModalOpen,
  onCloseUploadModal,
  onOpenUploadModal,
  onUpload,
  onUpdate,
  onRequestDelete,
  onNotify,
}: EmojisViewProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterMode>('all');
  const [sort, setSort] = useState<SortMode>('issues');
  const [bgMode, setBgMode] = useState<BgMode>('checker');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [selectedEmoji, setSelectedEmoji] = useState<GuildEmoji | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const emojis = data?.emojis ?? [];
  const summary = data?.summary;

  const filteredEmojis = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = emojis.filter((e) => {
      if (filter === 'flagged' && e.issues.length === 0) return false;
      if (filter === 'duplicates' && !e.issues.some((i) => i.code === 'duplicate_stem')) return false;
      if (filter === 'static' && e.animated) return false;
      if (filter === 'animated' && !e.animated) return false;
      if (filter === 'unavailable' && e.available) return false;
      if (filter === 'role_restricted' && e.roleIds.length === 0) return false;

      if (!q) return true;
      return (
        e.name.toLowerCase().includes(q) ||
        e.id.includes(q) ||
        e.creator?.username.toLowerCase().includes(q) ||
        e.issues.some((i) => i.label.toLowerCase().includes(q))
      );
    });

    list.sort((a, b) => {
      if (sort === 'issues') {
        const diff = severityScore(b) - severityScore(a);
        if (diff !== 0) return diff;
        return a.name.localeCompare(b.name);
      }
      if (sort === 'newest') return b.createdAt.localeCompare(a.createdAt);
      if (sort === 'oldest') return a.createdAt.localeCompare(b.createdAt);
      return a.name.localeCompare(b.name);
    });

    return list;
  }, [emojis, filter, search, sort]);

  const bgClass =
    bgMode === 'checker'
      ? 'checker-bg'
      : bgMode === 'dark'
        ? 'discord-dark-bg'
        : 'discord-light-bg';

  const handleCopyTag = (emoji: GuildEmoji, e?: React.MouseEvent) => {
    e?.stopPropagation();
    navigator.clipboard.writeText(emoji.markdownTag).catch(() => {});
    setCopiedId(emoji.id);
    onNotify(`Copied ${emoji.markdownTag}`);
    window.setTimeout(() => setCopiedId((prev) => (prev === emoji.id ? null : prev)), 1500);
  };

  const handleExportCsv = () => {
    if (!data) return;
    const headers = ['Name', 'ID', 'Type', 'Available', 'Tag', 'Created', 'Uploaded By', 'Roles', 'Issues'];
    const rows = data.emojis.map((e) => [
      e.name,
      e.id,
      e.animated ? 'Animated' : 'Static',
      e.available ? 'Yes' : 'No',
      e.markdownTag,
      e.createdAt,
      e.creator?.username ?? '',
      e.roleNames.join('; '),
      e.issues.map((i) => i.label).join('; '),
    ]);
    const csv = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
    const slug = data.guild.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'server';
    downloadFile(`${slug}-emojis-review.csv`, csv, 'text/csv;charset=utf-8;');
    onNotify(`Exported ${data.emojis.length} emojis to CSV`);
  };

  const handleExportJson = () => {
    if (!data) return;
    const slug = data.guild.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'server';
    downloadFile(
      `${slug}-emojis-review.json`,
      JSON.stringify({ guild: data.guild.name, summary: data.summary, emojis: data.emojis }, null, 2),
      'application/json'
    );
    onNotify(`Exported ${data.emojis.length} emojis to JSON`);
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-xl border border-line bg-surface" />
          ))}
        </div>
        <div className="h-10 w-full animate-pulse rounded-lg border border-line bg-surface" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="h-44 animate-pulse rounded-xl border border-line bg-surface" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-xl border border-[#DC2626]/30 bg-[#DC2626]/10 p-6">
        <div className="flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#F87171]" />
          <div>
            <h2 className="text-sm font-semibold text-ink">Unable to load server emojis</h2>
            <p className="mt-1 text-sm text-ink-muted">{error}</p>
          </div>
        </div>
      </div>
    );
  }

  if (!data || !summary) return null;

  const staticPct = Math.min(100, Math.round((summary.staticCount / Math.max(1, summary.limitPerType)) * 100));
  const animatedPct = Math.min(100, Math.round((summary.animatedCount / Math.max(1, summary.limitPerType)) * 100));
  const remainingSlots =
    Math.max(0, summary.limitPerType - summary.staticCount) +
    Math.max(0, summary.limitPerType - summary.animatedCount);

  const emojiById = new Map(emojis.map((e) => [e.id, e]));

  const filterTabs: Array<{ id: FilterMode; label: string; count: number }> = [
    { id: 'all', label: 'All', count: summary.total },
    { id: 'flagged', label: 'Flagged', count: summary.flaggedCount },
    { id: 'duplicates', label: 'Duplicates', count: summary.duplicateStemCount },
    { id: 'static', label: 'Static', count: summary.staticCount },
    { id: 'animated', label: 'Animated', count: summary.animatedCount },
    { id: 'unavailable', label: 'Unavailable', count: summary.unavailableCount },
    { id: 'role_restricted', label: 'Role-Locked', count: summary.roleRestrictedCount },
  ];

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        <div className="p-5">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-ink-muted">Static Slots</span>
            <span className="font-mono text-xs text-ink-subtle tabular-nums">{staticPct}%</span>
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-ink tabular-nums">
            {summary.staticCount}
            <span className="text-sm font-normal text-ink-subtle"> / {summary.limitPerType}</span>
          </p>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-canvas">
            <div
              className="h-full rounded-full bg-accent transition-all"
              style={{ width: `${staticPct}%` }}
            />
          </div>
        </div>

        <div className="p-5">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-ink-muted">Animated Slots</span>
            <span className="font-mono text-xs text-ink-subtle tabular-nums">{animatedPct}%</span>
          </div>
          <p className="mt-2 font-mono text-2xl font-semibold text-ink tabular-nums">
            {summary.animatedCount}
            <span className="text-sm font-normal text-ink-subtle"> / {summary.limitPerType}</span>
          </p>
          <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-canvas">
            <div
              className="h-full rounded-full bg-[#38BDF8] transition-all"
              style={{ width: `${animatedPct}%` }}
            />
          </div>
        </div>

        <div className="p-5">
          <span className="text-xs font-medium text-ink-muted">Flagged for Review</span>
          <p className="mt-2 font-mono text-2xl font-semibold text-ink tabular-nums">
            {summary.flaggedCount}
            <span className="text-sm font-normal text-ink-subtle"> of {summary.total}</span>
          </p>
          <p className="mt-2.5 text-xs text-ink-muted">
            {summary.duplicateStemCount} duplicate stem{summary.duplicateStemCount === 1 ? '' : 's'}
            <span aria-hidden="true"> · </span>
            {summary.namingIssueCount} naming
          </p>
        </div>

        <div className="p-5">
          <span className="text-xs font-medium text-ink-muted">Open Capacity</span>
          <p className="mt-2 font-mono text-2xl font-semibold text-ink tabular-nums">
            {remainingSlots}
          </p>
          <p className="mt-2.5 text-xs text-ink-muted">
            Boost Tier {data.guild.premiumTier}
            <span aria-hidden="true"> · </span>
            {data.guild.premiumSubscriptionCount} boost{data.guild.premiumSubscriptionCount === 1 ? '' : 's'}
          </p>
        </div>
      </div>

      {/* Duplicate Stem Clusters */}
      {summary.duplicateGroups.length > 0 && filter !== 'unavailable' && (
        <div className="rounded-xl border border-line bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-[#FBBF24]" />
              <h2 className="text-sm font-semibold text-ink">
                {summary.duplicateGroups.length} similar-name cluster
                {summary.duplicateGroups.length === 1 ? '' : 's'} found
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setFilter(filter === 'duplicates' ? 'all' : 'duplicates')}
              className="whitespace-nowrap text-xs font-medium text-[#93C5FD] hover:underline"
            >
              {filter === 'duplicates' ? 'Show all emojis' : 'Filter to duplicates'}
            </button>
          </div>
          <div className="mt-3.5 flex flex-wrap gap-2.5">
            {summary.duplicateGroups.slice(0, 8).map((group) => (
              <div
                key={group.stem}
                className="flex items-center gap-2 rounded-lg border border-line bg-canvas px-3 py-2"
              >
                <div className="flex items-center gap-1.5">
                  {group.emojiIds.slice(0, 4).map((id) => {
                    const e = emojiById.get(id);
                    if (!e) return null;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setSelectedEmoji(e)}
                        title={`Inspect :${e.name}:`}
                        className="rounded p-0.5 hover:bg-surface-hover"
                      >
                        <EmojiImage emoji={e} className="h-6 w-6" />
                      </button>
                    );
                  })}
                </div>
                <span className="text-xs text-ink-muted">
                  {group.names.slice(0, 3).map((n) => `:${n}:`).join(', ')}
                  {group.names.length > 3 ? ` +${group.names.length - 3}` : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filter & Controls Toolbar */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-surface p-1">
            {filterTabs.map((tab) => {
              const active = filter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                    active ? 'bg-surface-elevated text-ink' : 'text-ink-muted hover:text-ink'
                  }`}
                >
                  {tab.label}
                  <span className={`ml-1.5 font-mono text-[11px] tabular-nums ${active ? 'text-ink-muted' : 'text-ink-subtle'}`}>
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <Download className="h-3.5 w-3.5" />
              JSON
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-subtle" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by emoji name, ID, creator, or finding..."
              className="w-full rounded-lg border border-line bg-surface py-2 pl-9 pr-3 text-sm text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
            />
          </div>

          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as SortMode)}
            aria-label="Sort emojis"
            className="rounded-lg border border-line bg-surface px-3 py-2 text-xs font-medium text-ink focus:border-accent focus:outline-none"
          >
            <option value="issues">Sort: Issues first</option>
            <option value="name">Sort: Name A–Z</option>
            <option value="newest">Sort: Newest first</option>
            <option value="oldest">Sort: Oldest first</option>
          </select>

          <div className="flex items-center gap-1 rounded-lg bg-surface p-1" role="group" aria-label="Preview background">
            {(['checker', 'dark', 'light'] as BgMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setBgMode(mode)}
                className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                  bgMode === mode ? 'bg-surface-elevated text-ink' : 'text-ink-muted hover:text-ink'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-surface p-1" role="group" aria-label="View layout">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label="Grid view"
              className={`rounded-md p-1.5 transition-colors ${
                viewMode === 'grid' ? 'bg-surface-elevated text-ink' : 'text-ink-muted hover:text-ink'
              }`}
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              aria-label="Table view"
              className={`rounded-md p-1.5 transition-colors ${
                viewMode === 'table' ? 'bg-surface-elevated text-ink' : 'text-ink-muted hover:text-ink'
              }`}
            >
              <List className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Empty State */}
      {filteredEmojis.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface px-6 py-16 text-center">
          <p className="text-sm font-medium text-ink">
            {summary.total === 0 ? 'This server has no custom emojis yet' : 'No emojis match your current filter'}
          </p>
          <p className="mt-1.5 text-xs text-ink-muted">
            {summary.total === 0
              ? 'Upload your first PNG, JPEG, or GIF emoji to start building your set.'
              : 'Clear your search query or switch back to All emojis.'}
          </p>
          {summary.total === 0 ? (
            <button
              type="button"
              onClick={onOpenUploadModal}
              className="mt-4 inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-xs font-medium text-white hover:bg-accent-hover"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload First Emoji
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setFilter('all');
                setSearch('');
              }}
              className="mt-4 rounded-lg border border-line px-4 py-2 text-xs font-medium text-ink hover:bg-surface-hover"
            >
              Reset Filters
            </button>
          )}
        </div>
      ) : viewMode === 'grid' ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
          {filteredEmojis.map((emoji) => {
            const topIssue = emoji.issues[0];
            return (
              <div
                key={emoji.id}
                onClick={() => setSelectedEmoji(emoji)}
                className="group flex cursor-pointer flex-col overflow-hidden rounded-xl border border-line bg-surface transition-colors hover:border-line-strong hover:bg-surface-elevated"
              >
                <div className={`relative flex h-28 items-center justify-center p-4 ${bgClass}`}>
                  <EmojiImage
                    emoji={emoji}
                    className={`h-16 w-16 transition-transform group-hover:scale-105 ${!emoji.available ? 'opacity-45 grayscale' : ''}`}
                  />
                  <button
                    type="button"
                    onClick={(e) => handleCopyTag(emoji, e)}
                    aria-label={`Copy tag for ${emoji.name}`}
                    className="absolute right-2 top-2 rounded-md bg-black/65 p-1.5 text-white/80 opacity-0 transition-opacity hover:text-white group-hover:opacity-100 focus:opacity-100"
                  >
                    {copiedId === emoji.id ? <Check className="h-3.5 w-3.5 text-[#4ADE80]" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                </div>

                <div className="flex flex-1 flex-col justify-between gap-2 p-3">
                  <div>
                    <p className="truncate font-mono text-xs font-medium text-ink">:{emoji.name}:</p>
                    <p className="mt-1 text-[11px] text-ink-subtle">
                      {emoji.animated ? 'Animated' : 'Static'}
                      <span aria-hidden="true"> · </span>
                      {formatShortDate(emoji.createdAt)}
                    </p>
                  </div>

                  {topIssue ? (
                    <p
                      className={`truncate text-[11px] font-medium ${
                        topIssue.severity === 'error'
                          ? 'text-[#F87171]'
                          : topIssue.severity === 'warning'
                            ? 'text-[#FBBF24]'
                            : 'text-[#93C5FD]'
                      }`}
                    >
                      {topIssue.label}
                      {emoji.issues.length > 1 ? ` +${emoji.issues.length - 1}` : ''}
                    </p>
                  ) : (
                    <p className="text-[11px] text-ink-subtle">Clean</p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-surface">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead>
                <tr className="border-b border-line text-ink-subtle">
                  <th className="px-4 py-3 font-medium">Emoji</th>
                  <th className="px-4 py-3 font-medium">Name</th>
                  <th className="px-4 py-3 font-medium">Tag</th>
                  <th className="px-4 py-3 font-medium">Type</th>
                  <th className="px-4 py-3 font-medium">Uploaded</th>
                  <th className="px-4 py-3 font-medium">Findings</th>
                  <th className="px-4 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredEmojis.map((emoji) => (
                  <tr
                    key={emoji.id}
                    onClick={() => setSelectedEmoji(emoji)}
                    className="cursor-pointer transition-colors hover:bg-surface-hover"
                  >
                    <td className="px-4 py-2.5">
                      <div className={`flex h-9 w-9 items-center justify-center rounded-lg border border-line ${bgClass}`}>
                        <EmojiImage
                          emoji={emoji}
                          className={`h-7 w-7 ${!emoji.available ? 'opacity-45 grayscale' : ''}`}
                        />
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-mono font-medium text-ink">:{emoji.name}:</td>
                    <td className="px-4 py-2.5 font-mono text-ink-muted">{emoji.markdownTag}</td>
                    <td className="px-4 py-2.5 text-ink-muted">
                      {emoji.animated ? 'Animated' : 'Static'}
                      {!emoji.available && ' · Locked'}
                    </td>
                    <td className="px-4 py-2.5 text-ink-muted tabular-nums">
                      {formatShortDate(emoji.createdAt)}
                      {emoji.creator && (
                        <span className="block text-[11px] text-ink-subtle">
                          {emoji.creator.globalName ?? emoji.creator.username}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      {emoji.issues.length === 0 ? (
                        <span className="text-ink-subtle">Clean</span>
                      ) : (
                        <span
                          className={`font-medium ${
                            emoji.issues.some((i) => i.severity === 'error')
                              ? 'text-[#F87171]'
                              : emoji.issues.some((i) => i.severity === 'warning')
                                ? 'text-[#FBBF24]'
                                : 'text-[#93C5FD]'
                          }`}
                        >
                          {emoji.issues.map((i) => i.label).join(' · ')}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={(e) => handleCopyTag(emoji, e)}
                          aria-label={`Copy tag for ${emoji.name}`}
                          className="rounded-md p-1.5 text-ink-subtle hover:bg-surface-elevated hover:text-ink"
                        >
                          {copiedId === emoji.id ? <Check className="h-3.5 w-3.5 text-[#4ADE80]" /> : <Copy className="h-3.5 w-3.5" />}
                        </button>
                        {!emoji.managed && (
                          <button
                            type="button"
                            onClick={() => onRequestDelete(emoji)}
                            aria-label={`Delete ${emoji.name}`}
                            className="rounded-md p-1.5 text-ink-subtle hover:bg-[#DC2626]/15 hover:text-[#FCA5A5]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <EmojiInspectorModal
        emoji={selectedEmoji}
        roles={data.roles}
        onClose={() => setSelectedEmoji(null)}
        onSave={onUpdate}
        onDelete={(emoji) => {
          setSelectedEmoji(null);
          onRequestDelete(emoji);
        }}
      />

      <UploadEmojiModal
        open={uploadModalOpen}
        roles={data.roles}
        onClose={onCloseUploadModal}
        onUpload={onUpload}
      />
    </div>
  );
}
