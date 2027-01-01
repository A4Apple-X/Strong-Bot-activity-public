import { useMemo, useState } from 'react';
import {
  AlertCircle,
  FolderOpen,
  Hash,
  Megaphone,
  MessageSquareText,
  Pencil,
  Plus,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { GuildChannel } from '../types';

interface ChannelsViewProps {
  channels: GuildChannel[];
  loading: boolean;
  error: string | null;
  createModalOpen: boolean;
  onCloseCreateModal: () => void;
  onOpenCreateModal: () => void;
  onCreate: (payload: { name: string; type: number; parentId?: string | null; topic?: string }) => Promise<void>;
  onUpdate: (channelId: string, payload: { name?: string; topic?: string }) => Promise<void>;
  onRequestDelete: (channel: GuildChannel) => void;
}

function channelIcon(type: number) {
  if (type === 2 || type === 13) return Volume2;
  if (type === 4) return FolderOpen;
  if (type === 5) return Megaphone;
  if (type === 15) return MessageSquareText;
  return Hash;
}

export function ChannelsView({
  channels,
  loading,
  error,
  createModalOpen,
  onCloseCreateModal,
  onOpenCreateModal,
  onCreate,
  onUpdate,
  onRequestDelete,
}: ChannelsViewProps) {
  const [name, setName] = useState('');
  const [type, setType] = useState(0);
  const [parentId, setParentId] = useState('');
  const [topic, setTopic] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [editing, setEditing] = useState<GuildChannel | null>(null);
  const [editName, setEditName] = useState('');
  const [editTopic, setEditTopic] = useState('');

  const { categories, grouped, uncategorized } = useMemo(() => {
    const cats = channels.filter((c) => c.type === 4).sort((a, b) => a.position - b.position);
    const map = new Map<string, GuildChannel[]>();
    const loose: GuildChannel[] = [];
    for (const ch of channels) {
      if (ch.type === 4) continue;
      if (ch.parentId && cats.some((c) => c.id === ch.parentId)) {
        const list = map.get(ch.parentId) ?? [];
        list.push(ch);
        map.set(ch.parentId, list);
      } else {
        loose.push(ch);
      }
    }
    return { categories: cats, grouped: map, uncategorized: loose };
  }, [channels]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = name.trim();
    if (!cleaned) {
      setFormError('Channel name is required.');
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await onCreate({
        name: cleaned,
        type,
        parentId: parentId || null,
        topic: topic.trim() || undefined,
      });
      setName('');
      setType(0);
      setParentId('');
      setTopic('');
      onCloseCreateModal();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to create channel.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setSubmitting(true);
    setFormError(null);
    try {
      await onUpdate(editing.id, { name: editName.trim(), topic: editTopic.trim() });
      setEditing(null);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to update channel.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="h-14 animate-pulse rounded-xl border border-line bg-surface" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex items-start gap-3 rounded-xl border border-[#DC2626]/30 bg-[#DC2626]/10 p-5">
        <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#F87171]" />
        <div>
          <p className="text-sm font-semibold text-ink">Unable to load channels</p>
          <p className="mt-1 text-xs text-ink-muted">{error}</p>
        </div>
      </div>
    );
  }

  const renderChannelRow = (ch: GuildChannel) => {
    const Icon = channelIcon(ch.type);
    return (
      <div
        key={ch.id}
        className="flex items-center justify-between gap-4 px-5 py-3 transition-colors hover:bg-surface-hover"
      >
        <div className="flex min-w-0 items-center gap-3">
          <Icon className="h-4 w-4 shrink-0 text-ink-subtle" />
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-ink">{ch.name}</p>
            <p className="truncate text-xs text-ink-subtle">
              {ch.typeLabel}
              {ch.topic ? ` · ${ch.topic}` : ''}
              {ch.nsfw ? ' · Age-restricted' : ''}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setEditing(ch);
              setEditName(ch.name);
              setEditTopic(ch.topic ?? '');
              setFormError(null);
            }}
            aria-label={`Edit ${ch.name}`}
            className="rounded-md p-1.5 text-ink-subtle hover:bg-surface-elevated hover:text-ink"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onRequestDelete(ch)}
            aria-label={`Delete ${ch.name}`}
            className="rounded-md p-1.5 text-ink-subtle hover:bg-[#DC2626]/15 hover:text-[#FCA5A5]"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between text-xs text-ink-muted">
        <span className="tabular-nums">
          {channels.length} total · {categories.length} categories ·{' '}
          {channels.filter((c) => c.type === 0 || c.type === 5).length} text channels
        </span>
      </div>

      {channels.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface px-6 py-16 text-center">
          <p className="text-sm font-medium text-ink">No channels returned</p>
          <button
            type="button"
            onClick={onOpenCreateModal}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-medium text-white hover:bg-accent-hover"
          >
            <Plus className="h-3.5 w-3.5" />
            New Channel
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {uncategorized.length > 0 && (
            <div className="overflow-hidden rounded-xl border border-line bg-surface">
              <div className="border-b border-line px-5 py-2.5 text-xs font-medium text-ink-subtle">
                Uncategorized
              </div>
              <div className="divide-y divide-line">{uncategorized.map(renderChannelRow)}</div>
            </div>
          )}

          {categories.map((cat) => {
            const children = grouped.get(cat.id) ?? [];
            return (
              <div key={cat.id} className="overflow-hidden rounded-xl border border-line bg-surface">
                <div className="flex items-center justify-between border-b border-line px-5 py-2.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-ink-muted">
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>{cat.name}</span>
                    <span className="font-mono text-ink-subtle tabular-nums">{children.length}</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setEditing(cat);
                        setEditName(cat.name);
                        setEditTopic('');
                        setFormError(null);
                      }}
                      aria-label={`Edit category ${cat.name}`}
                      className="rounded-md p-1 text-ink-subtle hover:bg-surface-hover hover:text-ink"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRequestDelete(cat)}
                      aria-label={`Delete category ${cat.name}`}
                      className="rounded-md p-1 text-ink-subtle hover:bg-[#DC2626]/15 hover:text-[#FCA5A5]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
                {children.length === 0 ? (
                  <p className="px-5 py-3 text-xs text-ink-subtle">No channels inside this category</p>
                ) : (
                  <div className="divide-y divide-line">{children.map(renderChannelRow)}</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Create Channel Modal */}
      {createModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          onClick={onCloseCreateModal}
        >
          <div
            className="w-full max-w-md rounded-xl border border-line-strong bg-surface shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-line px-6 py-4">
              <h2 className="text-base font-semibold text-ink">New Channel</h2>
              <button
                type="button"
                onClick={onCloseCreateModal}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-ink-subtle hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="space-y-4 p-6">
              <div>
                <label className="block text-xs font-medium text-ink-muted">Channel type</label>
                <select
                  value={type}
                  onChange={(e) => setType(Number(e.target.value))}
                  className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                >
                  <option value={0}>Text Channel</option>
                  <option value={2}>Voice Channel</option>
                  <option value={5}>Announcement Channel</option>
                  <option value={15}>Forum Channel</option>
                  <option value={4}>Category</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-muted">Name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={type === 4 ? 'Community' : 'general-chat'}
                  maxLength={100}
                  className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
                />
              </div>
              {type !== 4 && categories.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-ink-muted">Category</label>
                  <select
                    value={parentId}
                    onChange={(e) => setParentId(e.target.value)}
                    className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                  >
                    <option value="">None (top level)</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {(type === 0 || type === 5 || type === 15) && (
                <div>
                  <label className="block text-xs font-medium text-ink-muted">Topic (optional)</label>
                  <textarea
                    value={topic}
                    onChange={(e) => setTopic(e.target.value)}
                    rows={2}
                    maxLength={1024}
                    className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
                  />
                </div>
              )}
              {formError && (
                <p className="rounded-lg border border-[#DC2626]/40 bg-[#DC2626]/10 px-3 py-2 text-xs text-[#FCA5A5]">
                  {formError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onCloseCreateModal}
                  className="rounded-lg border border-line px-4 py-2 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-accent px-4 py-2 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {submitting ? 'Creating...' : 'Create Channel'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Channel Modal */}
      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          onClick={() => setEditing(null)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-line-strong bg-surface shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-line px-6 py-4">
              <h2 className="text-base font-semibold text-ink">Edit {editing.type === 4 ? 'Category' : 'Channel'}</h2>
              <button
                type="button"
                onClick={() => setEditing(null)}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-ink-subtle hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="space-y-4 p-6">
              <div>
                <label className="block text-xs font-medium text-ink-muted">Name</label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  maxLength={100}
                  className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                />
              </div>
              {(editing.type === 0 || editing.type === 5 || editing.type === 15) && (
                <div>
                  <label className="block text-xs font-medium text-ink-muted">Topic</label>
                  <textarea
                    value={editTopic}
                    onChange={(e) => setEditTopic(e.target.value)}
                    rows={3}
                    maxLength={1024}
                    className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
                  />
                </div>
              )}
              {formError && (
                <p className="rounded-lg border border-[#DC2626]/40 bg-[#DC2626]/10 px-3 py-2 text-xs text-[#FCA5A5]">
                  {formError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="rounded-lg border border-line px-4 py-2 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-accent px-4 py-2 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
