import type {
  ChannelOverwrite,
  ConnectionStatus,
  DiscordMessage,
  GuardConfig,
  GuardSnapshot,
  GuardVerdict,
  GuildBanEntry,
  GuildChannel,
  GuildEmojisResponse,
  GuildMemberDetail,
  GuildRole,
  HelpdeskConfig,
  HelpdeskPlan,
  HelpdeskSnapshot,
  MemberSearchResult,
  OversightConfig,
  OversightSnapshot,
  OversightVerdict,
  SendMessagePayload,
} from '../types';

class ApiError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  const method = (options.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    headers.set('X-Requested-With', 'GuildDesk');
    if (options.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
  }

  const res = await fetch(url, { ...options, headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;

  if (!res.ok) {
    const message = typeof data.error === 'string' ? data.error : `Request failed (HTTP ${res.status})`;
    const code = typeof data.code === 'string' ? data.code : undefined;
    throw new ApiError(res.status, message, code);
  }

  return data as T;
}

export const api = {
  getStatus: () => request<ConnectionStatus>('/api/discord/status'),

  getEmojis: (guildId: string) =>
    request<GuildEmojisResponse>(`/api/discord/guilds/${encodeURIComponent(guildId)}/emojis`),

  uploadEmoji: (guildId: string, payload: { name: string; image: string; roles: string[] }) =>
    request<{ id: string; name: string; animated: boolean }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/emojis`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  updateEmoji: (guildId: string, emojiId: string, payload: { name?: string; roles?: string[] }) =>
    request<{ id: string; name: string; roles: string[] }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/emojis/${encodeURIComponent(emojiId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  deleteEmoji: (guildId: string, emojiId: string) =>
    request<{ deleted: boolean; id: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/emojis/${encodeURIComponent(emojiId)}`,
      { method: 'DELETE' }
    ),

  getChannels: (guildId: string) =>
    request<{ channels: GuildChannel[] }>(`/api/discord/guilds/${encodeURIComponent(guildId)}/channels`),

  createChannel: (
    guildId: string,
    payload: { name: string; type: number; parentId?: string | null; topic?: string }
  ) =>
    request<{ id: string; name: string; type: number }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/channels`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  updateChannel: (
    channelId: string,
    payload: { name?: string; topic?: string; nsfw?: boolean; rateLimitPerUser?: number; parentId?: string | null }
  ) =>
    request<{ id: string; name: string; topic: string | null }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  deleteChannel: (channelId: string) =>
    request<{ deleted: boolean; id: string }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}`,
      { method: 'DELETE' }
    ),

  getRoles: (guildId: string) =>
    request<{ roles: GuildRole[] }>(`/api/discord/guilds/${encodeURIComponent(guildId)}/roles`),

  createRole: (
    guildId: string,
    payload: { name: string; color: number; hoist: boolean; mentionable: boolean; permissions?: string }
  ) =>
    request<{ id: string; name: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/roles`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  updateRole: (
    guildId: string,
    roleId: string,
    payload: { name?: string; color?: number; hoist?: boolean; mentionable?: boolean; permissions?: string }
  ) =>
    request<{ id: string; name: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/roles/${encodeURIComponent(roleId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  deleteRole: (guildId: string, roleId: string) =>
    request<{ deleted: boolean; id: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/roles/${encodeURIComponent(roleId)}`,
      { method: 'DELETE' }
    ),

  sendMessage: (channelId: string, payload: SendMessagePayload) =>
    request<{ id: string; channelId: string; reactions?: string[] }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}/messages`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getMessages: (channelId: string, opts?: { limit?: number; before?: string; after?: string }) => {
    const qs = new URLSearchParams();
    if (opts?.limit) qs.set('limit', String(opts.limit));
    if (opts?.before) qs.set('before', opts.before);
    if (opts?.after) qs.set('after', opts.after);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ messages: DiscordMessage[] }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}/messages${suffix}`
    );
  },

  editMessage: (channelId: string, messageId: string, content: string) =>
    request<{ id: string; content: string }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
      { method: 'PATCH', body: JSON.stringify({ content }) }
    ),

  deleteMessage: (channelId: string, messageId: string, reason?: string) =>
    request<{ deleted: boolean; id: string }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
      { method: 'DELETE', body: JSON.stringify({ reason }) }
    ),

  bulkDeleteMessages: (channelId: string, count: number, reason?: string) =>
    request<{ deletedCount: number }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}/messages/bulk-delete`,
      { method: 'POST', body: JSON.stringify({ count, reason }) }
    ),

  pinMessage: (channelId: string, messageId: string) =>
    request<{ pinned: boolean; id: string }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}/pins/${encodeURIComponent(messageId)}`,
      { method: 'PUT' }
    ),

  unpinMessage: (channelId: string, messageId: string) =>
    request<{ pinned: boolean; id: string }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}/pins/${encodeURIComponent(messageId)}`,
      { method: 'DELETE' }
    ),

  addReaction: (channelId: string, messageId: string, emoji: string) =>
    request<{ reacted: boolean; emoji: string }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}/reactions/${encodeURIComponent(emoji)}`,
      { method: 'PUT' }
    ),

  getChannelPermissions: (channelId: string) =>
    request<{ channelId: string; overwrites: ChannelOverwrite[] }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}/permissions`
    ),

  setChannelPermission: (
    channelId: string,
    overwriteId: string,
    payload: { type: 'role' | 'member'; allow: string; deny: string; reason?: string }
  ) =>
    request<{ updated: boolean; overwriteId: string }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}/permissions/${encodeURIComponent(overwriteId)}`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),

  deleteChannelPermission: (channelId: string, overwriteId: string, reason?: string) =>
    request<{ deleted: boolean; overwriteId: string }>(
      `/api/discord/channels/${encodeURIComponent(channelId)}/permissions/${encodeURIComponent(overwriteId)}`,
      { method: 'DELETE', body: JSON.stringify({ reason }) }
    ),

  searchMembers: (guildId: string, query: string) =>
    request<{ ownerId: string | null; members: MemberSearchResult[] }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/members/search?q=${encodeURIComponent(query)}`
    ),

  getMember: (guildId: string, userId: string) =>
    request<GuildMemberDetail>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}`
    ),

  updateMember: (
    guildId: string,
    userId: string,
    payload: { nick?: string | null; mute?: boolean; deaf?: boolean; channelId?: string | null; reason?: string }
  ) =>
    request<{ updated: boolean; userId: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  addMemberRole: (guildId: string, userId: string, roleId: string, reason?: string) =>
    request<{ added: boolean; userId: string; roleId: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}/roles/${encodeURIComponent(roleId)}`,
      { method: 'PUT', body: JSON.stringify({ reason }) }
    ),

  removeMemberRole: (guildId: string, userId: string, roleId: string, reason?: string) =>
    request<{ removed: boolean; userId: string; roleId: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}/roles/${encodeURIComponent(roleId)}`,
      { method: 'DELETE', body: JSON.stringify({ reason }) }
    ),

  timeoutMember: (guildId: string, userId: string, minutes: number | null, reason?: string) =>
    request<{ updated: boolean; userId: string; timeoutUntil: string | null }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}/timeout`,
      { method: 'POST', body: JSON.stringify({ minutes, reason }) }
    ),

  kickMember: (guildId: string, userId: string, reason?: string) =>
    request<{ kicked: boolean; userId: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}/kick`,
      { method: 'POST', body: JSON.stringify({ reason }) }
    ),

  banMember: (
    guildId: string,
    userId: string,
    payload: { deleteMessageSeconds?: number; reason?: string }
  ) =>
    request<{ banned: boolean; userId: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}/ban`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  getBans: (guildId: string) =>
    request<{ bans: GuildBanEntry[] }>(`/api/discord/guilds/${encodeURIComponent(guildId)}/bans`),

  unbanMember: (guildId: string, userId: string, reason?: string) =>
    request<{ unbanned: boolean; userId: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/bans/${encodeURIComponent(userId)}`,
      { method: 'DELETE', body: JSON.stringify({ reason }) }
    ),

  getGuard: (guildId: string) =>
    request<GuardSnapshot>(`/api/discord/guilds/${encodeURIComponent(guildId)}/guard`),

  updateGuard: (guildId: string, payload: Partial<GuardConfig>) =>
    request<{ config: GuardConfig }>(`/api/discord/guilds/${encodeURIComponent(guildId)}/guard`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  reconnectGuard: (guildId: string) =>
    request<{ ok: boolean }>(`/api/discord/guilds/${encodeURIComponent(guildId)}/guard/reconnect`, {
      method: 'POST',
    }),

  testGuard: (
    guildId: string,
    payload: {
      message: string;
      authorName?: string;
      contextMessages?: Array<{ author: string; content: string; isBot?: boolean }>;
    }
  ) =>
    request<{ verdict: GuardVerdict }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/guard/test`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  clearGuardWarnings: (guildId: string, userId: string) =>
    request<{ cleared: boolean; userId: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/guard/warnings/${encodeURIComponent(userId)}`,
      { method: 'DELETE' }
    ),

  getOversight: (guildId: string) =>
    request<OversightSnapshot>(`/api/discord/guilds/${encodeURIComponent(guildId)}/oversight`),

  updateOversight: (guildId: string, payload: Partial<OversightConfig>) =>
    request<{ config: OversightConfig }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/oversight`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  testOversight: (
    guildId: string,
    payload: { actionLabel: string; explanation: string; auditReason?: string; attempt?: number }
  ) =>
    request<{ verdict: OversightVerdict }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/oversight/test`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  dismissOversightCase: (guildId: string, caseId: string) =>
    request<{ dismissed: boolean; caseId: string }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/oversight/cases/${encodeURIComponent(caseId)}/dismiss`,
      { method: 'POST' }
    ),

  getHelpdesk: (guildId: string) =>
    request<HelpdeskSnapshot>(`/api/discord/guilds/${encodeURIComponent(guildId)}/helpdesk`),

  updateHelpdesk: (guildId: string, payload: Partial<HelpdeskConfig>) =>
    request<{ config: HelpdeskConfig }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/helpdesk`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  testHelpdesk: (guildId: string, query: string) =>
    request<{ plan: HelpdeskPlan }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/helpdesk/test`,
      { method: 'POST', body: JSON.stringify({ query }) }
    ),
};
