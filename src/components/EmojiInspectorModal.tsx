import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Info,
  Trash2,
  X,
} from 'lucide-react';
import type { GuildEmoji } from '../types';

interface EmojiInspectorModalProps {
  emoji: GuildEmoji | null;
  roles: Array<{ id: string; name: string; colorHex: string; managed: boolean }>;
  onClose: () => void;
  onSave: (emojiId: string, payload: { name?: string; roles?: string[] }) => Promise<void>;
  onDelete: (emoji: GuildEmoji) => void;
}

const EMOJI_NAME_RE = /^[a-zA-Z0-9_]{2,32}$/;

function formatDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function EmojiInspectorModal({
  emoji,
  roles,
  onClose,
  onSave,
  onDelete,
}: EmojiInspectorModalProps) {
  const [name, setName] = useState('');
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [copied, setCopied] = useState<'tag' | 'id' | 'url' | null>(null);

  useEffect(() => {
    if (!emoji) return;
    setName(emoji.name);
    setSelectedRoleIds(emoji.roleIds);
    setFormError(null);
  }, [emoji]);

  useEffect(() => {
    if (!emoji) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [emoji, onClose]);

  if (!emoji) return null;

  const trimmedName = name.trim();
  const isNameValid = EMOJI_NAME_RE.test(trimmedName);
  const rolesChanged =
    selectedRoleIds.length !== emoji.roleIds.length ||
    selectedRoleIds.some((id) => !emoji.roleIds.includes(id));
  const hasChanges = trimmedName !== emoji.name || rolesChanged;
  const assignableRoles = roles.filter((r) => r.name !== '@everyone' && !r.managed);

  const handleCopy = (key: 'tag' | 'id' | 'url', value: string) => {
    navigator.clipboard.writeText(value).catch(() => {});
    setCopied(key);
    window.setTimeout(() => setCopied((prev) => (prev === key ? null : prev)), 1600);
  };

  const toggleRole = (roleId: string) => {
    setSelectedRoleIds((prev) =>
      prev.includes(roleId) ? prev.filter((id) => id !== roleId) : [...prev, roleId]
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isNameValid) {
      setFormError('Name must be 2–32 characters using letters, numbers, and underscores only.');
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const payload: { name?: string; roles?: string[] } = {};
      if (trimmedName !== emoji.name) payload.name = trimmedName;
      if (rolesChanged) payload.roles = selectedRoleIds;
      await onSave(emoji.id, payload);
      onClose();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save emoji.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/60 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Inspect emoji ${emoji.name}`}
      onClick={onClose}
    >
      <div
        className="flex h-full w-full max-w-lg flex-col border-l border-line-strong bg-surface shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-4 border-b border-line px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-ink">:{emoji.name}:</h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              {emoji.animated ? 'Animated GIF' : 'Static PNG'}
              <span aria-hidden="true"> · </span>
              Added {formatDate(emoji.createdAt)}
              {emoji.managed && (
                <>
                  <span aria-hidden="true"> · </span>
                  Managed integration
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="rounded-lg p-1.5 text-ink-subtle transition-colors hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Multi-background & Multi-size Legibility Preview */}
          <section>
            <h3 className="text-xs font-medium text-ink-muted">Legibility across backgrounds</h3>
            <div className="mt-2.5 grid grid-cols-3 gap-2.5">
              <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-line discord-dark-bg px-3 py-5">
                <img
                  src={emoji.cdnUrl}
                  alt={emoji.name}
                  referrerPolicy="no-referrer"
                  className="h-12 w-12 object-contain"
                />
                <span className="text-[11px] text-white/70">Dark (48px)</span>
              </div>
              <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-line discord-light-bg px-3 py-5">
                <img
                  src={emoji.cdnUrl}
                  alt={emoji.name}
                  referrerPolicy="no-referrer"
                  className="h-12 w-12 object-contain"
                />
                <span className="text-[11px] text-slate-600">Light (48px)</span>
              </div>
              <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-line checker-bg px-3 py-5">
                <img
                  src={emoji.cdnUrl}
                  alt={emoji.name}
                  referrerPolicy="no-referrer"
                  className="h-16 w-16 object-contain"
                />
                <span className="text-[11px] text-white/80">Alpha (64px)</span>
              </div>
            </div>
            <div className="mt-2.5 flex items-center gap-3 rounded-lg border border-line discord-dark-bg px-4 py-2.5">
              <img
                src={emoji.cdnUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="h-5 w-5 object-contain"
              />
              <span className="text-sm text-[#DBDEE1]">
                Inline chat size preview
              </span>
              <img
                src={emoji.cdnUrl}
                alt=""
                referrerPolicy="no-referrer"
                className="ml-auto h-7 w-7 object-contain"
              />
            </div>
          </section>

          {/* Review Findings */}
          <section>
            <h3 className="text-xs font-medium text-ink-muted">Review findings</h3>
            {emoji.issues.length === 0 ? (
              <p className="mt-2 text-sm text-[#4ADE80]">
                No naming, availability, or duplicate issues detected.
              </p>
            ) : (
              <ul className="mt-2.5 space-y-2">
                {emoji.issues.map((issue) => (
                  <li
                    key={issue.code}
                    className="flex items-start gap-2.5 rounded-lg border border-line bg-canvas px-3.5 py-2.5"
                  >
                    {issue.severity === 'error' ? (
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#F87171]" />
                    ) : issue.severity === 'warning' ? (
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" />
                    ) : (
                      <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#93C5FD]" />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-ink">{issue.label}</p>
                      <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{issue.detail}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Quick Reference Metadata */}
          <section className="space-y-2">
            <h3 className="text-xs font-medium text-ink-muted">Identifiers</h3>
            <div className="divide-y divide-line rounded-lg border border-line bg-canvas">
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <span className="text-xs text-ink-muted">Tag</span>
                <div className="flex items-center gap-2 min-w-0">
                  <code className="truncate font-mono text-xs text-ink">{emoji.markdownTag}</code>
                  <button
                    type="button"
                    onClick={() => handleCopy('tag', emoji.markdownTag)}
                    className="shrink-0 rounded p-1 text-ink-subtle hover:bg-surface-hover hover:text-ink"
                    aria-label="Copy emoji markdown tag"
                  >
                    {copied === 'tag' ? <Check className="h-3.5 w-3.5 text-[#4ADE80]" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <span className="text-xs text-ink-muted">Emoji ID</span>
                <div className="flex items-center gap-2">
                  <code className="font-mono text-xs text-ink tabular-nums">{emoji.id}</code>
                  <button
                    type="button"
                    onClick={() => handleCopy('id', emoji.id)}
                    className="shrink-0 rounded p-1 text-ink-subtle hover:bg-surface-hover hover:text-ink"
                    aria-label="Copy emoji ID"
                  >
                    {copied === 'id' ? <Check className="h-3.5 w-3.5 text-[#4ADE80]" /> : <Copy className="h-3.5 w-3.5" />}
                  </button>
                </div>
              </div>
              {emoji.creator && (
                <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                  <span className="text-xs text-ink-muted">Uploaded by</span>
                  <span className="text-xs font-medium text-ink">
                    {emoji.creator.globalName ?? emoji.creator.username}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
                <span className="text-xs text-ink-muted">Source asset</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleCopy('url', emoji.cdnUrl)}
                    className="inline-flex items-center gap-1 text-xs text-ink-muted hover:text-ink"
                  >
                    {copied === 'url' ? <Check className="h-3.5 w-3.5 text-[#4ADE80]" /> : <Copy className="h-3.5 w-3.5" />}
                    Copy URL
                  </button>
                  <a
                    href={emoji.cdnUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded p-1 text-ink-subtle hover:bg-surface-hover hover:text-ink"
                    aria-label="Open CDN image in new tab"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              </div>
            </div>
          </section>

          {/* Edit Form */}
          <form id="emoji-edit-form" onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="emoji-name-input" className="block text-xs font-medium text-ink-muted">
                Emoji name
              </label>
              <div className="mt-1.5 flex items-center rounded-lg border border-line bg-canvas px-3 focus-within:border-accent">
                <span className="font-mono text-sm text-ink-subtle">:</span>
                <input
                  id="emoji-name-input"
                  type="text"
                  value={name}
                  disabled={emoji.managed}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={32}
                  className="w-full bg-transparent px-1 py-2 font-mono text-sm text-ink focus:outline-none disabled:opacity-50"
                />
                <span className="font-mono text-sm text-ink-subtle">:</span>
              </div>
              <p className="mt-1 text-[11px] text-ink-subtle">
                {trimmedName.length}/32 chars · letters, numbers, and underscores only
              </p>
            </div>

            {!emoji.managed && assignableRoles.length > 0 && (
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-ink-muted">Role restrictions</span>
                  {selectedRoleIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedRoleIds([])}
                      className="text-[11px] text-ink-subtle hover:text-ink"
                    >
                      Allow everyone
                    </button>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-ink-subtle">
                  Leave empty to allow all members, or pick specific roles.
                </p>
                <div className="mt-2 max-h-40 space-y-1 overflow-y-auto rounded-lg border border-line bg-canvas p-2">
                  {assignableRoles.map((role) => {
                    const checked = selectedRoleIds.includes(role.id);
                    return (
                      <label
                        key={role.id}
                        className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-xs hover:bg-surface-hover"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleRole(role.id)}
                          className="h-3.5 w-3.5 accent-[#5865F2]"
                        />
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: role.colorHex }}
                        />
                        <span className="truncate text-ink">{role.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {formError && (
              <p className="rounded-lg border border-[#DC2626]/40 bg-[#DC2626]/10 px-3 py-2 text-xs text-[#FCA5A5]">
                {formError}
              </p>
            )}
          </form>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-line px-6 py-4">
          {!emoji.managed ? (
            <button
              type="button"
              onClick={() => onDelete(emoji)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-[#DC2626]/40 px-3.5 py-2 text-xs font-medium text-[#FCA5A5] transition-colors hover:bg-[#DC2626]/15"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete Emoji
            </button>
          ) : (
            <span className="text-xs text-ink-subtle">Managed emojis cannot be removed here</span>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="whitespace-nowrap shrink-0 rounded-lg border border-line px-3.5 py-2 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="emoji-edit-form"
              disabled={emoji.managed || !hasChanges || !isNameValid || saving}
              className="whitespace-nowrap shrink-0 rounded-lg bg-accent px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-45"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
