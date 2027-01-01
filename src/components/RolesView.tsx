import { useState } from 'react';
import { AlertCircle, Trash2, X } from 'lucide-react';
import type { GuildRole } from '../types';

interface RolesViewProps {
  roles: GuildRole[];
  loading: boolean;
  error: string | null;
  createModalOpen: boolean;
  onCloseCreateModal: () => void;
  onCreate: (payload: { name: string; color: number; hoist: boolean; mentionable: boolean }) => Promise<void>;
  onUpdate: (roleId: string, payload: { name?: string; color?: number; hoist?: boolean; mentionable?: boolean }) => Promise<void>;
  onRequestDelete: (role: GuildRole) => void;
}

function hexToInt(hex: string): number {
  const cleaned = hex.replace('#', '');
  const parsed = Number.parseInt(cleaned, 16);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function RolesView({
  roles,
  loading,
  error,
  createModalOpen,
  onCloseCreateModal,
  onCreate,
  onUpdate,
  onRequestDelete,
}: RolesViewProps) {
  const [name, setName] = useState('');
  const [colorHex, setColorHex] = useState('#5865f2');
  const [hoist, setHoist] = useState(false);
  const [mentionable, setMentionable] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = name.trim();
    if (!cleaned) {
      setFormError('Role name is required.');
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await onCreate({ name: cleaned, color: hexToInt(colorHex), hoist, mentionable });
      setName('');
      setColorHex('#5865f2');
      setHoist(false);
      setMentionable(false);
      onCloseCreateModal();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to create role.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-2.5">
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
          <p className="text-sm font-semibold text-ink">Unable to load roles</p>
          <p className="mt-1 text-xs text-ink-muted">{error}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between text-xs text-ink-muted">
        <span className="tabular-nums">
          {roles.length} roles sorted by hierarchy position
        </span>
      </div>

      <div className="overflow-hidden rounded-xl border border-line bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead>
              <tr className="border-b border-line text-ink-subtle">
                <th className="px-5 py-3 font-medium">Role</th>
                <th className="px-4 py-3 font-medium">Color</th>
                <th className="px-4 py-3 font-medium">Position</th>
                <th className="px-4 py-3 font-medium">Hoisted</th>
                <th className="px-4 py-3 font-medium">Mentionable</th>
                <th className="px-5 py-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {roles.map((role) => (
                <tr key={role.id} className="transition-colors hover:bg-surface-hover">
                  <td className="px-5 py-3">
                    <div className="flex items-center gap-2.5">
                      <span
                        className="h-3 w-3 shrink-0 rounded-full border border-white/10"
                        style={{ backgroundColor: role.colorHex }}
                      />
                      <span className="text-sm font-medium text-ink">{role.name}</span>
                      {role.managed && <span className="text-[11px] text-ink-subtle">Managed</span>}
                    </div>
                  </td>
                  <td className="px-4 py-3 font-mono text-ink-muted uppercase">
                    {role.color > 0 ? role.colorHex : 'Default'}
                  </td>
                  <td className="px-4 py-3 font-mono text-ink-muted tabular-nums">{role.position}</td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      disabled={role.isEveryone || role.managed}
                      onClick={() => onUpdate(role.id, { hoist: !role.hoist })}
                      className={`whitespace-nowrap text-xs font-medium disabled:opacity-45 ${
                        role.hoist ? 'text-[#4ADE80]' : 'text-ink-subtle hover:text-ink'
                      }`}
                    >
                      {role.hoist ? 'Yes' : 'No'}
                    </button>
                  </td>
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      disabled={role.isEveryone || role.managed}
                      onClick={() => onUpdate(role.id, { mentionable: !role.mentionable })}
                      className={`whitespace-nowrap text-xs font-medium disabled:opacity-45 ${
                        role.mentionable ? 'text-[#4ADE80]' : 'text-ink-subtle hover:text-ink'
                      }`}
                    >
                      {role.mentionable ? 'Yes' : 'No'}
                    </button>
                  </td>
                  <td className="px-5 py-3 text-right">
                    {!role.isEveryone && !role.managed ? (
                      <button
                        type="button"
                        onClick={() => onRequestDelete(role)}
                        aria-label={`Delete role ${role.name}`}
                        className="rounded-md p-1.5 text-ink-subtle hover:bg-[#DC2626]/15 hover:text-[#FCA5A5]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <span className="text-[11px] text-ink-subtle">Protected</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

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
              <h2 className="text-base font-semibold text-ink">New Role</h2>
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
                <label className="block text-xs font-medium text-ink-muted">Role name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Community Helper"
                  maxLength={100}
                  className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-ink-muted">Color</label>
                <div className="mt-1.5 flex items-center gap-3">
                  <input
                    type="color"
                    value={colorHex}
                    onChange={(e) => setColorHex(e.target.value)}
                    className="h-9 w-12 cursor-pointer rounded border border-line bg-transparent"
                  />
                  <input
                    type="text"
                    value={colorHex}
                    onChange={(e) => setColorHex(e.target.value)}
                    className="w-32 rounded-lg border border-line bg-canvas px-3 py-1.5 font-mono text-xs text-ink uppercase focus:border-accent focus:outline-none"
                  />
                </div>
              </div>
              <div className="flex flex-col gap-2.5 pt-1">
                <label className="flex cursor-pointer items-center gap-2.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={hoist}
                    onChange={(e) => setHoist(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#5865F2]"
                  />
                  Display members separately from online members
                </label>
                <label className="flex cursor-pointer items-center gap-2.5 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={mentionable}
                    onChange={(e) => setMentionable(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#5865F2]"
                  />
                  Allow anyone to @mention this role
                </label>
              </div>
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
                  {submitting ? 'Creating...' : 'Create Role'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
