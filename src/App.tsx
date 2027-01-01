import { useCallback, useEffect, useState } from 'react';
import {
  Hash,
  Megaphone,
  Menu,
  MessageSquare,
  Plus,
  RefreshCw,
  Scale,
  Settings,
  Shield,
  ShieldAlert,
  SmilePlus,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { AnnouncementsView } from './components/AnnouncementsView';
import { ChannelsView } from './components/ChannelsView';
import { ConfirmDialog } from './components/ConfirmDialog';
import { EmojisView } from './components/EmojisView';
import { GuardView } from './components/GuardView';
import { HelpdeskView } from './components/HelpdeskView';
import { OversightView } from './components/OversightView';
import { RolesView } from './components/RolesView';
import { ServerView } from './components/ServerView';
import { SetupView } from './components/SetupView';
import { api } from './lib/api';
import type {
  AppSection,
  ConnectionStatus,
  GuildChannel,
  GuildEmoji,
  GuildEmojisResponse,
  GuildRole,
} from './types';

type PendingDelete =
  | { kind: 'emoji'; item: GuildEmoji }
  | { kind: 'channel'; item: GuildChannel }
  | { kind: 'role'; item: GuildRole }
  | null;

const NAV_ITEMS: Array<{ id: AppSection; label: string; icon: typeof SmilePlus }> = [
  { id: 'server', label: 'Server', icon: MessageSquare },
  { id: 'emojis', label: 'Emojis', icon: SmilePlus },
  { id: 'channels', label: 'Channels', icon: Hash },
  { id: 'roles', label: 'Roles', icon: Shield },
  { id: 'announcements', label: 'Announcements', icon: Megaphone },
  { id: 'guard', label: 'Bot Guard', icon: ShieldAlert },
  { id: 'oversight', label: 'Mod Oversight', icon: Scale },
  { id: 'helpdesk', label: 'Staff Desk', icon: Wrench },
];

export default function App() {
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [selectedGuildId, setSelectedGuildId] = useState<string>('');
  const [section, setSection] = useState<AppSection>('server');
  const [showSetup, setShowSetup] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [emojisData, setEmojisData] = useState<GuildEmojisResponse | null>(null);
  const [emojisLoading, setEmojisLoading] = useState(false);
  const [emojisError, setEmojisError] = useState<string | null>(null);

  const [channels, setChannels] = useState<GuildChannel[]>([]);
  const [channelsLoading, setChannelsLoading] = useState(false);
  const [channelsError, setChannelsError] = useState<string | null>(null);

  const [roles, setRoles] = useState<GuildRole[]>([]);
  const [rolesLoading, setRolesLoading] = useState(false);
  const [rolesError, setRolesError] = useState<string | null>(null);

  const [uploadEmojiOpen, setUploadEmojiOpen] = useState(false);
  const [createChannelOpen, setCreateChannelOpen] = useState(false);
  const [createRoleOpen, setCreateRoleOpen] = useState(false);

  const [pendingDelete, setPendingDelete] = useState<PendingDelete>(null);
  const [deleting, setDeleting] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'error' } | null>(null);

  const notify = useCallback((message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  const loadStatus = useCallback(async () => {
    setCheckingStatus(true);
    try {
      const next = await api.getStatus();
      setStatus(next);
      if (next.connected && next.guilds.length > 0) {
        setSelectedGuildId((prev) =>
          prev && next.guilds.some((g) => g.id === prev)
            ? prev
            : next.defaultGuildId && next.guilds.some((g) => g.id === next.defaultGuildId)
              ? next.defaultGuildId
              : next.guilds[0].id
        );
        setShowSetup(false);
      }
    } catch (err) {
      setStatus({
        tokenConfigured: false,
        defaultGuildIdConfigured: false,
        defaultGuildId: null,
        connected: false,
        error: err instanceof Error ? err.message : 'Unable to reach GuildDesk backend.',
        errorCode: 'BACKEND_ERROR',
        bot: null,
        guilds: [],
      });
    } finally {
      setCheckingStatus(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const loadEmojis = useCallback(async (guildId: string) => {
    setEmojisLoading(true);
    setEmojisError(null);
    try {
      const data = await api.getEmojis(guildId);
      setEmojisData(data);
    } catch (err) {
      setEmojisError(err instanceof Error ? err.message : 'Failed to load emojis.');
      setEmojisData(null);
    } finally {
      setEmojisLoading(false);
    }
  }, []);

  const loadChannels = useCallback(async (guildId: string) => {
    setChannelsLoading(true);
    setChannelsError(null);
    try {
      const data = await api.getChannels(guildId);
      setChannels(data.channels);
    } catch (err) {
      setChannelsError(err instanceof Error ? err.message : 'Failed to load channels.');
      setChannels([]);
    } finally {
      setChannelsLoading(false);
    }
  }, []);

  const loadRoles = useCallback(async (guildId: string) => {
    setRolesLoading(true);
    setRolesError(null);
    try {
      const data = await api.getRoles(guildId);
      setRoles(data.roles);
    } catch (err) {
      setRolesError(err instanceof Error ? err.message : 'Failed to load roles.');
      setRoles([]);
    } finally {
      setRolesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!status?.connected || !selectedGuildId || showSetup) return;
    if (section === 'emojis') void loadEmojis(selectedGuildId);
    if (
      section === 'server' ||
      section === 'channels' ||
      section === 'announcements' ||
      section === 'guard' ||
      section === 'oversight' ||
      section === 'helpdesk'
    ) {
      void loadChannels(selectedGuildId);
    }
    if (section === 'server' || section === 'roles') void loadRoles(selectedGuildId);
  }, [status?.connected, selectedGuildId, section, showSetup, loadEmojis, loadChannels, loadRoles]);

  const handleRefresh = () => {
    if (!status?.connected || !selectedGuildId || showSetup) {
      void loadStatus();
      return;
    }
    if (section === 'server') {
      void loadChannels(selectedGuildId);
      void loadRoles(selectedGuildId);
    } else if (section === 'emojis') void loadEmojis(selectedGuildId);
    else if (
      section === 'channels' ||
      section === 'announcements' ||
      section === 'guard' ||
      section === 'oversight' ||
      section === 'helpdesk'
    ) {
      void loadChannels(selectedGuildId);
    } else if (section === 'roles') void loadRoles(selectedGuildId);
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete || !selectedGuildId) return;
    setDeleting(true);
    try {
      if (pendingDelete.kind === 'emoji') {
        await api.deleteEmoji(selectedGuildId, pendingDelete.item.id);
        notify(`Deleted :${pendingDelete.item.name}:`);
        await loadEmojis(selectedGuildId);
      } else if (pendingDelete.kind === 'channel') {
        await api.deleteChannel(pendingDelete.item.id);
        notify(`Deleted #${pendingDelete.item.name}`);
        await loadChannels(selectedGuildId);
      } else {
        await api.deleteRole(selectedGuildId, pendingDelete.item.id);
        notify(`Deleted role ${pendingDelete.item.name}`);
        await loadRoles(selectedGuildId);
      }
      setPendingDelete(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Delete failed.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const activeGuild = status?.guilds.find((g) => g.id === selectedGuildId) ?? null;
  const isConnected = Boolean(status?.connected && status.guilds.length > 0 && !showSetup);
  const sectionLabel = NAV_ITEMS.find((n) => n.id === section)?.label ?? 'Emojis';

  const sidebarContent = (
    <div className="flex h-full flex-col">
      {/* Brand */}
      <div className="flex h-15 items-center justify-between border-b border-line px-5">
        <span className="text-base font-bold tracking-tight text-ink whitespace-nowrap">
          GuildDesk
        </span>
        <button
          type="button"
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close navigation"
          className="rounded-lg p-1 text-ink-subtle hover:bg-surface-hover hover:text-ink lg:hidden"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Guild Switcher */}
      {status?.connected && status.guilds.length > 0 && (
        <div className="border-b border-line p-4">
          <label htmlFor="guild-select" className="block text-[11px] font-medium text-ink-subtle">
            Server
          </label>
          <div className="mt-1.5 flex items-center gap-2.5">
            {activeGuild?.iconUrl ? (
              <img
                src={activeGuild.iconUrl}
                alt={activeGuild.name}
                referrerPolicy="no-referrer"
                className="h-7 w-7 shrink-0 rounded-lg object-cover"
              />
            ) : (
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-surface-elevated text-xs font-semibold text-ink">
                {(activeGuild?.name ?? 'S').slice(0, 1).toUpperCase()}
              </div>
            )}
            <select
              id="guild-select"
              value={selectedGuildId}
              onChange={(e) => {
                setSelectedGuildId(e.target.value);
                setShowSetup(false);
              }}
              className="min-w-0 flex-1 truncate rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink focus:border-accent focus:outline-none"
            >
              {status.guilds.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Navigation */}
      <nav className="flex-1 space-y-1 p-3" aria-label="Primary navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = !showSetup && section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setSection(item.id);
                setShowSetup(false);
                setMobileNavOpen(false);
              }}
              className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-surface-elevated text-ink'
                  : 'text-ink-muted hover:bg-surface-hover hover:text-ink'
              }`}
            >
              <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-accent' : 'text-ink-subtle'}`} />
              <span>{item.label}</span>
            </button>
          );
        })}

        <div className="my-3 border-t border-line" />

        <button
          type="button"
          onClick={() => {
            setShowSetup(true);
            setMobileNavOpen(false);
          }}
          className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
            showSetup
              ? 'bg-surface-elevated text-ink'
              : 'text-ink-muted hover:bg-surface-hover hover:text-ink'
          }`}
        >
          <Settings className={`h-4 w-4 shrink-0 ${showSetup ? 'text-accent' : 'text-ink-subtle'}`} />
          <span>Connection</span>
        </button>
      </nav>

      {/* Connected Bot Footer */}
      <div className="border-t border-line p-4">
        {status?.bot ? (
          <div className="flex items-center gap-2.5">
            {status.bot.avatarUrl ? (
              <img
                src={status.bot.avatarUrl}
                alt={status.bot.username}
                referrerPolicy="no-referrer"
                className="h-8 w-8 shrink-0 rounded-full object-cover"
              />
            ) : (
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-white">
                {status.bot.username.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-semibold text-ink">{status.bot.username}</p>
              <p className="truncate text-[11px] text-ink-subtle">Connected bot</p>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setShowSetup(true)}
            className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-left text-xs text-ink-muted hover:border-line-strong hover:text-ink"
          >
            {checkingStatus ? 'Checking bot...' : 'Bot not connected'}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-canvas text-ink">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-line bg-surface lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-50 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          onClick={() => setMobileNavOpen(false)}
        >
          <div className="fixed inset-0 bg-black/60" />
          <aside
            className="relative z-10 h-full w-64 border-r border-line-strong bg-surface"
            onClick={(e) => e.stopPropagation()}
          >
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 flex h-15 items-center justify-between gap-4 border-b border-line bg-canvas/90 px-4 backdrop-blur-md sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
              className="rounded-lg p-1.5 text-ink-muted hover:bg-surface hover:text-ink lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex min-w-0 items-center gap-2 text-sm">
              <span className="hidden truncate text-ink-muted sm:inline">
                {activeGuild?.name ?? 'Server'}
              </span>
              <span className="hidden text-ink-subtle sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="truncate font-semibold text-ink whitespace-nowrap">
                {isConnected ? sectionLabel : 'Connection'}
              </h1>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={handleRefresh}
              aria-label="Refresh data"
              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  checkingStatus || emojisLoading || channelsLoading || rolesLoading
                    ? 'animate-spin'
                    : ''
                }`}
              />
              <span className="hidden sm:inline">Refresh</span>
            </button>

            {isConnected && section === 'emojis' && (
              <button
                type="button"
                onClick={() => setUploadEmojiOpen(true)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-accent-hover"
              >
                <Upload className="h-3.5 w-3.5" />
                Upload Emoji
              </button>
            )}

            {isConnected && section === 'channels' && (
              <button
                type="button"
                onClick={() => setCreateChannelOpen(true)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-accent-hover"
              >
                <Plus className="h-3.5 w-3.5" />
                New Channel
              </button>
            )}

            {isConnected && section === 'roles' && (
              <button
                type="button"
                onClick={() => setCreateRoleOpen(true)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg bg-accent px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-accent-hover"
              >
                <Plus className="h-3.5 w-3.5" />
                New Role
              </button>
            )}
          </div>
        </header>

        <main
          className={
            isConnected && section === 'server'
              ? 'w-full flex-1 overflow-hidden p-0'
              : 'mx-auto w-full max-w-[1440px] flex-1 p-4 sm:p-6 lg:p-8'
          }
        >
          {checkingStatus && !status ? (
            <div className="space-y-4">
              <div className="h-8 w-56 animate-pulse rounded-lg bg-surface" />
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="h-24 animate-pulse rounded-xl border border-line bg-surface" />
                ))}
              </div>
            </div>
          ) : !isConnected ? (
            <SetupView status={status} checking={checkingStatus} onRetry={() => void loadStatus()} />
          ) : section === 'server' ? (
            <ServerView
              guildId={selectedGuildId}
              bot={status?.bot ?? null}
              channels={channels}
              roles={roles}
              channelsLoading={channelsLoading}
              onRefreshChannels={() => loadChannels(selectedGuildId)}
              onRefreshRoles={() => loadRoles(selectedGuildId)}
              onNotify={(msg, tone) => notify(msg, tone)}
            />
          ) : section === 'emojis' ? (
            <EmojisView
              data={emojisData}
              loading={emojisLoading}
              error={emojisError}
              uploadModalOpen={uploadEmojiOpen}
              onOpenUploadModal={() => setUploadEmojiOpen(true)}
              onCloseUploadModal={() => setUploadEmojiOpen(false)}
              onUpload={async (payload) => {
                await api.uploadEmoji(selectedGuildId, payload);
                notify(`Uploaded :${payload.name}:`);
                await loadEmojis(selectedGuildId);
              }}
              onUpdate={async (emojiId, payload) => {
                await api.updateEmoji(selectedGuildId, emojiId, payload);
                notify('Emoji updated');
                await loadEmojis(selectedGuildId);
              }}
              onRequestDelete={(item) => setPendingDelete({ kind: 'emoji', item })}
              onNotify={(msg) => notify(msg)}
            />
          ) : section === 'channels' ? (
            <ChannelsView
              channels={channels}
              loading={channelsLoading}
              error={channelsError}
              createModalOpen={createChannelOpen}
              onOpenCreateModal={() => setCreateChannelOpen(true)}
              onCloseCreateModal={() => setCreateChannelOpen(false)}
              onCreate={async (payload) => {
                await api.createChannel(selectedGuildId, payload);
                notify(`Created ${payload.name}`);
                await loadChannels(selectedGuildId);
              }}
              onUpdate={async (channelId, payload) => {
                await api.updateChannel(channelId, payload);
                notify('Channel updated');
                await loadChannels(selectedGuildId);
              }}
              onRequestDelete={(item) => setPendingDelete({ kind: 'channel', item })}
            />
          ) : section === 'roles' ? (
            <RolesView
              roles={roles}
              loading={rolesLoading}
              error={rolesError}
              createModalOpen={createRoleOpen}
              onCloseCreateModal={() => setCreateRoleOpen(false)}
              onCreate={async (payload) => {
                await api.createRole(selectedGuildId, payload);
                notify(`Created role ${payload.name}`);
                await loadRoles(selectedGuildId);
              }}
              onUpdate={async (roleId, payload) => {
                await api.updateRole(selectedGuildId, roleId, payload);
                notify('Role updated');
                await loadRoles(selectedGuildId);
              }}
              onRequestDelete={(item) => setPendingDelete({ kind: 'role', item })}
            />
          ) : section === 'guard' ? (
            <GuardView
              guildId={selectedGuildId}
              channels={channels}
              onNotify={(msg, tone) => notify(msg, tone)}
            />
          ) : section === 'oversight' ? (
            <OversightView
              guildId={selectedGuildId}
              channels={channels}
              onNotify={(msg, tone) => notify(msg, tone)}
            />
          ) : section === 'helpdesk' ? (
            <HelpdeskView
              guildId={selectedGuildId}
              channels={channels}
              onNotify={(msg, tone) => notify(msg, tone)}
            />
          ) : (
            <AnnouncementsView
              bot={status?.bot ?? null}
              channels={channels}
              onSend={async (channelId, payload) => {
                await api.sendMessage(channelId, payload);
                notify('Announcement sent');
              }}
            />
          )}
        </main>
      </div>

      {/* Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={
          pendingDelete?.kind === 'emoji'
            ? `Delete :${pendingDelete.item.name}:?`
            : pendingDelete?.kind === 'channel'
              ? `Delete #${pendingDelete.item.name}?`
              : pendingDelete?.kind === 'role'
                ? `Delete role ${pendingDelete.item.name}?`
                : ''
        }
        description={
          pendingDelete?.kind === 'emoji'
            ? 'This permanently removes the emoji from your Discord server. Existing messages using it will stop rendering the custom image.'
            : pendingDelete?.kind === 'channel'
              ? 'This permanently deletes the channel and its message history from your Discord server.'
              : 'This permanently removes the role from your Discord server and all members holding it.'
        }
        confirmLabel="Delete"
        busy={deleting}
        onConfirm={() => void handleConfirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 rounded-lg border px-4 py-2.5 text-xs font-medium shadow-xl ${
            toast.tone === 'error'
              ? 'border-[#DC2626]/40 bg-[#1B1316] text-[#FCA5A5]'
              : 'border-line-strong bg-surface-elevated text-ink'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
