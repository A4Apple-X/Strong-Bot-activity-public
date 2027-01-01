import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  Ban,
  ChevronDown,
  ChevronRight,
  Clock,
  CornerUpLeft,
  Download,
  File as FileIcon,
  Hash,
  Image as ImageIcon,
  Link2,
  Megaphone,
  MessageSquare,
  MicOff,
  PanelLeft,
  PanelRight,
  Pause,
  Pin,
  PinOff,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Send,
  Shield,
  SmilePlus,
  Trash2,
  UserCheck,
  UserMinus,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import type {
  ChannelOverwrite,
  DiscordBotInfo,
  DiscordMessage,
  GuildBanEntry,
  GuildChannel,
  GuildMemberDetail,
  GuildRole,
  MemberSearchResult,
  SendMessagePayload,
} from '../types';
import { ConfirmDialog } from './ConfirmDialog';

interface ServerViewProps {
  guildId: string;
  bot: DiscordBotInfo | null;
  channels: GuildChannel[];
  roles: GuildRole[];
  channelsLoading: boolean;
  onRefreshChannels: () => Promise<void>;
  onRefreshRoles: () => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

type InspectorTab = 'member' | 'bans' | 'perms';

const QUICK_REACTIONS = ['👍', '😂', '❤️', '🔥', '✅', '👀'];

const PERMISSION_FLAGS: Array<{ key: string; label: string; bit: bigint }> = [
  { key: 'VIEW_CHANNEL', label: 'View Channel', bit: 1n << 10n },
  { key: 'SEND_MESSAGES', label: 'Send Messages', bit: 1n << 11n },
  { key: 'EMBED_LINKS', label: 'Embed Links', bit: 1n << 14n },
  { key: 'ATTACH_FILES', label: 'Attach Files', bit: 1n << 15n },
  { key: 'READ_MESSAGE_HISTORY', label: 'Read History', bit: 1n << 16n },
  { key: 'MENTION_EVERYONE', label: 'Mention @everyone', bit: 1n << 17n },
  { key: 'MANAGE_MESSAGES', label: 'Manage Messages', bit: 1n << 13n },
  { key: 'CONNECT', label: 'Voice Connect', bit: 1n << 20n },
  { key: 'SPEAK', label: 'Voice Speak', bit: 1n << 21n },
  { key: 'MANAGE_CHANNELS', label: 'Manage Channel', bit: 1n << 4n },
  { key: 'ADMINISTRATOR', label: 'Administrator', bit: 1n << 3n },
];

const URL_RE = /(https?:\/\/[^\s<>()]+[^\s<>().,;:'"!?])/gi;
const DIRECT_IMAGE_RE = /\.(gif|png|jpe?g|webp)(\?.*)?$/i;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

function isSafeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function renderMessageContent(content: string): ReactNode {
  if (!content) return null;
  const parts: ReactNode[] = [];
  const inlineImages: string[] = [];
  let lastIndex = 0;

  content.replace(URL_RE, (match, _url, offset: number) => {
    if (offset > lastIndex) {
      parts.push(content.slice(lastIndex, offset));
    }
    const safeUrl = isSafeHttpUrl(match);
    if (safeUrl) {
      parts.push(
        <a
          key={`link-${offset}`}
          href={safeUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent hover:underline break-all"
        >
          {match}
        </a>
      );
      if (DIRECT_IMAGE_RE.test(safeUrl) && inlineImages.length < 2) {
        inlineImages.push(safeUrl);
      }
    } else {
      parts.push(match);
    }
    lastIndex = offset + match.length;
    return match;
  });

  if (lastIndex < content.length) {
    parts.push(content.slice(lastIndex));
  }

  return (
    <>
      <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-ink">{parts}</p>
      {inlineImages.map((src, idx) => (
        <SafeImage
          key={`${src}-${idx}`}
          src={src}
          alt="Linked media"
          className="mt-2 max-h-72 max-w-full rounded-lg border border-line object-contain bg-canvas"
        />
      ))}
    </>
  );
}

function SafeImage({
  src,
  alt,
  className,
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const safe = isSafeHttpUrl(src);
  if (!safe || failed) return null;
  return (
    <a href={safe} target="_blank" rel="noopener noreferrer" className="inline-block max-w-full">
      <img
        src={safe}
        alt={alt}
        referrerPolicy="no-referrer"
        loading="lazy"
        onError={() => setFailed(true)}
        className={className}
      />
    </a>
  );
}

function AvatarCircle({
  src,
  name,
  size = 'md',
}: {
  src: string | null;
  name: string;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [failed, setFailed] = useState(false);
  const dims =
    size === 'lg'
      ? 'h-12 w-12 text-base'
      : size === 'sm'
        ? 'h-6 w-6 text-[10px]'
        : 'h-9 w-9 text-xs';
  const safe = isSafeHttpUrl(src);

  if (safe && !failed) {
    return (
      <img
        src={safe}
        alt={name}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${dims} shrink-0 rounded-full object-cover bg-surface-elevated`}
      />
    );
  }
  return (
    <div
      className={`${dims} flex shrink-0 items-center justify-center rounded-full bg-surface-elevated font-semibold text-ink-muted`}
    >
      {(name || '?').slice(0, 1).toUpperCase()}
    </div>
  );
}

function ChannelIcon({ type, className = 'h-4 w-4 shrink-0' }: { type: number; className?: string }) {
  if (type === 5) return <Megaphone className={className} />;
  if (type === 2) return <Volume2 className={className} />;
  if (type === 13) return <Radio className={className} />;
  if (type === 15) return <MessageSquare className={className} />;
  return <Hash className={className} />;
}

export function ServerView({
  guildId,
  bot,
  channels,
  roles,
  channelsLoading,
  onRefreshChannels,
  onRefreshRoles,
  onNotify,
}: ServerViewProps) {
  // Layout toggles for narrow viewports
  const [showChannelsMobile, setShowChannelsMobile] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('member');

  // Channel list state
  const [channelQuery, setChannelQuery] = useState('');
  const [collapsedCategories, setCollapsedCategories] = useState<Record<string, boolean>>({});
  const [selectedChannelId, setSelectedChannelId] = useState<string>('');
  const [createChannelModal, setCreateChannelModal] = useState(false);
  const [newChannelName, setNewChannelName] = useState('');
  const [newChannelType, setNewChannelType] = useState<number>(0);
  const [newChannelParent, setNewChannelParent] = useState<string>('');
  const [creatingChannel, setCreatingChannel] = useState(false);

  // Message feed state
  const [messages, setMessages] = useState<DiscordMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [livePolling, setLivePolling] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [reactPickerFor, setReactPickerFor] = useState<string | null>(null);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [purgeCount, setPurgeCount] = useState(10);
  const [purging, setPurging] = useState(false);

  // Composer state
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<DiscordMessage | null>(null);
  const [sending, setSending] = useState(false);
  const [allowEveryone, setAllowEveryone] = useState(false);
  const [attachment, setAttachment] = useState<{
    filename: string;
    contentType: string;
    dataBase64: string;
    size: number;
    previewUrl: string | null;
  } | null>(null);
  const [mediaPanelOpen, setMediaPanelOpen] = useState(false);
  const [mediaUrlInput, setMediaUrlInput] = useState('');
  const [mediaMode, setMediaMode] = useState<'embed' | 'link'>('embed');
  const [mediaUrlAttached, setMediaUrlAttached] = useState<string | null>(null);
  const [embedPanelOpen, setEmbedPanelOpen] = useState(false);
  const [embedTitle, setEmbedTitle] = useState('');
  const [embedDescription, setEmbedDescription] = useState('');
  const [embedColorHex, setEmbedColorHex] = useState('#5865f2');

  // Member inspector state
  const [memberSearch, setMemberSearch] = useState('');
  const [searchResults, setSearchResults] = useState<MemberSearchResult[]>([]);
  const [searchingMembers, setSearchingMembers] = useState(false);
  const [selectedMember, setSelectedMember] = useState<GuildMemberDetail | null>(null);
  const [memberLoading, setMemberLoading] = useState(false);
  const [nickDraft, setNickDraft] = useState('');
  const [modReason, setModReason] = useState('');
  const [roleToAdd, setRoleToAdd] = useState('');
  const [banDeleteSeconds, setBanDeleteSeconds] = useState(0);
  const [actionBusy, setActionBusy] = useState(false);

  // Bans state
  const [bans, setBans] = useState<GuildBanEntry[]>([]);
  const [bansLoading, setBansLoading] = useState(false);

  // Channel permissions state
  const [overwrites, setOverwrites] = useState<ChannelOverwrite[]>([]);
  const [permsLoading, setPermsLoading] = useState(false);
  const [editTargetId, setEditTargetId] = useState('');
  const [editTargetType, setEditTargetType] = useState<'role' | 'member'>('role');
  const [allowBits, setAllowBits] = useState<bigint>(0n);
  const [denyBits, setDenyBits] = useState<bigint>(0n);
  const [savingPerms, setSavingPerms] = useState(false);

  // Confirmation dialog state
  const [confirmState, setConfirmState] = useState<
    | { kind: 'delete_message'; message: DiscordMessage }
    | { kind: 'kick'; member: GuildMemberDetail }
    | { kind: 'ban'; member: GuildMemberDetail }
    | { kind: 'purge'; count: number }
    | { kind: 'unban'; entry: GuildBanEntry }
    | null
  >(null);

  const feedRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastChannelRef = useRef<string>('');
  const shouldStickBottomRef = useRef(true);

  const categories = useMemo(
    () => channels.filter((c) => c.type === 4).sort((a, b) => a.position - b.position),
    [channels]
  );

  const messageableChannels = useMemo(
    () =>
      channels
        .filter((c) => c.type === 0 || c.type === 5 || c.type === 15)
        .sort((a, b) => a.position - b.position),
    [channels]
  );

  const groupedChannels = useMemo(() => {
    const q = channelQuery.trim().toLowerCase();
    const matches = (c: GuildChannel) => !q || c.name.toLowerCase().includes(q);
    const nonCat = channels
      .filter((c) => c.type !== 4 && matches(c))
      .sort((a, b) => a.position - b.position);

    const byParent = new Map<string, GuildChannel[]>();
    const uncategorized: GuildChannel[] = [];

    for (const ch of nonCat) {
      if (ch.parentId && categories.some((cat) => cat.id === ch.parentId)) {
        const list = byParent.get(ch.parentId) ?? [];
        list.push(ch);
        byParent.set(ch.parentId, list);
      } else {
        uncategorized.push(ch);
      }
    }

    const groups: Array<{ id: string; name: string | null; items: GuildChannel[] }> = [];
    if (uncategorized.length > 0) {
      groups.push({ id: '__root__', name: null, items: uncategorized });
    }
    for (const cat of categories) {
      const items = byParent.get(cat.id) ?? [];
      if (items.length > 0 || (!q && !byParent.has(cat.id))) {
        groups.push({ id: cat.id, name: cat.name, items });
      }
    }
    return groups;
  }, [channels, categories, channelQuery]);

  const activeChannel = useMemo(
    () => channels.find((c) => c.id === selectedChannelId) ?? null,
    [channels, selectedChannelId]
  );

  // Pick initial channel automatically when channels load
  useEffect(() => {
    if (selectedChannelId && channels.some((c) => c.id === selectedChannelId)) return;
    if (messageableChannels.length > 0) {
      const mainChat = messageableChannels.find((c) =>
        /main-?chat|general|chat/i.test(c.name)
      );
      setSelectedChannelId((mainChat ?? messageableChannels[0]).id);
    }
  }, [channels, messageableChannels, selectedChannelId]);

  const isReadableChannel =
    activeChannel !== null && (activeChannel.type === 0 || activeChannel.type === 5);

  const loadMessages = useCallback(
    async (channelId: string, opts?: { silent?: boolean }) => {
      if (!channelId) return;
      if (!opts?.silent) {
        setMessagesLoading(true);
        setMessagesError(null);
      }
      try {
        const data = await api.getMessages(channelId, { limit: 50 });
        if (lastChannelRef.current !== channelId) return;
        setMessages(data.messages);
        setMessagesError(null);
      } catch (err) {
        if (!opts?.silent) {
          setMessagesError(err instanceof Error ? err.message : 'Failed to load messages.');
        }
      } finally {
        if (!opts?.silent) setMessagesLoading(false);
      }
    },
    []
  );

  const loadOlderMessages = async () => {
    if (!selectedChannelId || messages.length === 0 || loadingOlder) return;
    setLoadingOlder(true);
    const prevHeight = feedRef.current?.scrollHeight ?? 0;
    try {
      const oldest = messages[0].id;
      const data = await api.getMessages(selectedChannelId, { limit: 50, before: oldest });
      if (data.messages.length === 0) {
        onNotify('No older messages in this channel.');
      } else {
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          const fresh = data.messages.filter((m) => !seen.has(m.id));
          return [...fresh, ...prev];
        });
        window.requestAnimationFrame(() => {
          if (feedRef.current) {
            feedRef.current.scrollTop = feedRef.current.scrollHeight - prevHeight;
          }
        });
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not load older messages.', 'error');
    } finally {
      setLoadingOlder(false);
    }
  };

  // Switch active channel
  useEffect(() => {
    lastChannelRef.current = selectedChannelId;
    setReplyTo(null);
    setReactPickerFor(null);
    setMessages([]);
    setMessagesError(null);
    shouldStickBottomRef.current = true;

    if (selectedChannelId && isReadableChannel) {
      void loadMessages(selectedChannelId);
    }
  }, [selectedChannelId, isReadableChannel, loadMessages]);

  // Live 4-second polling while tab is visible
  useEffect(() => {
    if (!livePolling || !selectedChannelId || !isReadableChannel) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void loadMessages(selectedChannelId, { silent: true });
    }, 4000);
    return () => window.clearInterval(timer);
  }, [livePolling, selectedChannelId, isReadableChannel, loadMessages]);

  // Auto-scroll to bottom when messages arrive if already near bottom
  useEffect(() => {
    const el = feedRef.current;
    if (!el || !shouldStickBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const handleFeedScroll = () => {
    const el = feedRef.current;
    if (!el) return;
    shouldStickBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 96;
  };

  const loadPermissions = useCallback(async (channelId: string) => {
    if (!channelId) return;
    setPermsLoading(true);
    try {
      const data = await api.getChannelPermissions(channelId);
      setOverwrites(data.overwrites);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load permissions.', 'error');
      setOverwrites([]);
    } finally {
      setPermsLoading(false);
    }
  }, [onNotify]);

  const loadBans = useCallback(async () => {
    setBansLoading(true);
    try {
      const data = await api.getBans(guildId);
      setBans(data.bans);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load bans.', 'error');
      setBans([]);
    } finally {
      setBansLoading(false);
    }
  }, [guildId, onNotify]);

  useEffect(() => {
    if (!inspectorOpen) return;
    if (inspectorTab === 'perms' && selectedChannelId) {
      void loadPermissions(selectedChannelId);
    } else if (inspectorTab === 'bans') {
      void loadBans();
    }
  }, [inspectorOpen, inspectorTab, selectedChannelId, loadPermissions, loadBans]);

  // Member inspection
  const inspectMember = useCallback(
    async (userId: string) => {
      if (!userId) return;
      setInspectorOpen(true);
      setInspectorTab('member');
      setMemberLoading(true);
      try {
        const detail = await api.getMember(guildId, userId);
        setSelectedMember(detail);
        setNickDraft(detail.nick ?? '');
      } catch (err) {
        onNotify(err instanceof Error ? err.message : 'Could not load member.', 'error');
      } finally {
        setMemberLoading(false);
      }
    },
    [guildId, onNotify]
  );

  const handleMemberSearch = async (e?: FormEvent) => {
    e?.preventDefault();
    const q = memberSearch.trim();
    if (!q) return;
    setSearchingMembers(true);
    try {
      const res = await api.searchMembers(guildId, q);
      setSearchResults(res.members);
      if (res.members.length === 0) onNotify('No matching members found.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Member search failed.', 'error');
    } finally {
      setSearchingMembers(false);
    }
  };

  // File upload handler (images, GIFs, video, audio, files up to 8 MB)
  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_ATTACHMENT_BYTES) {
      onNotify('File must be 8 MB or smaller.', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx < 0) {
        onNotify('Could not read file.', 'error');
        return;
      }
      const base64 = result.slice(commaIdx + 1);
      const isImg = file.type.startsWith('image/');
      setAttachment({
        filename: file.name,
        contentType: file.type || 'application/octet-stream',
        dataBase64: base64,
        size: file.size,
        previewUrl: isImg ? result : null,
      });
    };
    reader.readAsDataURL(file);
  };

  const applyMediaUrl = () => {
    const safe = isSafeHttpUrl(mediaUrlInput.trim());
    if (!safe) {
      onNotify('Enter a valid http:// or https:// GIF or media URL.', 'error');
      return;
    }
    if (mediaMode === 'link') {
      setDraft((prev) => (prev.trim() ? `${prev.trim()}\n${safe}` : safe));
      setMediaUrlInput('');
      setMediaPanelOpen(false);
    } else {
      setMediaUrlAttached(safe);
      setMediaPanelOpen(false);
    }
  };

  const handleSend = async () => {
    if (!selectedChannelId || !isReadableChannel || sending) return;
    const text = draft.trim();
    const hasEmbed = Boolean(embedTitle.trim() || embedDescription.trim() || mediaUrlAttached);
    if (!text && !hasEmbed && !attachment) return;

    setSending(true);
    try {
      const parsedColor = /^#?[0-9a-f]{6}$/i.test(embedColorHex.trim())
        ? parseInt(embedColorHex.trim().replace('#', ''), 16)
        : 0x5865f2;

      const payload: SendMessagePayload = {};
      if (text) payload.content = text;
      if (replyTo) payload.replyToMessageId = replyTo.id;
      if (allowEveryone) payload.allowEveryone = true;
      if (embedTitle.trim()) payload.embedTitle = embedTitle.trim();
      if (embedDescription.trim()) payload.embedDescription = embedDescription.trim();
      if (hasEmbed) payload.embedColor = parsedColor;
      if (mediaUrlAttached) payload.embedImageUrl = mediaUrlAttached;
      if (attachment) {
        payload.attachment = {
          filename: attachment.filename,
          contentType: attachment.contentType,
          dataBase64: attachment.dataBase64,
        };
      }

      await api.sendMessage(selectedChannelId, payload);
      setDraft('');
      setReplyTo(null);
      setAttachment(null);
      setMediaUrlAttached(null);
      setMediaUrlInput('');
      setEmbedTitle('');
      setEmbedDescription('');
      setEmbedPanelOpen(false);
      setAllowEveryone(false);
      shouldStickBottomRef.current = true;
      await loadMessages(selectedChannelId, { silent: true });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to send message.', 'error');
    } finally {
      setSending(false);
    }
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const handleTogglePin = async (msg: DiscordMessage) => {
    try {
      if (msg.pinned) {
        await api.unpinMessage(msg.channelId, msg.id);
        onNotify('Message unpinned');
      } else {
        await api.pinMessage(msg.channelId, msg.id);
        onNotify('Message pinned');
      }
      await loadMessages(msg.channelId, { silent: true });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Pin action failed.', 'error');
    }
  };

  const handleReact = async (msg: DiscordMessage, emoji: string) => {
    setReactPickerFor(null);
    try {
      await api.addReaction(msg.channelId, msg.id, emoji);
      await loadMessages(msg.channelId, { silent: true });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Reaction failed.', 'error');
    }
  };

  const handleCreateChannel = async (e: FormEvent) => {
    e.preventDefault();
    const name = newChannelName.trim();
    if (!name || creatingChannel) return;
    setCreatingChannel(true);
    try {
      const created = await api.createChannel(guildId, {
        name,
        type: newChannelType,
        parentId: newChannelParent || null,
      });
      await onRefreshChannels();
      setNewChannelName('');
      setCreateChannelModal(false);
      if (created.type === 0 || created.type === 5) {
        setSelectedChannelId(created.id);
      }
      onNotify(`Created ${created.name}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create channel.', 'error');
    } finally {
      setCreatingChannel(false);
    }
  };

  // Member moderation actions
  const runMemberAction = async (fn: () => Promise<void>, successMsg: string) => {
    if (!selectedMember || actionBusy) return;
    setActionBusy(true);
    try {
      await fn();
      onNotify(successMsg);
      const updated = await api.getMember(guildId, selectedMember.id).catch(() => null);
      setSelectedMember(updated);
      if (updated) setNickDraft(updated.nick ?? '');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Action failed.', 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const handleTimeout = (minutes: number | null) => {
    if (!selectedMember) return;
    void runMemberAction(
      () =>
        api
          .timeoutMember(guildId, selectedMember.id, minutes, modReason.trim() || undefined)
          .then(() => undefined),
      minutes ? `Timed out ${selectedMember.username} for ${minutes}m` : 'Timeout cleared'
    );
  };

  const handleConfirmAction = async () => {
    if (!confirmState) return;
    setActionBusy(true);
    try {
      if (confirmState.kind === 'delete_message') {
        await api.deleteMessage(
          confirmState.message.channelId,
          confirmState.message.id,
          modReason.trim() || undefined
        );
        setMessages((prev) => prev.filter((m) => m.id !== confirmState.message.id));
        onNotify('Message deleted');
      } else if (confirmState.kind === 'kick') {
        await api.kickMember(guildId, confirmState.member.id, modReason.trim() || undefined);
        onNotify(`Kicked ${confirmState.member.username}`);
        setSelectedMember(null);
      } else if (confirmState.kind === 'ban') {
        await api.banMember(guildId, confirmState.member.id, {
          deleteMessageSeconds: banDeleteSeconds,
          reason: modReason.trim() || undefined,
        });
        onNotify(`Banned ${confirmState.member.username}`);
        setSelectedMember(null);
        if (inspectorTab === 'bans') void loadBans();
      } else if (confirmState.kind === 'purge') {
        setPurging(true);
        const res = await api.bulkDeleteMessages(
          selectedChannelId,
          confirmState.count,
          modReason.trim() || undefined
        );
        onNotify(`Deleted ${res.deletedCount} messages`);
        setPurgeOpen(false);
        await loadMessages(selectedChannelId);
      } else if (confirmState.kind === 'unban') {
        await api.unbanMember(guildId, confirmState.entry.userId, modReason.trim() || undefined);
        onNotify(`Unbanned ${confirmState.entry.username}`);
        await loadBans();
      }
      setConfirmState(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Action failed.', 'error');
    } finally {
      setActionBusy(false);
      setPurging(false);
    }
  };

  // Channel permissions editing
  const selectOverwrite = (ow: ChannelOverwrite) => {
    setEditTargetId(ow.id);
    setEditTargetType(ow.type);
    setAllowBits(BigInt(ow.allow || '0'));
    setDenyBits(BigInt(ow.deny || '0'));
  };

  const setPermState = (bit: bigint, state: 'allow' | 'neutral' | 'deny') => {
    if (state === 'allow') {
      setAllowBits((prev) => prev | bit);
      setDenyBits((prev) => prev & ~bit);
    } else if (state === 'deny') {
      setDenyBits((prev) => prev | bit);
      setAllowBits((prev) => prev & ~bit);
    } else {
      setAllowBits((prev) => prev & ~bit);
      setDenyBits((prev) => prev & ~bit);
    }
  };

  const handleSaveOverwrite = async () => {
    if (!selectedChannelId || !/^\d{17,22}$/.test(editTargetId.trim())) {
      onNotify('Select a role or enter a valid member ID.', 'error');
      return;
    }
    setSavingPerms(true);
    try {
      await api.setChannelPermission(selectedChannelId, editTargetId.trim(), {
        type: editTargetType,
        allow: allowBits.toString(),
        deny: denyBits.toString(),
        reason: modReason.trim() || undefined,
      });
      onNotify('Channel permissions saved');
      await loadPermissions(selectedChannelId);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save permissions.', 'error');
    } finally {
      setSavingPerms(false);
    }
  };

  const handleDeleteOverwrite = async (overwriteId: string) => {
    if (!selectedChannelId) return;
    try {
      await api.deleteChannelPermission(selectedChannelId, overwriteId, modReason.trim() || undefined);
      onNotify('Permission overwrite removed');
      if (editTargetId === overwriteId) {
        setEditTargetId('');
        setAllowBits(0n);
        setDenyBits(0n);
      }
      await loadPermissions(selectedChannelId);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to remove overwrite.', 'error');
    }
  };

  const roleMap = useMemo(() => {
    const map = new Map<string, GuildRole>();
    for (const r of roles) map.set(r.id, r);
    return map;
  }, [roles]);

  const channelSidebar = (
    <div className="flex h-full flex-col bg-surface">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5">
        <span className="text-xs font-semibold tracking-wide text-ink-muted uppercase">
          Channels
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setCreateChannelModal(true);
              setShowChannelsMobile(false);
            }}
            title="Create channel"
            className="rounded p-1 text-ink-subtle hover:bg-surface-hover hover:text-ink"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowChannelsMobile(false)}
            className="rounded p-1 text-ink-subtle hover:bg-surface-hover hover:text-ink lg:hidden"
            aria-label="Close channels"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="p-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-subtle" />
          <input
            type="text"
            value={channelQuery}
            onChange={(e) => setChannelQuery(e.target.value)}
            placeholder="Filter channels..."
            className="w-full rounded-md border border-line bg-canvas py-1.5 pl-8 pr-2.5 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-4">
        {channelsLoading && channels.length === 0 ? (
          <div className="space-y-2 p-2">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="h-6 animate-pulse rounded bg-surface-elevated" />
            ))}
          </div>
        ) : (
          groupedChannels.map((group) => {
            const collapsed = Boolean(collapsedCategories[group.id]);
            return (
              <div key={group.id} className="mb-2.5">
                {group.name && (
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedCategories((prev) => ({
                        ...prev,
                        [group.id]: !prev[group.id],
                      }))
                    }
                    className="mb-0.5 flex w-full items-center gap-1 px-1 py-1 text-left text-[11px] font-semibold tracking-wide text-ink-subtle uppercase hover:text-ink-muted"
                  >
                    {collapsed ? (
                      <ChevronRight className="h-3 w-3 shrink-0" />
                    ) : (
                      <ChevronDown className="h-3 w-3 shrink-0" />
                    )}
                    <span className="truncate">{group.name}</span>
                  </button>
                )}
                {!collapsed &&
                  group.items.map((ch) => {
                    const active = ch.id === selectedChannelId;
                    return (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() => {
                          setSelectedChannelId(ch.id);
                          setShowChannelsMobile(false);
                        }}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors ${
                          active
                            ? 'bg-surface-elevated font-medium text-ink'
                            : 'text-ink-muted hover:bg-surface-hover hover:text-ink'
                        }`}
                      >
                        <ChannelIcon
                          type={ch.type}
                          className={`h-3.5 w-3.5 shrink-0 ${
                            active ? 'text-accent' : 'text-ink-subtle'
                          }`}
                        />
                        <span className="min-w-0 flex-1 truncate">{ch.name}</span>
                        {ch.rateLimitPerUser > 0 && (
                          <span className="shrink-0 font-mono text-[10px] text-ink-subtle tabular-nums">
                            {ch.rateLimitPerUser}s
                          </span>
                        )}
                      </button>
                    );
                  })}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  const inspectorPanel = (
    <div className="flex h-full flex-col bg-surface">
      <div className="flex items-center justify-between border-b border-line px-3 py-2">
        <div className="flex items-center gap-1">
          {(['member', 'bans', 'perms'] as InspectorTab[]).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setInspectorTab(tab)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                inspectorTab === tab
                  ? 'bg-surface-elevated text-ink'
                  : 'text-ink-muted hover:bg-surface-hover hover:text-ink'
              }`}
            >
              {tab === 'member' ? 'Members' : tab === 'bans' ? 'Bans' : 'Perms'}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setInspectorOpen(false)}
          className="rounded p-1 text-ink-subtle hover:bg-surface-hover hover:text-ink"
          aria-label="Close inspector"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {inspectorTab === 'member' && (
          <div className="space-y-4">
            <form onSubmit={(e) => void handleMemberSearch(e)} className="flex gap-1.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-subtle" />
                <input
                  type="text"
                  value={memberSearch}
                  onChange={(e) => setMemberSearch(e.target.value)}
                  placeholder="Search member..."
                  className="w-full rounded-md border border-line bg-canvas py-1.5 pl-8 pr-2 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={searchingMembers}
                className="rounded-md border border-line bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
              >
                Go
              </button>
            </form>

            {searchResults.length > 0 && (
              <div className="space-y-1 rounded-lg border border-line bg-canvas p-1.5">
                {searchResults.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => void inspectMember(m.id)}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-xs hover:bg-surface-hover"
                  >
                    <span className="truncate font-medium text-ink">
                      {m.nick || m.globalName || m.username}
                    </span>
                    <span className="ml-2 shrink-0 text-[10px] text-ink-subtle">@{m.username}</span>
                  </button>
                ))}
              </div>
            )}

            {memberLoading ? (
              <div className="h-36 animate-pulse rounded-lg border border-line bg-canvas" />
            ) : selectedMember ? (
              <div className="space-y-4">
                <div className="flex items-start gap-3 rounded-lg border border-line bg-canvas p-3">
                  <AvatarCircle
                    src={selectedMember.avatarUrl}
                    name={selectedMember.globalName || selectedMember.username}
                    size="lg"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-ink">
                      {selectedMember.nick || selectedMember.globalName || selectedMember.username}
                    </p>
                    <p className="truncate text-xs text-ink-muted">@{selectedMember.username}</p>
                    <p className="mt-1 font-mono text-[10px] text-ink-subtle tabular-nums">
                      {selectedMember.id}
                    </p>
                    {selectedMember.timeoutUntil &&
                      Date.parse(selectedMember.timeoutUntil) > Date.now() && (
                        <p className="mt-1 text-[11px] font-medium text-warning">
                          Timed out until {formatTimestamp(selectedMember.timeoutUntil)}
                        </p>
                      )}
                  </div>
                </div>

                {/* Audit Reason */}
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ink-subtle">
                    Moderation reason (audit log)
                  </label>
                  <input
                    type="text"
                    value={modReason}
                    onChange={(e) => setModReason(e.target.value)}
                    placeholder="Optional reason..."
                    className="w-full rounded-md border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
                  />
                </div>

                {/* Nickname */}
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-ink-subtle">
                    Nickname
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={nickDraft}
                      onChange={(e) => setNickDraft(e.target.value)}
                      placeholder="Server nickname..."
                      className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() =>
                        void runMemberAction(
                          () =>
                            api
                              .updateMember(guildId, selectedMember.id, {
                                nick: nickDraft.trim() || null,
                                reason: modReason.trim() || undefined,
                              })
                              .then(() => undefined),
                          'Nickname updated'
                        )
                      }
                      className="rounded-md border border-line bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
                    >
                      Save
                    </button>
                  </div>
                </div>

                {/* Timeout */}
                <div>
                  <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-ink-subtle">
                    <Clock className="h-3 w-3" />
                    Timeout
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {[
                      { label: '5m', mins: 5 },
                      { label: '10m', mins: 10 },
                      { label: '1h', mins: 60 },
                      { label: '1d', mins: 1440 },
                      { label: '7d', mins: 10080 },
                      { label: 'Clear', mins: null },
                    ].map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        disabled={actionBusy}
                        onClick={() => handleTimeout(opt.mins)}
                        className="rounded-md border border-line bg-canvas py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Voice Controls */}
                <div>
                  <p className="mb-1.5 text-[11px] font-medium text-ink-subtle">Voice</p>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() =>
                        void runMemberAction(
                          () =>
                            api
                              .updateMember(guildId, selectedMember.id, {
                                mute: !selectedMember.voiceMute,
                                reason: modReason.trim() || undefined,
                              })
                              .then(() => undefined),
                          selectedMember.voiceMute ? 'Unmuted in voice' : 'Muted in voice'
                        )
                      }
                      className="inline-flex items-center justify-center gap-1 rounded-md border border-line bg-canvas py-1.5 text-[11px] font-medium text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                    >
                      <MicOff className="h-3 w-3" />
                      {selectedMember.voiceMute ? 'Unmute' : 'Mute'}
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() =>
                        void runMemberAction(
                          () =>
                            api
                              .updateMember(guildId, selectedMember.id, {
                                deaf: !selectedMember.voiceDeaf,
                                reason: modReason.trim() || undefined,
                              })
                              .then(() => undefined),
                          selectedMember.voiceDeaf ? 'Undeafened' : 'Deafened'
                        )
                      }
                      className="inline-flex items-center justify-center gap-1 rounded-md border border-line bg-canvas py-1.5 text-[11px] font-medium text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                    >
                      <VolumeX className="h-3 w-3" />
                      {selectedMember.voiceDeaf ? 'Undeaf' : 'Deafen'}
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() =>
                        void runMemberAction(
                          () =>
                            api
                              .updateMember(guildId, selectedMember.id, {
                                channelId: null,
                                reason: modReason.trim() || undefined,
                              })
                              .then(() => undefined),
                          'Disconnected from voice'
                        )
                      }
                      className="rounded-md border border-line bg-canvas py-1.5 text-[11px] font-medium text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                    >
                      DC
                    </button>
                  </div>
                </div>

                {/* Roles */}
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11px] font-medium text-ink-subtle">Roles</span>
                    <button
                      type="button"
                      onClick={() => void onRefreshRoles()}
                      className="text-[10px] text-ink-subtle hover:text-ink"
                    >
                      Refresh
                    </button>
                  </div>
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {selectedMember.roles.length === 0 ? (
                      <span className="text-xs text-ink-subtle">No roles assigned</span>
                    ) : (
                      selectedMember.roles.map((rId) => {
                        const r = roleMap.get(rId);
                        return (
                          <button
                            key={rId}
                            type="button"
                            disabled={actionBusy}
                            onClick={() =>
                              void runMemberAction(
                                () =>
                                  api
                                    .removeMemberRole(
                                      guildId,
                                      selectedMember.id,
                                      rId,
                                      modReason.trim() || undefined
                                    )
                                    .then(() => undefined),
                                `Removed ${r?.name ?? rId}`
                              )
                            }
                            className="inline-flex items-center gap-1 rounded border border-line bg-canvas px-1.5 py-0.5 text-[11px] text-ink-muted hover:border-danger/60 hover:text-danger"
                            title="Click to remove role"
                          >
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: r?.colorHex || '#7b8498' }}
                            />
                            <span className="max-w-[120px] truncate">{r?.name ?? rId}</span>
                            <X className="h-2.5 w-2.5" />
                          </button>
                        );
                      })
                    )}
                  </div>
                  <div className="flex gap-1.5">
                    <select
                      value={roleToAdd}
                      onChange={(e) => setRoleToAdd(e.target.value)}
                      className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                    >
                      <option value="">Add role...</option>
                      {roles
                        .filter(
                          (r) =>
                            !r.isEveryone &&
                            !r.managed &&
                            !selectedMember.roles.includes(r.id)
                        )
                        .map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      disabled={!roleToAdd || actionBusy}
                      onClick={() => {
                        const r = roleMap.get(roleToAdd);
                        void runMemberAction(
                          () =>
                            api
                              .addMemberRole(
                                guildId,
                                selectedMember.id,
                                roleToAdd,
                                modReason.trim() || undefined
                              )
                              .then(() => undefined),
                          `Added ${r?.name ?? 'role'}`
                        ).then(() => setRoleToAdd(''));
                      }}
                      className="rounded-md border border-line bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-surface-hover disabled:opacity-50"
                    >
                      Add
                    </button>
                  </div>
                </div>

                {/* Kick & Ban */}
                <div className="space-y-2 border-t border-line pt-3">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] text-ink-subtle">Purge on ban</label>
                    <select
                      value={banDeleteSeconds}
                      onChange={(e) => setBanDeleteSeconds(Number(e.target.value))}
                      className="rounded border border-line bg-canvas px-2 py-1 text-[11px] text-ink focus:border-accent focus:outline-none"
                    >
                      <option value={0}>Don&apos;t delete</option>
                      <option value={3600}>Last hour</option>
                      <option value={86400}>Last 24h</option>
                      <option value={604800}>Last 7 days</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => setConfirmState({ kind: 'kick', member: selectedMember })}
                      className="inline-flex items-center justify-center gap-1.5 rounded-md border border-line bg-canvas py-1.5 text-xs font-medium text-ink hover:border-warning/60 hover:text-warning disabled:opacity-50"
                    >
                      <UserMinus className="h-3.5 w-3.5" />
                      Kick
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => setConfirmState({ kind: 'ban', member: selectedMember })}
                      className="inline-flex items-center justify-center gap-1.5 rounded-md border border-danger/40 bg-danger/10 py-1.5 text-xs font-medium text-danger hover:bg-danger/20 disabled:opacity-50"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      Ban
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <p className="rounded-lg border border-dashed border-line p-4 text-center text-xs text-ink-subtle">
                Click any message author or search above to inspect roles, nickname, voice, timeouts, kick, or ban.
              </p>
            )}
          </div>
        )}

        {inspectorTab === 'bans' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-ink-muted tabular-nums">
                {bans.length} banned
              </span>
              <button
                type="button"
                onClick={() => void loadBans()}
                className="text-xs text-ink-subtle hover:text-ink"
              >
                Refresh
              </button>
            </div>
            {bansLoading ? (
              <div className="space-y-2">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="h-14 animate-pulse rounded-lg bg-canvas" />
                ))}
              </div>
            ) : bans.length === 0 ? (
              <p className="rounded-lg border border-dashed border-line p-4 text-center text-xs text-ink-subtle">
                No banned users.
              </p>
            ) : (
              <div className="space-y-2">
                {bans.map((entry) => (
                  <div
                    key={entry.userId}
                    className="flex items-start gap-2.5 rounded-lg border border-line bg-canvas p-2.5"
                  >
                    <AvatarCircle
                      src={entry.avatarUrl}
                      name={entry.globalName || entry.username}
                      size="sm"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-semibold text-ink">
                        {entry.globalName || entry.username}
                      </p>
                      <p className="truncate font-mono text-[10px] text-ink-subtle tabular-nums">
                        {entry.userId}
                      </p>
                      {entry.reason && (
                        <p className="mt-1 break-words text-[11px] text-ink-muted">
                          {entry.reason}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setConfirmState({ kind: 'unban', entry })}
                      className="shrink-0 rounded border border-line px-2 py-1 text-[11px] font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
                    >
                      Unban
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {inspectorTab === 'perms' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-ink-muted">
                {activeChannel ? `#${activeChannel.name}` : 'Channel'} overwrites
              </span>
              <button
                type="button"
                onClick={() => selectedChannelId && void loadPermissions(selectedChannelId)}
                className="text-xs text-ink-subtle hover:text-ink"
              >
                Refresh
              </button>
            </div>

            {permsLoading ? (
              <div className="space-y-2">
                {[0, 1].map((i) => (
                  <div key={i} className="h-10 animate-pulse rounded bg-canvas" />
                ))}
              </div>
            ) : (
              <div className="space-y-1.5">
                {overwrites.length === 0 ? (
                  <p className="text-xs text-ink-subtle">No explicit overwrites.</p>
                ) : (
                  overwrites.map((ow) => {
                    const role = ow.type === 'role' ? roleMap.get(ow.id) : null;
                    const label =
                      ow.type === 'role' ? role?.name ?? ow.id : `Member ${ow.id.slice(-4)}`;
                    const selected = editTargetId === ow.id;
                    return (
                      <div
                        key={ow.id}
                        className={`flex items-center justify-between rounded-md border px-2.5 py-1.5 text-xs ${
                          selected
                            ? 'border-accent bg-surface-elevated text-ink'
                            : 'border-line bg-canvas text-ink-muted'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => selectOverwrite(ow)}
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                        >
                          <Shield className="h-3 w-3 shrink-0 text-ink-subtle" />
                          <span className="truncate">{label}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteOverwrite(ow.id)}
                          title="Remove overwrite"
                          className="ml-2 rounded p-0.5 text-ink-subtle hover:text-danger"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            <div className="space-y-3 border-t border-line pt-3">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setEditTargetType('role');
                    setEditTargetId('');
                    setAllowBits(0n);
                    setDenyBits(0n);
                  }}
                  className={`rounded-md border py-1 text-xs font-medium ${
                    editTargetType === 'role'
                      ? 'border-accent bg-surface-elevated text-ink'
                      : 'border-line bg-canvas text-ink-muted'
                  }`}
                >
                  Role
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditTargetType('member');
                    setEditTargetId('');
                    setAllowBits(0n);
                    setDenyBits(0n);
                  }}
                  className={`rounded-md border py-1 text-xs font-medium ${
                    editTargetType === 'member'
                      ? 'border-accent bg-surface-elevated text-ink'
                      : 'border-line bg-canvas text-ink-muted'
                  }`}
                >
                  Member ID
                </button>
              </div>

              {editTargetType === 'role' ? (
                <select
                  value={editTargetId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setEditTargetId(id);
                    const existing = overwrites.find((ow) => ow.id === id);
                    setAllowBits(BigInt(existing?.allow ?? '0'));
                    setDenyBits(BigInt(existing?.deny ?? '0'));
                  }}
                  className="w-full rounded-md border border-line bg-canvas px-2 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                >
                  <option value="">Select role...</option>
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={editTargetId}
                  onChange={(e) => setEditTargetId(e.target.value)}
                  placeholder="User snowflake ID..."
                  className="w-full rounded-md border border-line bg-canvas px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
                />
              )}

              <div className="space-y-1.5">
                {PERMISSION_FLAGS.map((perm) => {
                  const isAllow = (allowBits & perm.bit) !== 0n;
                  const isDeny = (denyBits & perm.bit) !== 0n;
                  return (
                    <div
                      key={perm.key}
                      className="flex items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="truncate text-ink-muted">{perm.label}</span>
                      <div className="flex shrink-0 overflow-hidden rounded border border-line">
                        <button
                          type="button"
                          onClick={() => setPermState(perm.bit, 'deny')}
                          className={`px-2 py-0.5 font-medium ${
                            isDeny ? 'bg-danger text-white' : 'bg-canvas text-ink-subtle hover:text-ink'
                          }`}
                          title="Deny"
                        >
                          −
                        </button>
                        <button
                          type="button"
                          onClick={() => setPermState(perm.bit, 'neutral')}
                          className={`px-2 py-0.5 font-medium ${
                            !isAllow && !isDeny
                              ? 'bg-surface-elevated text-ink'
                              : 'bg-canvas text-ink-subtle hover:text-ink'
                          }`}
                          title="Neutral"
                        >
                          /
                        </button>
                        <button
                          type="button"
                          onClick={() => setPermState(perm.bit, 'allow')}
                          className={`px-2 py-0.5 font-medium ${
                            isAllow ? 'bg-success text-white' : 'bg-canvas text-ink-subtle hover:text-ink'
                          }`}
                          title="Allow"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={savingPerms || !selectedChannelId}
                onClick={() => void handleSaveOverwrite()}
                className="w-full rounded-md bg-accent py-2 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {savingPerms ? 'Saving...' : 'Save Overwrite'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="relative flex h-[calc(100vh-3.75rem)] w-full overflow-hidden border-t border-line bg-canvas">
      {/* Desktop Channels Sidebar */}
      <div className="hidden w-60 shrink-0 border-r border-line lg:block">{channelSidebar}</div>

      {/* Mobile Channels Overlay */}
      {showChannelsMobile && (
        <div
          className="fixed inset-0 z-40 flex lg:hidden"
          onClick={() => setShowChannelsMobile(false)}
        >
          <div className="fixed inset-0 bg-black/60" />
          <div
            className="relative z-10 h-full w-64 border-r border-line-strong"
            onClick={(e) => e.stopPropagation()}
          >
            {channelSidebar}
          </div>
        </div>
      )}

      {/* Center Live Message Feed */}
      <div className="flex min-w-0 flex-1 flex-col bg-canvas">
        {/* Channel Header */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-surface/60 px-3 py-2.5 sm:px-4">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setShowChannelsMobile(true)}
              className="rounded-md p-1 text-ink-muted hover:bg-surface-hover hover:text-ink lg:hidden"
              aria-label="Open channels"
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            {activeChannel && <ChannelIcon type={activeChannel.type} className="h-4 w-4 text-ink-subtle" />}
            <h2 className="truncate text-sm font-semibold text-ink">
              {activeChannel ? activeChannel.name : 'Select a channel'}
            </h2>
            {activeChannel?.topic && (
              <span className="hidden truncate border-l border-line pl-2.5 text-xs text-ink-subtle md:inline">
                {activeChannel.topic}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isReadableChannel && (
              <>
                <button
                  type="button"
                  onClick={() => setLivePolling((v) => !v)}
                  title={livePolling ? 'Pause live updates' : 'Resume live updates'}
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors ${
                    livePolling
                      ? 'border-line bg-surface-elevated text-ink'
                      : 'border-line bg-canvas text-ink-subtle hover:text-ink'
                  }`}
                >
                  {livePolling ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                  <span className="hidden sm:inline">{livePolling ? 'Live' : 'Paused'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => selectedChannelId && void loadMessages(selectedChannelId)}
                  title="Refresh messages"
                  className="rounded-md border border-line bg-surface p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${messagesLoading ? 'animate-spin' : ''}`} />
                </button>

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setPurgeOpen((v) => !v)}
                    title="Bulk delete recent messages"
                    className="rounded-md border border-line bg-surface p-1.5 text-ink-muted hover:border-danger/50 hover:text-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                  {purgeOpen && (
                    <div className="absolute right-0 top-9 z-20 w-52 rounded-lg border border-line-strong bg-surface-elevated p-3 shadow-xl">
                      <p className="mb-2 text-xs font-medium text-ink">Purge recent messages</p>
                      <select
                        value={purgeCount}
                        onChange={(e) => setPurgeCount(Number(e.target.value))}
                        className="mb-2.5 w-full rounded border border-line bg-canvas px-2 py-1 text-xs text-ink"
                      >
                        {[5, 10, 25, 50, 100].map((n) => (
                          <option key={n} value={n}>
                            Last {n} messages
                          </option>
                        ))}
                      </select>
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => setPurgeOpen(false)}
                          className="rounded px-2 py-1 text-xs text-ink-muted hover:text-ink"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={purging}
                          onClick={() => setConfirmState({ kind: 'purge', count: purgeCount })}
                          className="rounded bg-danger px-2.5 py-1 text-xs font-medium text-white hover:opacity-90"
                        >
                          Purge
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            <button
              type="button"
              onClick={() => setInspectorOpen((v) => !v)}
              title={inspectorOpen ? 'Hide inspector' : 'Show inspector'}
              className={`rounded-md border p-1.5 transition-colors ${
                inspectorOpen
                  ? 'border-accent/50 bg-surface-elevated text-ink'
                  : 'border-line bg-surface text-ink-muted hover:bg-surface-hover hover:text-ink'
              }`}
            >
              <PanelRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Message Feed */}
        <div
          ref={feedRef}
          onScroll={handleFeedScroll}
          className="flex-1 overflow-y-auto px-3 py-4 sm:px-5"
        >
          {!activeChannel ? (
            <p className="py-12 text-center text-sm text-ink-subtle">
              Pick a channel from the left to read messages and send replies.
            </p>
          ) : !isReadableChannel ? (
            <div className="mx-auto max-w-md rounded-xl border border-line bg-surface p-6 text-center">
              <ChannelIcon type={activeChannel.type} className="mx-auto mb-2 h-6 w-6 text-ink-subtle" />
              <p className="text-sm font-medium text-ink">{activeChannel.name}</p>
              <p className="mt-1 text-xs text-ink-muted">
                {activeChannel.typeLabel} channels don&apos;t have a standard message feed. You can still inspect and edit channel permissions in the right panel.
              </p>
            </div>
          ) : messagesError ? (
            <div className="mx-auto max-w-md rounded-xl border border-danger/30 bg-surface p-5 text-center">
              <p className="text-xs font-medium text-danger">{messagesError}</p>
              <button
                type="button"
                onClick={() => void loadMessages(selectedChannelId)}
                className="mt-3 rounded-md border border-line px-3 py-1.5 text-xs text-ink hover:bg-surface-hover"
              >
                Retry
              </button>
            </div>
          ) : messagesLoading && messages.length === 0 ? (
            <div className="space-y-4">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="flex gap-3">
                  <div className="h-9 w-9 shrink-0 animate-pulse rounded-full bg-surface" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-36 animate-pulse rounded bg-surface" />
                    <div className="h-4 w-3/4 animate-pulse rounded bg-surface" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-1">
              {messages.length >= 50 && (
                <div className="mb-3 text-center">
                  <button
                    type="button"
                    disabled={loadingOlder}
                    onClick={() => void loadOlderMessages()}
                    className="rounded-md border border-line bg-surface px-3 py-1 text-xs text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
                  >
                    {loadingOlder ? 'Loading...' : 'Load older messages'}
                  </button>
                </div>
              )}

              {messages.length === 0 && (
                <p className="py-12 text-center text-xs text-ink-subtle">
                  No messages in this channel yet.
                </p>
              )}

              {messages.map((msg) => {
                const displayName = msg.author.globalName || msg.author.username;
                const isOwnBot = bot && msg.author.id === bot.id;
                return (
                  <article
                    key={msg.id}
                    className="group relative flex gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-surface/80"
                  >
                    <button
                      type="button"
                      onClick={() => void inspectMember(msg.author.id)}
                      className="mt-0.5 shrink-0 self-start"
                      title={`Inspect ${displayName}`}
                    >
                      <AvatarCircle src={msg.author.avatarUrl} name={displayName} />
                    </button>

                    <div className="min-w-0 flex-1">
                      {msg.referencedMessage && (
                        <div className="mb-1 flex items-center gap-1.5 text-[11px] text-ink-subtle">
                          <CornerUpLeft className="h-3 w-3 shrink-0" />
                          <span className="font-medium text-ink-muted">
                            {msg.referencedMessage.authorName}
                          </span>
                          <span className="truncate">{msg.referencedMessage.content || 'attachment'}</span>
                        </div>
                      )}

                      <div className="flex flex-wrap items-baseline gap-2">
                        <button
                          type="button"
                          onClick={() => void inspectMember(msg.author.id)}
                          className={`text-[13px] font-semibold hover:underline ${
                            isOwnBot ? 'text-accent' : 'text-ink'
                          }`}
                        >
                          {displayName}
                        </button>
                        {msg.author.bot && (
                          <span className="rounded bg-accent/20 px-1 py-0.5 text-[9px] font-semibold tracking-wide text-accent uppercase">
                            Bot
                          </span>
                        )}
                        <span className="font-mono text-[10px] text-ink-subtle tabular-nums">
                          {formatTimestamp(msg.timestamp)}
                        </span>
                        {msg.editedTimestamp && (
                          <span className="text-[10px] text-ink-subtle">(edited)</span>
                        )}
                        {msg.pinned && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-warning">
                            <Pin className="h-2.5 w-2.5" />
                            Pinned
                          </span>
                        )}
                      </div>

                      {msg.content && <div className="mt-0.5">{renderMessageContent(msg.content)}</div>}

                      {/* Attachments */}
                      {msg.attachments.length > 0 && (
                        <div className="mt-2 flex flex-col gap-2">
                          {msg.attachments.map((att) => {
                            const safeUrl = isSafeHttpUrl(att.url);
                            if (!safeUrl) return null;
                            const ct = (att.contentType || '').toLowerCase();
                            const isImg =
                              ct.startsWith('image/') || DIRECT_IMAGE_RE.test(att.filename);
                            const isVideo =
                              ct.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(att.filename);
                            const isAudio =
                              ct.startsWith('audio/') || /\.(mp3|wav|ogg|m4a)$/i.test(att.filename);

                            if (isImg) {
                              return (
                                <SafeImage
                                  key={att.id}
                                  src={safeUrl}
                                  alt={att.filename}
                                  className="max-h-80 max-w-full rounded-lg border border-line bg-canvas object-contain"
                                />
                              );
                            }
                            if (isVideo) {
                              return (
                                <video
                                  key={att.id}
                                  src={safeUrl}
                                  controls
                                  className="max-h-80 max-w-md rounded-lg border border-line bg-black"
                                />
                              );
                            }
                            if (isAudio) {
                              return (
                                <audio key={att.id} src={safeUrl} controls className="max-w-sm" />
                              );
                            }
                            return (
                              <a
                                key={att.id}
                                href={safeUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex max-w-xs items-center gap-2 rounded-lg border border-line bg-surface-elevated px-3 py-2 text-xs text-ink hover:border-line-strong"
                              >
                                <FileIcon className="h-4 w-4 shrink-0 text-ink-subtle" />
                                <span className="truncate">{att.filename}</span>
                                <span className="shrink-0 font-mono text-[10px] text-ink-subtle tabular-nums">
                                  {formatBytes(att.size)}
                                </span>
                                <Download className="h-3.5 w-3.5 shrink-0 text-ink-subtle" />
                              </a>
                            );
                          })}
                        </div>
                      )}

                      {/* Embeds */}
                      {msg.embeds.length > 0 && (
                        <div className="mt-2 space-y-2">
                          {msg.embeds.map((emb, idx) => {
                            const safeUrl = isSafeHttpUrl(emb.url);
                            const safeVideo = isSafeHttpUrl(emb.videoUrl);
                            const isGifEmbed =
                              emb.type === 'gifv' || emb.type === 'image' || emb.type === 'video';
                            return (
                              <div
                                key={`${msg.id}-emb-${idx}`}
                                className="max-w-lg rounded-lg border border-line bg-surface p-3"
                                style={{
                                  borderLeftWidth: '3px',
                                  borderLeftColor: emb.colorHex || '#5865f2',
                                }}
                              >
                                {emb.authorName && (
                                  <p className="mb-1 text-[11px] font-medium text-ink-muted">
                                    {emb.authorName}
                                  </p>
                                )}
                                {emb.title &&
                                  (safeUrl ? (
                                    <a
                                      href={safeUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="block text-sm font-semibold text-accent hover:underline"
                                    >
                                      {emb.title}
                                    </a>
                                  ) : (
                                    <p className="text-sm font-semibold text-ink">{emb.title}</p>
                                  ))}
                                {emb.description && (
                                  <p className="mt-1 whitespace-pre-wrap break-words text-xs text-ink-muted">
                                    {emb.description}
                                  </p>
                                )}
                                {emb.imageUrl && (
                                  <SafeImage
                                    src={emb.imageUrl}
                                    alt={emb.title || 'Embed image'}
                                    className="mt-2 max-h-72 max-w-full rounded-md object-contain"
                                  />
                                )}
                                {!emb.imageUrl && emb.thumbnailUrl && (
                                  <SafeImage
                                    src={emb.thumbnailUrl}
                                    alt={emb.title || 'Embed preview'}
                                    className={`mt-2 max-w-full rounded-md object-contain ${
                                      isGifEmbed ? 'max-h-72' : 'max-h-24'
                                    }`}
                                  />
                                )}
                                {safeVideo && emb.type === 'gifv' && (
                                  <video
                                    src={safeVideo}
                                    autoPlay
                                    loop
                                    muted
                                    playsInline
                                    className="mt-2 max-h-72 max-w-full rounded-md"
                                  />
                                )}
                                {emb.footerText && (
                                  <p className="mt-2 text-[10px] text-ink-subtle">
                                    {emb.footerText}
                                  </p>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* Reactions */}
                      {msg.reactions.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {msg.reactions.map((r, idx) => (
                            <button
                              key={`${r.emojiId ?? r.emojiName}-${idx}`}
                              type="button"
                              onClick={() =>
                                !r.emojiId && void handleReact(msg, r.emojiName)
                              }
                              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] tabular-nums ${
                                r.me
                                  ? 'border-accent/50 bg-accent/15 text-ink'
                                  : 'border-line bg-surface-elevated text-ink-muted hover:border-line-strong'
                              }`}
                            >
                              {r.emojiId ? (
                                <img
                                  src={`https://cdn.discordapp.com/emojis/${r.emojiId}.${
                                    r.animated ? 'gif' : 'png'
                                  }?size=32`}
                                  alt={r.emojiName}
                                  referrerPolicy="no-referrer"
                                  className="h-3.5 w-3.5"
                                />
                              ) : (
                                <span>{r.emojiName}</span>
                              )}
                              <span>{r.count}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Hover Action Toolbar */}
                    <div className="absolute right-2 top-1 hidden items-center gap-0.5 rounded-md border border-line bg-surface-elevated p-0.5 shadow-md group-hover:flex">
                      <button
                        type="button"
                        onClick={() => setReplyTo(msg)}
                        title="Reply"
                        className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
                      >
                        <CornerUpLeft className="h-3.5 w-3.5" />
                      </button>
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() =>
                            setReactPickerFor((prev) => (prev === msg.id ? null : msg.id))
                          }
                          title="Add reaction"
                          className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
                        >
                          <SmilePlus className="h-3.5 w-3.5" />
                        </button>
                        {reactPickerFor === msg.id && (
                          <div className="absolute right-0 top-7 z-20 flex gap-1 rounded-md border border-line-strong bg-surface-elevated p-1 shadow-xl">
                            {QUICK_REACTIONS.map((emoji) => (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => void handleReact(msg, emoji)}
                                className="rounded px-1.5 py-0.5 text-sm hover:bg-surface-hover"
                              >
                                {emoji}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleTogglePin(msg)}
                        title={msg.pinned ? 'Unpin message' : 'Pin message'}
                        className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
                      >
                        {msg.pinned ? (
                          <PinOff className="h-3.5 w-3.5" />
                        ) : (
                          <Pin className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void inspectMember(msg.author.id)}
                        title="Moderate author"
                        className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
                      >
                        <UserCheck className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmState({ kind: 'delete_message', message: msg })}
                        title="Delete message"
                        className="rounded p-1 text-ink-muted hover:bg-surface-hover hover:text-danger"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Composer */}
        {isReadableChannel && (
          <div className="shrink-0 border-t border-line bg-surface/70 px-3 py-3 sm:px-4">
            {/* Reply Preview */}
            {replyTo && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-md border border-line bg-canvas px-3 py-1.5 text-xs">
                <span className="min-w-0 truncate text-ink-muted">
                  Replying to{' '}
                  <strong className="text-ink">
                    {replyTo.author.globalName || replyTo.author.username}
                  </strong>
                  : {replyTo.content || 'attachment'}
                </span>
                <button
                  type="button"
                  onClick={() => setReplyTo(null)}
                  className="text-ink-subtle hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Attached Media Previews */}
            {(attachment || mediaUrlAttached) && (
              <div className="mb-2 flex flex-wrap gap-2">
                {attachment && (
                  <div className="flex items-center gap-2 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs">
                    {attachment.previewUrl ? (
                      <img
                        src={attachment.previewUrl}
                        alt={attachment.filename}
                        className="h-10 w-10 rounded object-cover"
                      />
                    ) : (
                      <FileIcon className="h-5 w-5 text-ink-subtle" />
                    )}
                    <div className="min-w-0">
                      <p className="max-w-[160px] truncate font-medium text-ink">
                        {attachment.filename}
                      </p>
                      <p className="font-mono text-[10px] text-ink-subtle tabular-nums">
                        {formatBytes(attachment.size)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAttachment(null)}
                      className="text-ink-subtle hover:text-danger"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                {mediaUrlAttached && (
                  <div className="flex items-center gap-2 rounded-lg border border-line bg-canvas px-2.5 py-1.5 text-xs">
                    <SafeImage
                      src={mediaUrlAttached}
                      alt="GIF preview"
                      className="h-10 w-10 rounded object-cover"
                    />
                    <span className="max-w-[200px] truncate text-ink-muted">
                      {mediaUrlAttached}
                    </span>
                    <button
                      type="button"
                      onClick={() => setMediaUrlAttached(null)}
                      className="text-ink-subtle hover:text-danger"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* GIF / Media URL Popover */}
            {mediaPanelOpen && (
              <div className="mb-2 space-y-2 rounded-lg border border-line-strong bg-surface-elevated p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-ink">Attach GIF or Media URL</span>
                  <button
                    type="button"
                    onClick={() => setMediaPanelOpen(false)}
                    className="text-ink-subtle hover:text-ink"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <input
                  type="url"
                  value={mediaUrlInput}
                  onChange={(e) => setMediaUrlInput(e.target.value)}
                  placeholder="https://... (.gif, .png, .jpg, .webp, Tenor, Giphy)"
                  className="w-full rounded-md border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-3 text-[11px] text-ink-muted">
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="radio"
                        checked={mediaMode === 'embed'}
                        onChange={() => setMediaMode('embed')}
                      />
                      Embed image / GIF
                    </label>
                    <label className="inline-flex items-center gap-1.5">
                      <input
                        type="radio"
                        checked={mediaMode === 'link'}
                        onChange={() => setMediaMode('link')}
                      />
                      Paste raw link (Tenor/Giphy)
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={applyMediaUrl}
                    className="rounded-md bg-accent px-3 py-1 text-xs font-medium text-white hover:bg-accent-hover"
                  >
                    Attach
                  </button>
                </div>
              </div>
            )}

            {/* Optional Embed Builder */}
            {embedPanelOpen && (
              <div className="mb-2 grid gap-2 rounded-lg border border-line-strong bg-surface-elevated p-3 sm:grid-cols-3">
                <input
                  type="text"
                  value={embedTitle}
                  onChange={(e) => setEmbedTitle(e.target.value)}
                  placeholder="Embed title..."
                  className="rounded-md border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none sm:col-span-2"
                />
                <div className="flex items-center gap-1.5">
                  <input
                    type="color"
                    value={embedColorHex}
                    onChange={(e) => setEmbedColorHex(e.target.value)}
                    className="h-7 w-9 cursor-pointer rounded border border-line bg-canvas p-0.5"
                  />
                  <input
                    type="text"
                    value={embedColorHex}
                    onChange={(e) => setEmbedColorHex(e.target.value)}
                    className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-2 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none"
                  />
                </div>
                <textarea
                  value={embedDescription}
                  onChange={(e) => setEmbedDescription(e.target.value)}
                  rows={2}
                  placeholder="Embed description..."
                  className="rounded-md border border-line bg-canvas px-2.5 py-1.5 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none sm:col-span-3"
                />
              </div>
            )}

            {/* Input Row */}
            <div className="flex items-end gap-2">
              <div className="flex shrink-0 items-center gap-1 pb-1">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*,video/*,audio/*,.gif,.webp,.png,.jpg,.jpeg,.mp4,.webm,.mov,.mp3,.wav,.pdf"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="Upload image, GIF, video, or file (max 8 MB)"
                  className="rounded-md border border-line bg-canvas p-2 text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <ImageIcon className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setMediaPanelOpen((v) => !v)}
                  title="Attach GIF or media URL"
                  className={`rounded-md border p-2 transition-colors ${
                    mediaPanelOpen
                      ? 'border-accent bg-surface-elevated text-ink'
                      : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover hover:text-ink'
                  }`}
                >
                  <Link2 className="h-4 w-4" />
                </button>
              </div>

              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={handleComposerKeyDown}
                rows={1}
                placeholder={`Message #${activeChannel?.name ?? 'channel'} as Strong Bot...`}
                className="max-h-36 min-h-[38px] flex-1 resize-y rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
              />

              <button
                type="button"
                disabled={sending}
                onClick={() => void handleSend()}
                className="inline-flex h-[38px] shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Send</span>
              </button>
            </div>

            <div className="mt-1.5 flex items-center justify-between text-[11px] text-ink-subtle">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setEmbedPanelOpen((v) => !v)}
                  className="hover:text-ink"
                >
                  {embedPanelOpen ? 'Hide embed' : 'Add embed'}
                </button>
                <label className="inline-flex cursor-pointer items-center gap-1.5 hover:text-ink">
                  <input
                    type="checkbox"
                    checked={allowEveryone}
                    onChange={(e) => setAllowEveryone(e.target.checked)}
                  />
                  Allow @everyone
                </label>
              </div>
              <span className="hidden sm:inline">Enter to send · Shift+Enter newline · 8 MB max</span>
            </div>
          </div>
        )}
      </div>

      {/* Desktop Right Inspector */}
      {inspectorOpen && (
        <div className="hidden w-80 shrink-0 border-l border-line xl:block">{inspectorPanel}</div>
      )}

      {/* Tablet / Mobile Right Inspector Overlay */}
      {inspectorOpen && (
        <div
          className="fixed inset-0 z-40 flex justify-end xl:hidden"
          onClick={() => setInspectorOpen(false)}
        >
          <div className="fixed inset-0 bg-black/60" />
          <div
            className="relative z-10 h-full w-80 max-w-full border-l border-line-strong"
            onClick={(e) => e.stopPropagation()}
          >
            {inspectorPanel}
          </div>
        </div>
      )}

      {/* Create Channel Modal */}
      {createChannelModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
          onClick={() => setCreateChannelModal(false)}
        >
          <form
            onSubmit={(e) => void handleCreateChannel(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm space-y-4 rounded-xl border border-line-strong bg-surface p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink">Create Channel</h3>
              <button
                type="button"
                onClick={() => setCreateChannelModal(false)}
                className="text-ink-subtle hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs text-ink-muted">Name</label>
                <input
                  type="text"
                  required
                  value={newChannelName}
                  onChange={(e) => setNewChannelName(e.target.value)}
                  placeholder="e.g. general-chat"
                  className="w-full rounded-md border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-ink-muted">Type</label>
                <select
                  value={newChannelType}
                  onChange={(e) => setNewChannelType(Number(e.target.value))}
                  className="w-full rounded-md border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                >
                  <option value={0}>Text</option>
                  <option value={5}>Announcement</option>
                  <option value={2}>Voice</option>
                  <option value={15}>Forum</option>
                  <option value={4}>Category</option>
                </select>
              </div>
              {newChannelType !== 4 && (
                <div>
                  <label className="mb-1 block text-xs text-ink-muted">Category (optional)</label>
                  <select
                    value={newChannelParent}
                    onChange={(e) => setNewChannelParent(e.target.value)}
                    className="w-full rounded-md border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
                  >
                    <option value="">None</option>
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreateChannelModal(false)}
                className="rounded-md border border-line px-3 py-1.5 text-xs text-ink-muted hover:text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingChannel}
                className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {creatingChannel ? 'Creating...' : 'Create'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Dialog */}
      <ConfirmDialog
        open={Boolean(confirmState)}
        title={
          confirmState?.kind === 'delete_message'
            ? 'Delete message?'
            : confirmState?.kind === 'kick'
              ? `Kick ${confirmState.member.username}?`
              : confirmState?.kind === 'ban'
                ? `Ban ${confirmState.member.username}?`
                : confirmState?.kind === 'purge'
                  ? `Purge last ${confirmState.count} messages?`
                  : confirmState?.kind === 'unban'
                    ? `Unban ${confirmState.entry.username}?`
                    : ''
        }
        description={
          confirmState?.kind === 'delete_message'
            ? 'This permanently removes the message from Discord.'
            : confirmState?.kind === 'kick'
              ? 'This removes the member from the server. They can rejoin with a valid invite.'
              : confirmState?.kind === 'ban'
                ? 'This permanently bans the user from the server until unbanned.'
                : confirmState?.kind === 'purge'
                  ? 'Discord only allows bulk deleting messages newer than 14 days.'
                  : 'This allows the user to rejoin the server.'
        }
        confirmLabel={
          confirmState?.kind === 'kick'
            ? 'Kick'
            : confirmState?.kind === 'ban'
              ? 'Ban'
              : confirmState?.kind === 'purge'
                ? 'Purge'
                : confirmState?.kind === 'unban'
                  ? 'Unban'
                  : 'Delete'
        }
        busy={actionBusy}
        onConfirm={() => void handleConfirmAction()}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
}
