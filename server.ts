import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  analyzeMessageContext,
  clearUserWarnings,
  getGuardAi,
  getGuildGuardSnapshot,
  oversightDeps,
  retryBotGuardConnection,
  startBotGuard,
  stopBotGuard,
  updateGuildGuardConfig,
  type ContextMessageInput,
} from './botGuard';
import {
  dismissOversightCase,
  evaluateModeratorExplanation,
  getGuildOversightSnapshot,
  updateGuildOversightConfig,
} from './modOversight';
import {
  getGuildHelpdeskSnapshot,
  runDryPlanTest,
  updateGuildHelpdeskConfig,
} from './staffHelpdesk';
import { generateTribunalCharge, judgeTribunalDefense } from './tribunal';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DISCORD_API_BASE = 'https://discord.com/api/v10';
const DISCORD_EPOCH = 1420070400000n;
const SNOWFLAKE_RE = /^\d{17,20}$/;
const EMOJI_NAME_RE = /^[a-zA-Z0-9_]{2,32}$/;
const MAX_EMOJI_BYTES = 256 * 1024;
const ALLOWED_IMAGE_DATA_URI_RE = /^data:image\/(png|jpeg|gif);base64,([A-Za-z0-9+/]+={0,2})$/;

const EMOJI_LIMIT_BY_TIER: Record<number, number> = {
  0: 50,
  1: 100,
  2: 150,
  3: 250,
};

const CHANNEL_TYPE_LABELS: Record<number, string> = {
  0: 'Text',
  2: 'Voice',
  4: 'Category',
  5: 'Announcement',
  10: 'Announcement Thread',
  11: 'Public Thread',
  12: 'Private Thread',
  13: 'Stage',
  14: 'Directory',
  15: 'Forum',
  16: 'Media',
};

class DiscordApiError extends Error {
  status: number;
  code: string;
  retryAfter?: number;

  constructor(status: number, message: string, code = 'DISCORD_API_ERROR', retryAfter?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function getBotToken(): string | null {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  return token && token.length > 0 ? token : null;
}

function getDefaultGuildId(): string | null {
  const gid = process.env.GUILD_ID?.trim();
  return gid && SNOWFLAKE_RE.test(gid) ? gid : null;
}

function snowflakeToIso(id: string): string {
  try {
    const ms = (BigInt(id) >> 22n) + DISCORD_EPOCH;
    return new Date(Number(ms)).toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

function colorToHex(color: number): string {
  if (!color || color <= 0) return '#9aa1b2';
  return `#${color.toString(16).padStart(6, '0')}`;
}

function userAvatarUrl(user: { id: string; avatar?: string | null; discriminator?: string }): string | null {
  if (!user.avatar) return null;
  const ext = user.avatar.startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=64`;
}

function guildIconUrl(guild: { id: string; icon?: string | null }): string | null {
  if (!guild.icon) return null;
  const ext = guild.icon.startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.${ext}?size=128`;
}

function guildBannerUrl(guild: { id: string; banner?: string | null }): string | null {
  if (!guild.banner) return null;
  const ext = guild.banner.startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/banners/${guild.id}/${guild.banner}.${ext}?size=600`;
}

async function discordFetch<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const token = getBotToken();
  if (!token) {
    throw new DiscordApiError(
      503,
      'DISCORD_BOT_TOKEN is not configured in server secrets.',
      'MISSING_TOKEN'
    );
  }

  const headers = new Headers(options.headers);
  headers.set('Authorization', `Bot ${token}`);
  headers.set('User-Agent', 'GuildDesk/1.0');
  const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
  if (options.body && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${DISCORD_API_BASE}${endpoint}`, {
    ...options,
    headers,
    signal: AbortSignal.timeout(isFormData ? 30000 : 12000),
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  let payload: Record<string, unknown> | null = null;
  if (text) {
    try {
      payload = JSON.parse(text) as Record<string, unknown>;
    } catch {
      payload = null;
    }
  }

  if (!res.ok) {
    if (res.status === 401) {
      throw new DiscordApiError(
        401,
        'Discord rejected DISCORD_BOT_TOKEN. Reset or verify the token in AI Studio Secrets.',
        'INVALID_TOKEN'
      );
    }
    if (res.status === 403) {
      throw new DiscordApiError(
        403,
        typeof payload?.message === 'string'
          ? `Bot is missing permission: ${payload.message}`
          : 'Bot lacks the required Discord permissions for this action.',
        'MISSING_PERMISSIONS'
      );
    }
    if (res.status === 404) {
      throw new DiscordApiError(
        404,
        typeof payload?.message === 'string' ? payload.message : 'Discord resource not found.',
        'NOT_FOUND'
      );
    }
    if (res.status === 429) {
      const retryAfter = typeof payload?.retry_after === 'number' ? payload.retry_after : 1;
      throw new DiscordApiError(
        429,
        `Discord rate limit reached. Try again in ${retryAfter.toFixed(1)}s.`,
        'RATE_LIMITED',
        retryAfter
      );
    }
    const msg =
      typeof payload?.message === 'string'
        ? payload.message
        : `Discord API returned HTTP ${res.status}.`;
    throw new DiscordApiError(res.status, msg, 'DISCORD_API_ERROR');
  }

  return (payload ?? undefined) as T;
}

function validateSnowflake(id: unknown, label: string): string {
  if (typeof id !== 'string' || !SNOWFLAKE_RE.test(id)) {
    throw new DiscordApiError(400, `Invalid ${label}.`, 'INVALID_INPUT');
  }
  return id;
}

function resolveGuildIdParam(raw: unknown): string {
  if (typeof raw === 'string' && raw.length > 0) {
    return validateSnowflake(raw, 'guild ID');
  }
  const fallback = getDefaultGuildId();
  if (fallback) return fallback;
  throw new DiscordApiError(400, 'Please select a Discord server.', 'MISSING_GUILD_ID');
}

function normalizeEmojiStem(name: string): string {
  return name.toLowerCase().replace(/_+/g, '').replace(/\d+$/g, '').trim() || name.toLowerCase();
}

interface RawDiscordEmoji {
  id: string;
  name: string;
  roles?: string[];
  user?: {
    id: string;
    username: string;
    global_name?: string | null;
    avatar?: string | null;
    discriminator?: string;
  };
  require_colons?: boolean;
  managed?: boolean;
  animated?: boolean;
  available?: boolean;
}

interface RawDiscordRole {
  id: string;
  name: string;
  color: number;
  position: number;
  hoist: boolean;
  mentionable: boolean;
  managed: boolean;
  permissions: string;
}

interface RawDiscordGuild {
  id: string;
  name: string;
  description?: string | null;
  icon?: string | null;
  banner?: string | null;
  premium_tier?: number;
  premium_subscription_count?: number;
  approximate_member_count?: number;
  approximate_presence_count?: number;
  features?: string[];
  roles?: RawDiscordRole[];
  emojis?: RawDiscordEmoji[];
}

interface RawDiscordChannel {
  id: string;
  name?: string;
  type: number;
  parent_id?: string | null;
  position?: number;
  topic?: string | null;
  nsfw?: boolean;
  rate_limit_per_user?: number;
}

function auditEmojis(rawEmojis: RawDiscordEmoji[], roleMap: Map<string, string>) {
  const stemCounts = new Map<string, RawDiscordEmoji[]>();
  for (const emoji of rawEmojis) {
    const stem = normalizeEmojiStem(emoji.name);
    const list = stemCounts.get(stem) ?? [];
    list.push(emoji);
    stemCounts.set(stem, list);
  }

  const issueBreakdown: Record<string, number> = {
    unavailable: 0,
    duplicate_stem: 0,
    role_restricted: 0,
    short_name: 0,
    numeric_suffix: 0,
    mixed_case: 0,
    long_name: 0,
    underscore_noise: 0,
  };

  const duplicateGroups: Array<{ stem: string; emojiIds: string[]; names: string[] }> = [];
  for (const [stem, group] of stemCounts.entries()) {
    if (group.length > 1) {
      duplicateGroups.push({
        stem,
        emojiIds: group.map((g) => g.id),
        names: group.map((g) => g.name),
      });
    }
  }

  const emojis = rawEmojis.map((emoji) => {
    const stem = normalizeEmojiStem(emoji.name);
    const issues: Array<{ code: string; severity: 'error' | 'warning' | 'info'; label: string; detail: string }> = [];

    if (emoji.available === false) {
      issues.push({
        code: 'unavailable',
        severity: 'error',
        label: 'Unavailable',
        detail: 'Locked because this server dropped below the required Boost tier.',
      });
    }

    const stemPeers = stemCounts.get(stem) ?? [];
    if (stemPeers.length > 1) {
      const others = stemPeers
        .filter((p) => p.id !== emoji.id)
        .map((p) => `:${p.name}:`)
        .join(', ');
      issues.push({
        code: 'duplicate_stem',
        severity: 'warning',
        label: 'Duplicate stem',
        detail: `Shares stem "${stem}" with ${others}. Consider merging or renaming clearly.`,
      });
    }

    const roleIds = emoji.roles ?? [];
    if (roleIds.length > 0) {
      issues.push({
        code: 'role_restricted',
        severity: 'info',
        label: 'Role-restricted',
        detail: `Limited to ${roleIds.length} role${roleIds.length === 1 ? '' : 's'}.`,
      });
    }

    if (emoji.name.length <= 2) {
      issues.push({
        code: 'short_name',
        severity: 'warning',
        label: 'Short name',
        detail: 'Two-character names are easy to trigger accidentally and hard to recognize.',
      });
    }

    if (emoji.name.length >= 24) {
      issues.push({
        code: 'long_name',
        severity: 'info',
        label: 'Long name',
        detail: `${emoji.name.length} characters — consider shortening for faster autocomplete.`,
      });
    }

    if (/\d+$/.test(emoji.name)) {
      issues.push({
        code: 'numeric_suffix',
        severity: 'info',
        label: 'Numeric suffix',
        detail: 'Ends in digits; often indicates a duplicate upload or versioned draft.',
      });
    }

    if (/[A-Z]/.test(emoji.name)) {
      issues.push({
        code: 'mixed_case',
        severity: 'info',
        label: 'Mixed case',
        detail: 'Contains uppercase letters; lowercase snake_case keeps autocomplete consistent.',
      });
    }

    if (/^_|_$|__/.test(emoji.name)) {
      issues.push({
        code: 'underscore_noise',
        severity: 'warning',
        label: 'Formatting',
        detail: 'Contains leading, trailing, or repeated underscores.',
      });
    }

    for (const issue of issues) {
      issueBreakdown[issue.code] = (issueBreakdown[issue.code] ?? 0) + 1;
    }

    const animated = Boolean(emoji.animated);
    return {
      id: emoji.id,
      name: emoji.name,
      animated,
      available: emoji.available !== false,
      managed: Boolean(emoji.managed),
      requireColons: emoji.require_colons !== false,
      roleIds,
      roleNames: roleIds.map((rid) => roleMap.get(rid) ?? rid),
      creator: emoji.user
        ? {
            id: emoji.user.id,
            username: emoji.user.username,
            globalName: emoji.user.global_name ?? null,
            avatarUrl: userAvatarUrl(emoji.user),
          }
        : null,
      createdAt: snowflakeToIso(emoji.id),
      markdownTag: animated ? `<a:${emoji.name}:${emoji.id}>` : `<:${emoji.name}:${emoji.id}>`,
      cdnUrl: animated
        ? `https://cdn.discordapp.com/emojis/${emoji.id}.gif?size=96&quality=lossless`
        : `https://cdn.discordapp.com/emojis/${emoji.id}.png?size=96&quality=lossless`,
      cdnPngUrl: `https://cdn.discordapp.com/emojis/${emoji.id}.png?size=96&quality=lossless`,
      issues,
      normalizedStem: stem,
    };
  });

  const staticCount = emojis.filter((e) => !e.animated).length;
  const animatedCount = emojis.filter((e) => e.animated).length;
  const flaggedCount = emojis.filter((e) => e.issues.length > 0).length;
  const namingIssueCount = emojis.filter((e) =>
    e.issues.some((i) =>
      ['short_name', 'numeric_suffix', 'mixed_case', 'long_name', 'underscore_noise'].includes(i.code)
    )
  ).length;

  return {
    emojis,
    summary: {
      total: emojis.length,
      staticCount,
      animatedCount,
      flaggedCount,
      unavailableCount: issueBreakdown.unavailable,
      roleRestrictedCount: issueBreakdown.role_restricted,
      duplicateStemCount: issueBreakdown.duplicate_stem,
      namingIssueCount,
      managedCount: emojis.filter((e) => e.managed).length,
      issueBreakdown,
      duplicateGroups,
    },
  };
}

// Guard mutations against cross-site request forgery
function verifyMutationRequest(req: Request, res: Response, next: NextFunction) {
  const customHeader = req.get('X-Requested-With');
  if (customHeader !== 'GuildDesk') {
    res.status(403).json({ error: 'Missing required request header.', code: 'CSRF_BLOCKED' });
    return;
  }

  const origin = req.get('Origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const expectedHost = (req.get('X-Forwarded-Host') || req.get('Host') || '').split(',')[0].trim();
      if (expectedHost && originHost !== expectedHost) {
        res.status(403).json({ error: 'Origin mismatch.', code: 'CSRF_BLOCKED' });
        return;
      }
    } catch {
      res.status(403).json({ error: 'Invalid Origin header.', code: 'CSRF_BLOCKED' });
      return;
    }
  }

  next();
}

function handleError(res: Response, err: unknown) {
  if (err instanceof DiscordApiError) {
    res.status(err.status).json({
      error: err.message,
      code: err.code,
      retryAfter: err.retryAfter,
    });
    return;
  }
  console.error('[GuildDesk] Unexpected server error:', err instanceof Error ? err.message : 'Unknown');
  res.status(500).json({ error: 'Internal server error.', code: 'INTERNAL_ERROR' });
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '12mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

// Check bot connection and list joined servers (never exposes token)
app.get('/api/discord/status', async (_req, res) => {
  const tokenConfigured = Boolean(getBotToken());
  const defaultGuildId = getDefaultGuildId();

  if (!tokenConfigured) {
    res.json({
      tokenConfigured: false,
      defaultGuildIdConfigured: Boolean(defaultGuildId),
      defaultGuildId,
      connected: false,
      error: 'DISCORD_BOT_TOKEN is not set in server Secrets yet.',
      errorCode: 'MISSING_TOKEN',
      bot: null,
      guilds: [],
    });
    return;
  }

  try {
    const [bot, rawGuilds] = await Promise.all([
      discordFetch<{ id: string; username: string; discriminator?: string; avatar?: string | null }>('/users/@me'),
      discordFetch<Array<{ id: string; name: string; icon?: string | null; owner?: boolean; permissions?: string }>>(
        '/users/@me/guilds?with_counts=false'
      ),
    ]);

    const guilds = rawGuilds.map((g) => ({
      id: g.id,
      name: g.name,
      iconUrl: guildIconUrl(g),
      owner: g.owner,
      permissions: g.permissions,
    }));

    const selectedGuildMissing = defaultGuildId && !guilds.some((g) => g.id === defaultGuildId);

    res.json({
      tokenConfigured: true,
      defaultGuildIdConfigured: Boolean(defaultGuildId),
      defaultGuildId: selectedGuildMissing ? guilds[0]?.id ?? null : defaultGuildId ?? guilds[0]?.id ?? null,
      connected: true,
      error: selectedGuildMissing
        ? 'The configured GUILD_ID was not found in the servers your bot has joined. Showing available servers instead.'
        : null,
      errorCode: selectedGuildMissing ? 'GUILD_NOT_JOINED' : null,
      bot: {
        id: bot.id,
        username: bot.username,
        discriminator: bot.discriminator ?? '0',
        avatarUrl: userAvatarUrl(bot),
      },
      guilds,
    });
  } catch (err) {
    const message = err instanceof DiscordApiError ? err.message : 'Unable to reach Discord API.';
    const code = err instanceof DiscordApiError ? err.code : 'CONNECTION_FAILED';
    res.json({
      tokenConfigured: true,
      defaultGuildIdConfigured: Boolean(defaultGuildId),
      defaultGuildId,
      connected: false,
      error: message,
      errorCode: code,
      bot: null,
      guilds: [],
    });
  }
});

// Get full emoji list + automated review audit for a guild
app.get('/api/discord/guilds/:guildId/emojis', async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const [guild, rawEmojis, rawRoles] = await Promise.all([
      discordFetch<RawDiscordGuild>(`/guilds/${guildId}?with_counts=true`),
      discordFetch<RawDiscordEmoji[]>(`/guilds/${guildId}/emojis`),
      discordFetch<RawDiscordRole[]>(`/guilds/${guildId}/roles`),
    ]);

    const roleMap = new Map<string, string>();
    const roles = rawRoles
      .slice()
      .sort((a, b) => b.position - a.position)
      .map((r) => {
        roleMap.set(r.id, r.name);
        return {
          id: r.id,
          name: r.name,
          colorHex: colorToHex(r.color),
          managed: r.managed,
        };
      });

    const tier = guild.premium_tier ?? 0;
    const limitPerType =
      guild.features?.includes('MORE_EMOJI') && tier < 3 ? Math.max(EMOJI_LIMIT_BY_TIER[tier] ?? 50, 200) : EMOJI_LIMIT_BY_TIER[tier] ?? 50;

    const { emojis, summary } = auditEmojis(rawEmojis, roleMap);

    res.json({
      guild: {
        id: guild.id,
        name: guild.name,
        description: guild.description ?? null,
        iconUrl: guildIconUrl(guild),
        bannerUrl: guildBannerUrl(guild),
        premiumTier: tier,
        premiumSubscriptionCount: guild.premium_subscription_count ?? 0,
        approximateMemberCount: guild.approximate_member_count ?? null,
        approximatePresenceCount: guild.approximate_presence_count ?? null,
        emojiLimitPerType: limitPerType,
        features: guild.features ?? [],
      },
      emojis,
      summary: {
        ...summary,
        limitPerType,
      },
      roles,
      canManageExpressions: true,
    });
  } catch (err) {
    handleError(res, err);
  }
});

// Upload a new custom emoji
app.post('/api/discord/guilds/:guildId/emojis', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const image = typeof req.body?.image === 'string' ? req.body.image.trim() : '';
    const roles = Array.isArray(req.body?.roles)
      ? req.body.roles.filter((r: unknown): r is string => typeof r === 'string' && SNOWFLAKE_RE.test(r))
      : [];

    if (!EMOJI_NAME_RE.test(name)) {
      res.status(400).json({
        error: 'Emoji name must be 2–32 characters using letters, numbers, and underscores only.',
      });
      return;
    }

    const match = ALLOWED_IMAGE_DATA_URI_RE.exec(image);
    if (!match) {
      res.status(400).json({
        error: 'Emoji image must be a valid PNG, JPEG, or GIF data URL.',
      });
      return;
    }

    const rawBytes = Buffer.from(match[2], 'base64').byteLength;
    if (rawBytes > MAX_EMOJI_BYTES) {
      res.status(400).json({
        error: `Image is ${Math.ceil(rawBytes / 1024)} KB. Discord limits custom emojis to 256 KB.`,
      });
      return;
    }

    const created = await discordFetch<RawDiscordEmoji>(`/guilds/${guildId}/emojis`, {
      method: 'POST',
      body: JSON.stringify({ name, image, roles }),
    });

    res.status(201).json({ id: created.id, name: created.name, animated: Boolean(created.animated) });
  } catch (err) {
    handleError(res, err);
  }
});

// Rename or update role restrictions for an emoji
app.patch('/api/discord/guilds/:guildId/emojis/:emojiId', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const emojiId = validateSnowflake(req.params.emojiId, 'emoji ID');
    const body: Record<string, unknown> = {};

    if (req.body?.name !== undefined) {
      const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
      if (!EMOJI_NAME_RE.test(name)) {
        res.status(400).json({
          error: 'Emoji name must be 2–32 characters using letters, numbers, and underscores only.',
        });
        return;
      }
      body.name = name;
    }

    if (req.body?.roles !== undefined) {
      if (!Array.isArray(req.body.roles)) {
        res.status(400).json({ error: 'roles must be an array of role IDs.' });
        return;
      }
      body.roles = req.body.roles.filter((r: unknown): r is string => typeof r === 'string' && SNOWFLAKE_RE.test(r));
    }

    if (Object.keys(body).length === 0) {
      res.status(400).json({ error: 'Nothing to update.' });
      return;
    }

    const updated = await discordFetch<RawDiscordEmoji>(`/guilds/${guildId}/emojis/${emojiId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });

    res.json({ id: updated.id, name: updated.name, roles: updated.roles ?? [] });
  } catch (err) {
    handleError(res, err);
  }
});

// Delete an emoji
app.delete('/api/discord/guilds/:guildId/emojis/:emojiId', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const emojiId = validateSnowflake(req.params.emojiId, 'emoji ID');

    await discordFetch(`/guilds/${guildId}/emojis/${emojiId}`, { method: 'DELETE' });
    res.json({ deleted: true, id: emojiId });
  } catch (err) {
    handleError(res, err);
  }
});

// Channels CRUD
app.get('/api/discord/guilds/:guildId/channels', async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const rawChannels = await discordFetch<RawDiscordChannel[]>(`/guilds/${guildId}/channels`);
    const channels = rawChannels
      .map((ch) => ({
        id: ch.id,
        name: ch.name ?? 'unnamed',
        type: ch.type,
        typeLabel: CHANNEL_TYPE_LABELS[ch.type] ?? `Type ${ch.type}`,
        parentId: ch.parent_id ?? null,
        position: ch.position ?? 0,
        topic: ch.topic ?? null,
        nsfw: Boolean(ch.nsfw),
        rateLimitPerUser: ch.rate_limit_per_user ?? 0,
      }))
      .sort((a, b) => a.position - b.position);

    res.json({ channels });
  } catch (err) {
    handleError(res, err);
  }
});

app.post('/api/discord/guilds/:guildId/channels', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const type = Number(req.body?.type ?? 0);
    const parentId =
      typeof req.body?.parentId === 'string' && SNOWFLAKE_RE.test(req.body.parentId)
        ? req.body.parentId
        : null;
    const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim().slice(0, 1024) : '';

    if (name.length < 1 || name.length > 100) {
      res.status(400).json({ error: 'Channel name must be between 1 and 100 characters.' });
      return;
    }
    if (![0, 2, 4, 5, 13, 15].includes(type)) {
      res.status(400).json({ error: 'Unsupported channel type.' });
      return;
    }

    const body: Record<string, unknown> = { name, type };
    if (parentId && type !== 4) body.parent_id = parentId;
    if (topic && [0, 5, 15].includes(type)) body.topic = topic;
    if (Array.isArray(req.body?.permissionOverwrites)) {
      const overwrites = (req.body.permissionOverwrites as unknown[])
        .filter((o): o is { id: string; type: number; allow?: string; deny?: string } => {
          if (!o || typeof o !== 'object') return false;
          const obj = o as Record<string, unknown>;
          return (
            typeof obj.id === 'string' &&
            SNOWFLAKE_RE.test(obj.id) &&
            (obj.type === 0 || obj.type === 1)
          );
        })
        .map((o) => ({
          id: o.id,
          type: o.type,
          allow: typeof o.allow === 'string' && /^\d+$/.test(o.allow) ? o.allow : '0',
          deny: typeof o.deny === 'string' && /^\d+$/.test(o.deny) ? o.deny : '0',
        }));
      if (overwrites.length > 0) body.permission_overwrites = overwrites;
    }

    const created = await discordFetch<RawDiscordChannel>(`/guilds/${guildId}/channels`, {
      method: 'POST',
      body: JSON.stringify(body),
    });

    res.status(201).json({ id: created.id, name: created.name, type: created.type });
  } catch (err) {
    handleError(res, err);
  }
});

app.patch('/api/discord/channels/:channelId', verifyMutationRequest, async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    const body: Record<string, unknown> = {};

    if (typeof req.body?.name === 'string') {
      const name = req.body.name.trim();
      if (name.length < 1 || name.length > 100) {
        res.status(400).json({ error: 'Channel name must be between 1 and 100 characters.' });
        return;
      }
      body.name = name;
    }

    if (typeof req.body?.topic === 'string') {
      body.topic = req.body.topic.trim().slice(0, 1024);
    }

    if (typeof req.body?.nsfw === 'boolean') {
      body.nsfw = req.body.nsfw;
    }

    if (Number.isInteger(req.body?.rateLimitPerUser)) {
      body.rate_limit_per_user = Math.min(Math.max(req.body.rateLimitPerUser, 0), 21600);
    }

    if (req.body?.parentId === null) {
      body.parent_id = null;
    } else if (typeof req.body?.parentId === 'string' && SNOWFLAKE_RE.test(req.body.parentId.trim())) {
      body.parent_id = req.body.parentId.trim();
    }

    if (Object.keys(body).length === 0) {
      res.status(400).json({ error: 'Nothing to update.' });
      return;
    }

    const updated = await discordFetch<RawDiscordChannel>(`/channels/${channelId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });

    res.json({ id: updated.id, name: updated.name, topic: updated.topic ?? null });
  } catch (err) {
    handleError(res, err);
  }
});

app.delete('/api/discord/channels/:channelId', verifyMutationRequest, async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    await discordFetch(`/channels/${channelId}`, { method: 'DELETE' });
    res.json({ deleted: true, id: channelId });
  } catch (err) {
    handleError(res, err);
  }
});

// Member search (read-only; does not require privileged Server Members Intent)
app.get('/api/discord/guilds/:guildId/members/search', async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 64) : '';
    const guild = await discordFetch<{ owner_id?: string }>(`/guilds/${guildId}`);
    const members = query
      ? await discordFetch<
          Array<{
            nick?: string | null;
            roles?: string[];
            user?: { id: string; username: string; global_name?: string | null; bot?: boolean };
          }>
        >(`/guilds/${guildId}/members/search?query=${encodeURIComponent(query)}&limit=15`)
      : [];
    const ownerMember = guild.owner_id
      ? await discordFetch<{
          nick?: string | null;
          user?: { id: string; username: string; global_name?: string | null; bot?: boolean };
        }>(`/guilds/${guildId}/members/${guild.owner_id}`).catch(() => null)
      : null;
    res.json({
      ownerId: guild.owner_id ?? null,
      owner: ownerMember?.user
        ? {
            id: ownerMember.user.id,
            username: ownerMember.user.username,
            globalName: ownerMember.user.global_name ?? null,
            nick: ownerMember.nick ?? null,
          }
        : null,
      members: members.map((m) => ({
        id: m.user?.id ?? '',
        username: m.user?.username ?? '',
        globalName: m.user?.global_name ?? null,
        nick: m.nick ?? null,
        bot: Boolean(m.user?.bot),
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

// Roles CRUD
app.get('/api/discord/guilds/:guildId/roles', async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const rawRoles = await discordFetch<RawDiscordRole[]>(`/guilds/${guildId}/roles`);
    const roles = rawRoles
      .slice()
      .sort((a, b) => b.position - a.position)
      .map((r) => ({
        id: r.id,
        name: r.name,
        color: r.color,
        colorHex: colorToHex(r.color),
        position: r.position,
        hoist: Boolean(r.hoist),
        mentionable: Boolean(r.mentionable),
        managed: Boolean(r.managed),
        permissions: r.permissions,
        isEveryone: r.id === guildId,
      }));

    res.json({ roles });
  } catch (err) {
    handleError(res, err);
  }
});

app.post('/api/discord/guilds/:guildId/roles', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const color = Number.isInteger(req.body?.color) ? Math.min(Math.max(req.body.color, 0), 0xffffff) : 0;
    const hoist = Boolean(req.body?.hoist);
    const mentionable = Boolean(req.body?.mentionable);
    const permissions =
      typeof req.body?.permissions === 'string' && /^\d+$/.test(req.body.permissions.trim())
        ? req.body.permissions.trim()
        : undefined;

    if (name.length < 1 || name.length > 100) {
      res.status(400).json({ error: 'Role name must be between 1 and 100 characters.' });
      return;
    }

    const createPayload: Record<string, unknown> = { name, color, hoist, mentionable };
    if (permissions !== undefined) createPayload.permissions = permissions;

    const created = await discordFetch<RawDiscordRole>(`/guilds/${guildId}/roles`, {
      method: 'POST',
      body: JSON.stringify(createPayload),
    });

    res.status(201).json({ id: created.id, name: created.name });
  } catch (err) {
    handleError(res, err);
  }
});

app.patch('/api/discord/guilds/:guildId/roles/:roleId', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const roleId = validateSnowflake(req.params.roleId, 'role ID');
    const body: Record<string, unknown> = {};

    if (typeof req.body?.name === 'string') {
      const name = req.body.name.trim();
      if (name.length < 1 || name.length > 100) {
        res.status(400).json({ error: 'Role name must be between 1 and 100 characters.' });
        return;
      }
      body.name = name;
    }
    if (Number.isInteger(req.body?.color)) {
      body.color = Math.min(Math.max(req.body.color, 0), 0xffffff);
    }
    if (typeof req.body?.hoist === 'boolean') body.hoist = req.body.hoist;
    if (typeof req.body?.mentionable === 'boolean') body.mentionable = req.body.mentionable;
    if (typeof req.body?.permissions === 'string' && /^\d+$/.test(req.body.permissions.trim())) {
      body.permissions = req.body.permissions.trim();
    }

    if (Object.keys(body).length === 0) {
      res.status(400).json({ error: 'Nothing to update.' });
      return;
    }

    const updated = await discordFetch<RawDiscordRole>(`/guilds/${guildId}/roles/${roleId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });

    res.json({ id: updated.id, name: updated.name });
  } catch (err) {
    handleError(res, err);
  }
});

app.delete('/api/discord/guilds/:guildId/roles/:roleId', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const roleId = validateSnowflake(req.params.roleId, 'role ID');
    if (roleId === guildId) {
      res.status(400).json({ error: 'The @everyone role cannot be deleted.' });
      return;
    }
    await discordFetch(`/guilds/${guildId}/roles/${roleId}`, { method: 'DELETE' });
    res.json({ deleted: true, id: roleId });
  } catch (err) {
    handleError(res, err);
  }
});

// Guild settings (system/welcome channel & rules channel)
app.get('/api/discord/guilds/:guildId/settings', async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const guild = await discordFetch<{
      id: string;
      name: string;
      system_channel_id?: string | null;
      system_channel_flags?: number;
      rules_channel_id?: string | null;
      public_updates_channel_id?: string | null;
    }>(`/guilds/${guildId}`);

    res.json({
      id: guild.id,
      name: guild.name,
      systemChannelId: guild.system_channel_id ?? null,
      systemChannelFlags: guild.system_channel_flags ?? 0,
      rulesChannelId: guild.rules_channel_id ?? null,
      publicUpdatesChannelId: guild.public_updates_channel_id ?? null,
    });
  } catch (err) {
    handleError(res, err);
  }
});

app.patch('/api/discord/guilds/:guildId/settings', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const body: Record<string, unknown> = {};

    if (typeof req.body?.name === 'string') {
      const name = req.body.name.trim();
      if (name.length < 2 || name.length > 100) {
        res.status(400).json({ error: 'Server name must be between 2 and 100 characters.' });
        return;
      }
      body.name = name;
    }

    if (req.body?.systemChannelId === null) {
      body.system_channel_id = null;
    } else if (typeof req.body?.systemChannelId === 'string') {
      body.system_channel_id = validateSnowflake(req.body.systemChannelId, 'system channel ID');
    }

    if (Number.isInteger(req.body?.systemChannelFlags)) {
      body.system_channel_flags = Number(req.body.systemChannelFlags);
    }

    if (req.body?.rulesChannelId === null) {
      body.rules_channel_id = null;
    } else if (typeof req.body?.rulesChannelId === 'string') {
      body.rules_channel_id = validateSnowflake(req.body.rulesChannelId, 'rules channel ID');
    }

    if (req.body?.description === null) {
      body.description = null;
    } else if (typeof req.body?.description === 'string') {
      body.description = req.body.description.trim().slice(0, 300);
    }

    if (req.body?.publicUpdatesChannelId === null) {
      body.public_updates_channel_id = null;
    } else if (typeof req.body?.publicUpdatesChannelId === 'string') {
      body.public_updates_channel_id = validateSnowflake(
        req.body.publicUpdatesChannelId,
        'public updates channel ID',
      );
    }

    if (req.body?.safetyAlertsChannelId === null) {
      body.safety_alerts_channel_id = null;
    } else if (typeof req.body?.safetyAlertsChannelId === 'string') {
      body.safety_alerts_channel_id = validateSnowflake(
        req.body.safetyAlertsChannelId,
        'safety alerts channel ID',
      );
    }

    if (req.body?.icon === null) {
      body.icon = null;
    } else if (typeof req.body?.icon === 'string') {
      const iconUri = req.body.icon.trim();
      if (!ALLOWED_IMAGE_DATA_URI_RE.test(iconUri)) {
        res.status(400).json({ error: 'Server icon must be a PNG, JPEG, or GIF data URI.' });
        return;
      }
      body.icon = iconUri;
    }

    if (req.body?.banner === null) {
      body.banner = null;
    } else if (typeof req.body?.banner === 'string') {
      const bannerUri = req.body.banner.trim();
      if (!ALLOWED_IMAGE_DATA_URI_RE.test(bannerUri)) {
        res.status(400).json({ error: 'Server banner must be a PNG, JPEG, or GIF data URI.' });
        return;
      }
      body.banner = bannerUri;
    }

    if (Object.keys(body).length === 0) {
      res.status(400).json({ error: 'Nothing to update.' });
      return;
    }

    const updated = await discordFetch<{
      id: string;
      name: string;
      description?: string | null;
      icon?: string | null;
      banner?: string | null;
      system_channel_id?: string | null;
      system_channel_flags?: number;
      rules_channel_id?: string | null;
      public_updates_channel_id?: string | null;
      safety_alerts_channel_id?: string | null;
    }>(`/guilds/${guildId}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });

    res.json({
      id: updated.id,
      name: updated.name,
      description: updated.description ?? null,
      icon: updated.icon ?? null,
      banner: updated.banner ?? null,
      systemChannelId: updated.system_channel_id ?? null,
      systemChannelFlags: updated.system_channel_flags ?? 0,
      rulesChannelId: updated.rules_channel_id ?? null,
      publicUpdatesChannelId: updated.public_updates_channel_id ?? null,
      safetyAlertsChannelId: updated.safety_alerts_channel_id ?? null,
    });
  } catch (err) {
    handleError(res, err);
  }
});

// AutoMod rules list & toggle
app.get('/api/discord/guilds/:guildId/automod', async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const rules = await discordFetch<Array<Record<string, unknown>>>(
      `/guilds/${guildId}/auto-moderation/rules`,
    );
    res.json({ rules });
  } catch (err) {
    handleError(res, err);
  }
});

app.patch(
  '/api/discord/guilds/:guildId/automod/:ruleId',
  verifyMutationRequest,
  async (req, res) => {
    try {
      const guildId = resolveGuildIdParam(req.params.guildId);
      const ruleId = validateSnowflake(req.params.ruleId, 'AutoMod rule ID');
      const body: Record<string, unknown> = {};
      if (typeof req.body?.enabled === 'boolean') body.enabled = req.body.enabled;
      if (Object.keys(body).length === 0) {
        res.status(400).json({ error: 'Nothing to update.' });
        return;
      }
      const updated = await discordFetch<Record<string, unknown>>(
        `/guilds/${guildId}/auto-moderation/rules/${ruleId}`,
        {
          method: 'PATCH',
          body: JSON.stringify(body),
        },
      );
      res.json({ id: updated.id, name: updated.name, enabled: updated.enabled });
    } catch (err) {
      handleError(res, err);
    }
  },
);

// Onboarding read & update
app.get('/api/discord/guilds/:guildId/onboarding', async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const onboarding = await discordFetch<Record<string, unknown>>(`/guilds/${guildId}/onboarding`);
    res.json(onboarding);
  } catch (err) {
    handleError(res, err);
  }
});

app.put('/api/discord/guilds/:guildId/onboarding', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const updated = await discordFetch<Record<string, unknown>>(`/guilds/${guildId}/onboarding`, {
      method: 'PUT',
      body: JSON.stringify(req.body),
    });
    res.json(updated);
  } catch (err) {
    handleError(res, err);
  }
});

// Batch reorder role hierarchy positions
app.patch('/api/discord/guilds/:guildId/roles', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    if (!Array.isArray(req.body?.positions)) {
      res.status(400).json({ error: 'positions array is required.' });
      return;
    }
    const payload = req.body.positions
      .filter(
        (p: unknown): p is { id: string; position: number } =>
          typeof p === 'object' &&
          p !== null &&
          typeof (p as { id?: unknown }).id === 'string' &&
          SNOWFLAKE_RE.test((p as { id: string }).id) &&
          Number.isInteger((p as { position?: unknown }).position)
      )
      .map((p: { id: string; position: number }) => ({ id: p.id, position: p.position }));

    const updated = await discordFetch<RawDiscordRole[]>(`/guilds/${guildId}/roles`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    res.json({ count: updated.length });
  } catch (err) {
    handleError(res, err);
  }
});

// Guild stickers CRUD
interface RawDiscordSticker {
  id: string;
  name: string;
  description?: string | null;
  tags: string;
  format_type: number;
  available?: boolean;
}

app.get('/api/discord/guilds/:guildId/stickers', async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const rawStickers = await discordFetch<RawDiscordSticker[]>(`/guilds/${guildId}/stickers`);
    const stickers = rawStickers.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description ?? '',
      tags: s.tags,
      formatType: s.format_type,
      available: s.available !== false,
      cdnUrl: `https://media.discordapp.net/stickers/${s.id}.${s.format_type === 4 ? 'gif' : 'png'}?size=320`,
    }));
    res.json({ stickers });
  } catch (err) {
    handleError(res, err);
  }
});

app.post('/api/discord/guilds/:guildId/stickers', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 30) : '';
    const description =
      typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 100) : '';
    const tags = typeof req.body?.tags === 'string' ? req.body.tags.trim().slice(0, 200) : 'raven';
    const image = typeof req.body?.image === 'string' ? req.body.image.trim() : '';

    if (name.length < 2) {
      res.status(400).json({ error: 'Sticker name must be 2–30 characters.' });
      return;
    }

    const match = ALLOWED_IMAGE_DATA_URI_RE.exec(image);
    if (!match) {
      res.status(400).json({ error: 'Sticker file must be a PNG, JPEG, or GIF data URI.' });
      return;
    }

    const mimeType = `image/${match[1]}`;
    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.byteLength > 512 * 1024) {
      res.status(400).json({ error: 'Sticker must be 512 KB or smaller.' });
      return;
    }

    const token = getBotToken();
    if (!token) {
      throw new DiscordApiError(503, 'DISCORD_BOT_TOKEN is not configured.', 'MISSING_TOKEN');
    }

    const form = new FormData();
    form.append('name', name);
    form.append('description', description || 'Server mascot sticker');
    form.append('tags', tags);
    form.append('file', new Blob([buffer], { type: mimeType }), `sticker.${ext}`);

    const discordRes = await fetch(`${DISCORD_API_BASE}/guilds/${guildId}/stickers`, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${token}`,
        'User-Agent': 'GuildDesk/1.0',
      },
      body: form,
      signal: AbortSignal.timeout(15000),
    });

    const payload = (await discordRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (!discordRes.ok) {
      const msg = typeof payload.message === 'string' ? payload.message : `Discord HTTP ${discordRes.status}`;
      throw new DiscordApiError(discordRes.status, msg, 'DISCORD_API_ERROR');
    }

    res.status(201).json({
      id: payload.id,
      name: payload.name,
      tags: payload.tags,
    });
  } catch (err) {
    handleError(res, err);
  }
});

app.delete('/api/discord/guilds/:guildId/stickers/:stickerId', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const stickerId = validateSnowflake(req.params.stickerId, 'sticker ID');
    await discordFetch(`/guilds/${guildId}/stickers/${stickerId}`, { method: 'DELETE' });
    res.json({ deleted: true, id: stickerId });
  } catch (err) {
    handleError(res, err);
  }
});

// Send message / announcement to a text or announcement channel
app.post('/api/discord/channels/:channelId/messages', verifyMutationRequest, async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    const content = typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 2000) : '';
    const embedTitle = typeof req.body?.embedTitle === 'string' ? req.body.embedTitle.trim().slice(0, 256) : '';
    const embedDescription =
      typeof req.body?.embedDescription === 'string' ? req.body.embedDescription.trim().slice(0, 4096) : '';
    const embedColor = Number.isInteger(req.body?.embedColor)
      ? Math.min(Math.max(req.body.embedColor, 0), 0xffffff)
      : 0x5865f2;
    const rawEmbedImageUrl =
      typeof req.body?.embedImageUrl === 'string' ? req.body.embedImageUrl.trim().slice(0, 1000) : '';
    let embedImageUrl: string | null = null;
    if (rawEmbedImageUrl) {
      try {
        const parsed = new URL(rawEmbedImageUrl);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          embedImageUrl = parsed.toString();
        }
      } catch {
        res.status(400).json({ error: 'Media / GIF URL must be a valid http(s) URL.' });
        return;
      }
      if (!embedImageUrl) {
        res.status(400).json({ error: 'Media / GIF URL must use http or https.' });
        return;
      }
    }

    const replyToMessageId =
      typeof req.body?.replyToMessageId === 'string' && /^\d{17,22}$/.test(req.body.replyToMessageId.trim())
        ? req.body.replyToMessageId.trim()
        : null;
    const rawAttachment = req.body?.attachment as
      | { filename?: unknown; contentType?: unknown; dataBase64?: unknown }
      | undefined;
    const hasAttachment =
      rawAttachment &&
      typeof rawAttachment.filename === 'string' &&
      typeof rawAttachment.dataBase64 === 'string' &&
      rawAttachment.dataBase64.length > 0;

    if (!content && !embedTitle && !embedDescription && !embedImageUrl && !hasAttachment) {
      res.status(400).json({ error: 'Provide message text, embed content, media URL, or an attachment.' });
      return;
    }

    const payload: Record<string, unknown> = {};
    if (content) payload.content = content;
    if (req.body?.allowEveryone === true) {
      payload.allowed_mentions = { parse: ['everyone'] };
    }
    if (replyToMessageId) {
      payload.message_reference = { message_id: replyToMessageId, fail_if_not_exists: false };
    }
    if (embedTitle || embedDescription || embedImageUrl) {
      const embed: Record<string, unknown> = { color: embedColor };
      if (embedTitle) embed.title = embedTitle;
      if (embedDescription) embed.description = embedDescription;
      if (embedImageUrl) embed.image = { url: embedImageUrl };
      payload.embeds = [embed];
    }

    let requestBody: string | FormData;
    if (hasAttachment && rawAttachment) {
      const safeName =
        String(rawAttachment.filename)
          .replace(/[^a-zA-Z0-9._-]/g, '_')
          .slice(0, 80) || 'attachment.bin';
      const contentType =
        typeof rawAttachment.contentType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(rawAttachment.contentType)
          ? rawAttachment.contentType
          : 'application/octet-stream';
      const fileBuf = Buffer.from(String(rawAttachment.dataBase64), 'base64');
      if (fileBuf.length === 0 || fileBuf.length > 8 * 1024 * 1024) {
        res.status(400).json({ error: 'Attachment must be between 1 byte and 8 MB.' });
        return;
      }
      const form = new FormData();
      form.append('payload_json', JSON.stringify(payload));
      form.append('files[0]', new Blob([new Uint8Array(fileBuf)], { type: contentType }), safeName);
      requestBody = form;
    } else {
      requestBody = JSON.stringify(payload);
    }

    const sent = await discordFetch<{ id: string; channel_id: string }>(`/channels/${channelId}/messages`, {
      method: 'POST',
      body: requestBody,
    });

    const rawReactions = Array.isArray(req.body?.reactions) ? req.body.reactions : [];
    const reactions = rawReactions
      .filter((r: unknown): r is string => typeof r === 'string' && r.trim().length > 0 && r.length <= 64)
      .slice(0, 5);
    const reacted: string[] = [];
    for (const emoji of reactions) {
      try {
        await discordFetch<Record<string, unknown>>(
          `/channels/${channelId}/messages/${sent.id}/reactions/${encodeURIComponent(emoji.trim())}/@me`,
          { method: 'PUT' }
        );
        reacted.push(emoji.trim());
      } catch {
        // Skip failed reaction without failing the posted message
      }
    }

    res.status(201).json({ id: sent.id, channelId: sent.channel_id, reactions: reacted });
  } catch (err) {
    handleError(res, err);
  }
});

// Helper to build a safe Discord avatar URL
function buildUserAvatarUrl(user?: { id?: string; avatar?: string | null } | null): string | null {
  if (!user?.id || !user.avatar) return null;
  const ext = user.avatar.startsWith('a_') ? 'gif' : 'png';
  return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.${ext}?size=64`;
}

function sanitizeAuditReason(raw: unknown): string {
  if (typeof raw !== 'string') return 'GuildDesk Dashboard action';
  const trimmed = raw.trim().slice(0, 300);
  return trimmed || 'GuildDesk Dashboard action';
}

function encodeAuditReason(raw: unknown): string {
  return encodeURIComponent(sanitizeAuditReason(raw));
}

// Fetch live messages from a channel
app.get('/api/discord/channels/:channelId/messages', async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    const rawLimit = Number(req.query.limit);
    const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 50;
    const qs = new URLSearchParams({ limit: String(limit) });
    if (typeof req.query.before === 'string' && SNOWFLAKE_RE.test(req.query.before.trim())) {
      qs.set('before', req.query.before.trim());
    }
    if (typeof req.query.after === 'string' && SNOWFLAKE_RE.test(req.query.after.trim())) {
      qs.set('after', req.query.after.trim());
    }

    type RawMsg = {
      id: string;
      channel_id: string;
      content: string;
      timestamp: string;
      edited_timestamp?: string | null;
      pinned?: boolean;
      type?: number;
      author?: {
        id: string;
        username: string;
        global_name?: string | null;
        avatar?: string | null;
        bot?: boolean;
      };
      attachments?: Array<{
        id: string;
        filename: string;
        url: string;
        proxy_url?: string;
        content_type?: string;
        size: number;
        width?: number;
        height?: number;
      }>;
      embeds?: Array<{
        title?: string;
        description?: string;
        url?: string;
        color?: number;
        type?: string;
        thumbnail?: { url?: string };
        image?: { url?: string };
        video?: { url?: string };
        footer?: { text?: string };
        author?: { name?: string };
      }>;
      reactions?: Array<{
        count: number;
        me: boolean;
        emoji: { id?: string | null; name?: string | null; animated?: boolean };
      }>;
      referenced_message?: {
        id: string;
        content?: string;
        author?: { id?: string; username?: string; global_name?: string | null };
      } | null;
      mentions?: Array<{ id: string; username: string; global_name?: string | null }>;
    };

    const rawMessages = await discordFetch<RawMsg[]>(`/channels/${channelId}/messages?${qs.toString()}`);

    const messages = rawMessages
      .slice()
      .reverse()
      .map((m) => ({
        id: m.id,
        channelId: m.channel_id,
        content: m.content ?? '',
        timestamp: m.timestamp,
        editedTimestamp: m.edited_timestamp ?? null,
        pinned: Boolean(m.pinned),
        type: m.type ?? 0,
        author: {
          id: m.author?.id ?? '',
          username: m.author?.username ?? 'unknown',
          globalName: m.author?.global_name ?? null,
          avatarUrl: buildUserAvatarUrl(m.author),
          bot: Boolean(m.author?.bot),
        },
        attachments: (m.attachments ?? []).map((a) => ({
          id: a.id,
          filename: a.filename,
          url: a.url,
          contentType: a.content_type ?? null,
          size: a.size,
          width: a.width ?? null,
          height: a.height ?? null,
        })),
        embeds: (m.embeds ?? []).map((e) => ({
          title: e.title ?? null,
          description: e.description ?? null,
          url: e.url ?? null,
          colorHex: typeof e.color === 'number' ? colorToHex(e.color) : null,
          type: e.type ?? null,
          thumbnailUrl: e.thumbnail?.url ?? null,
          imageUrl: e.image?.url ?? null,
          videoUrl: e.video?.url ?? null,
          footerText: e.footer?.text ?? null,
          authorName: e.author?.name ?? null,
        })),
        reactions: (m.reactions ?? []).map((r) => ({
          count: r.count,
          me: Boolean(r.me),
          emojiId: r.emoji.id ?? null,
          emojiName: r.emoji.name ?? '?',
          animated: Boolean(r.emoji.animated),
        })),
        referencedMessage: m.referenced_message
          ? {
              id: m.referenced_message.id,
              content: (m.referenced_message.content ?? '').slice(0, 140),
              authorName:
                m.referenced_message.author?.global_name ||
                m.referenced_message.author?.username ||
                'Unknown',
            }
          : null,
        mentions: (m.mentions ?? []).map((u) => ({
          id: u.id,
          username: u.username,
          globalName: u.global_name ?? null,
        })),
      }));

    res.json({ messages });
  } catch (err) {
    handleError(res, err);
  }
});

// Edit a bot message
app.patch('/api/discord/channels/:channelId/messages/:messageId', verifyMutationRequest, async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    const messageId = validateSnowflake(req.params.messageId, 'message ID');
    const content = typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 2000) : '';
    if (!content) {
      res.status(400).json({ error: 'Message content cannot be empty.' });
      return;
    }
    const updated = await discordFetch<{ id: string; content: string }>(
      `/channels/${channelId}/messages/${messageId}`,
      { method: 'PATCH', body: JSON.stringify({ content }) }
    );
    res.json({ id: updated.id, content: updated.content });
  } catch (err) {
    handleError(res, err);
  }
});

// Delete a message
app.delete('/api/discord/channels/:channelId/messages/:messageId', verifyMutationRequest, async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    const messageId = validateSnowflake(req.params.messageId, 'message ID');
    await discordFetch(`/channels/${channelId}/messages/${messageId}`, {
      method: 'DELETE',
      headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
    });
    res.json({ deleted: true, id: messageId });
  } catch (err) {
    handleError(res, err);
  }
});

// Bulk delete recent messages (1-100 under 14 days old)
app.post('/api/discord/channels/:channelId/messages/bulk-delete', verifyMutationRequest, async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    const rawCount = Number(req.body?.count);
    const count = Number.isInteger(rawCount) ? Math.min(Math.max(rawCount, 1), 100) : 10;
    const recent = await discordFetch<Array<{ id: string; timestamp: string }>>(
      `/channels/${channelId}/messages?limit=${count}`
    );
    const cutoff = Date.now() - 13.5 * 24 * 60 * 60 * 1000;
    const ids = recent
      .filter((m) => Date.parse(m.timestamp) > cutoff)
      .map((m) => m.id);
    if (ids.length === 0) {
      res.json({ deletedCount: 0 });
      return;
    }
    if (ids.length === 1) {
      await discordFetch(`/channels/${channelId}/messages/${ids[0]}`, {
        method: 'DELETE',
        headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
      });
    } else {
      await discordFetch(`/channels/${channelId}/messages/bulk-delete`, {
        method: 'POST',
        headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
        body: JSON.stringify({ messages: ids }),
      });
    }
    res.json({ deletedCount: ids.length });
  } catch (err) {
    handleError(res, err);
  }
});

// Pin / unpin messages
app.put('/api/discord/channels/:channelId/pins/:messageId', verifyMutationRequest, async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    const messageId = validateSnowflake(req.params.messageId, 'message ID');
    await discordFetch(`/channels/${channelId}/pins/${messageId}`, { method: 'PUT' });
    res.json({ pinned: true, id: messageId });
  } catch (err) {
    handleError(res, err);
  }
});

app.delete('/api/discord/channels/:channelId/pins/:messageId', verifyMutationRequest, async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    const messageId = validateSnowflake(req.params.messageId, 'message ID');
    await discordFetch(`/channels/${channelId}/pins/${messageId}`, { method: 'DELETE' });
    res.json({ pinned: false, id: messageId });
  } catch (err) {
    handleError(res, err);
  }
});

// Add bot reaction to a message
app.put(
  '/api/discord/channels/:channelId/messages/:messageId/reactions/:emoji',
  verifyMutationRequest,
  async (req, res) => {
    try {
      const channelId = validateSnowflake(req.params.channelId, 'channel ID');
      const messageId = validateSnowflake(req.params.messageId, 'message ID');
      const emoji = typeof req.params.emoji === 'string' ? req.params.emoji.trim().slice(0, 64) : '';
      if (!emoji) {
        res.status(400).json({ error: 'Emoji is required.' });
        return;
      }
      await discordFetch(
        `/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`,
        { method: 'PUT' }
      );
      res.json({ reacted: true, emoji });
    } catch (err) {
      handleError(res, err);
    }
  }
);

// Channel permission overwrites
app.get('/api/discord/channels/:channelId/permissions', async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    const ch = await discordFetch<{
      id: string;
      permission_overwrites?: Array<{ id: string; type: number; allow: string; deny: string }>;
    }>(`/channels/${channelId}`);
    res.json({
      channelId: ch.id,
      overwrites: (ch.permission_overwrites ?? []).map((ow) => ({
        id: ow.id,
        type: ow.type === 1 ? 'member' : 'role',
        allow: ow.allow,
        deny: ow.deny,
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

app.put('/api/discord/channels/:channelId/permissions/:overwriteId', verifyMutationRequest, async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    const overwriteId = validateSnowflake(req.params.overwriteId, 'role or member ID');
    const type = req.body?.type === 'member' || req.body?.type === 1 ? 1 : 0;
    const allow = typeof req.body?.allow === 'string' && /^\d+$/.test(req.body.allow.trim()) ? req.body.allow.trim() : '0';
    const deny = typeof req.body?.deny === 'string' && /^\d+$/.test(req.body.deny.trim()) ? req.body.deny.trim() : '0';

    await discordFetch(`/channels/${channelId}/permissions/${overwriteId}`, {
      method: 'PUT',
      headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
      body: JSON.stringify({ type, allow, deny }),
    });
    res.json({ updated: true, overwriteId, type: type === 1 ? 'member' : 'role', allow, deny });
  } catch (err) {
    handleError(res, err);
  }
});

app.delete('/api/discord/channels/:channelId/permissions/:overwriteId', verifyMutationRequest, async (req, res) => {
  try {
    const channelId = validateSnowflake(req.params.channelId, 'channel ID');
    const overwriteId = validateSnowflake(req.params.overwriteId, 'role or member ID');
    await discordFetch(`/channels/${channelId}/permissions/${overwriteId}`, {
      method: 'DELETE',
      headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
    });
    res.json({ deleted: true, overwriteId });
  } catch (err) {
    handleError(res, err);
  }
});

// Member detail & moderation
app.get('/api/discord/guilds/:guildId/members/:userId', async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const userId = validateSnowflake(req.params.userId, 'user ID');
    const member = await discordFetch<{
      nick?: string | null;
      roles?: string[];
      joined_at?: string;
      communication_disabled_until?: string | null;
      mute?: boolean;
      deaf?: boolean;
      user?: {
        id: string;
        username: string;
        global_name?: string | null;
        avatar?: string | null;
        bot?: boolean;
      };
    }>(`/guilds/${guildId}/members/${userId}`);

    res.json({
      id: member.user?.id ?? userId,
      username: member.user?.username ?? 'unknown',
      globalName: member.user?.global_name ?? null,
      nick: member.nick ?? null,
      avatarUrl: buildUserAvatarUrl(member.user),
      bot: Boolean(member.user?.bot),
      roles: member.roles ?? [],
      joinedAt: member.joined_at ?? null,
      timeoutUntil: member.communication_disabled_until ?? null,
      voiceMute: Boolean(member.mute),
      voiceDeaf: Boolean(member.deaf),
    });
  } catch (err) {
    handleError(res, err);
  }
});

app.patch('/api/discord/guilds/:guildId/members/:userId', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const userId = validateSnowflake(req.params.userId, 'user ID');
    const body: Record<string, unknown> = {};
    if (req.body?.nick === null) {
      body.nick = null;
    } else if (typeof req.body?.nick === 'string') {
      body.nick = req.body.nick.trim().slice(0, 32) || null;
    }
    if (typeof req.body?.mute === 'boolean') body.mute = req.body.mute;
    if (typeof req.body?.deaf === 'boolean') body.deaf = req.body.deaf;
    if (req.body?.channelId === null) body.channel_id = null;
    else if (typeof req.body?.channelId === 'string' && SNOWFLAKE_RE.test(req.body.channelId.trim())) {
      body.channel_id = req.body.channelId.trim();
    }
    if (Object.keys(body).length === 0) {
      res.status(400).json({ error: 'Nothing to update.' });
      return;
    }
    await discordFetch(`/guilds/${guildId}/members/${userId}`, {
      method: 'PATCH',
      headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
      body: JSON.stringify(body),
    });
    res.json({ updated: true, userId });
  } catch (err) {
    handleError(res, err);
  }
});

app.put('/api/discord/guilds/:guildId/members/:userId/roles/:roleId', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const userId = validateSnowflake(req.params.userId, 'user ID');
    const roleId = validateSnowflake(req.params.roleId, 'role ID');
    await discordFetch(`/guilds/${guildId}/members/${userId}/roles/${roleId}`, {
      method: 'PUT',
      headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
    });
    res.json({ added: true, userId, roleId });
  } catch (err) {
    handleError(res, err);
  }
});

app.delete('/api/discord/guilds/:guildId/members/:userId/roles/:roleId', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const userId = validateSnowflake(req.params.userId, 'user ID');
    const roleId = validateSnowflake(req.params.roleId, 'role ID');
    await discordFetch(`/guilds/${guildId}/members/${userId}/roles/${roleId}`, {
      method: 'DELETE',
      headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
    });
    res.json({ removed: true, userId, roleId });
  } catch (err) {
    handleError(res, err);
  }
});

app.post('/api/discord/guilds/:guildId/members/:userId/timeout', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const userId = validateSnowflake(req.params.userId, 'user ID');
    const rawMinutes = req.body?.minutes;
    let until: string | null = null;
    if (typeof rawMinutes === 'number' && Number.isFinite(rawMinutes) && rawMinutes > 0) {
      const clamped = Math.min(rawMinutes, 40320); // max 28 days
      until = new Date(Date.now() + clamped * 60_000).toISOString();
    }
    await discordFetch(`/guilds/${guildId}/members/${userId}`, {
      method: 'PATCH',
      headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
      body: JSON.stringify({ communication_disabled_until: until }),
    });
    res.json({ updated: true, userId, timeoutUntil: until });
  } catch (err) {
    handleError(res, err);
  }
});

app.post('/api/discord/guilds/:guildId/members/:userId/kick', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const userId = validateSnowflake(req.params.userId, 'user ID');
    await discordFetch(`/guilds/${guildId}/members/${userId}`, {
      method: 'DELETE',
      headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
    });
    res.json({ kicked: true, userId });
  } catch (err) {
    handleError(res, err);
  }
});

app.post('/api/discord/guilds/:guildId/members/:userId/ban', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const userId = validateSnowflake(req.params.userId, 'user ID');
    const rawSeconds = Number(req.body?.deleteMessageSeconds);
    const deleteMessageSeconds = Number.isInteger(rawSeconds)
      ? Math.min(Math.max(rawSeconds, 0), 604800)
      : 0;
    await discordFetch(`/guilds/${guildId}/bans/${userId}`, {
      method: 'PUT',
      headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
      body: JSON.stringify({ delete_message_seconds: deleteMessageSeconds }),
    });
    res.json({ banned: true, userId });
  } catch (err) {
    handleError(res, err);
  }
});

app.get('/api/discord/guilds/:guildId/bans', async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const rawBans = await discordFetch<
      Array<{
        reason?: string | null;
        user: {
          id: string;
          username: string;
          global_name?: string | null;
          avatar?: string | null;
          bot?: boolean;
        };
      }>
    >(`/guilds/${guildId}/bans?limit=100`);
    res.json({
      bans: rawBans.map((b) => ({
        reason: b.reason ?? null,
        userId: b.user.id,
        username: b.user.username,
        globalName: b.user.global_name ?? null,
        avatarUrl: buildUserAvatarUrl(b.user),
        bot: Boolean(b.user.bot),
      })),
    });
  } catch (err) {
    handleError(res, err);
  }
});

app.delete('/api/discord/guilds/:guildId/bans/:userId', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const userId = validateSnowflake(req.params.userId, 'user ID');
    await discordFetch(`/guilds/${guildId}/bans/${userId}`, {
      method: 'DELETE',
      headers: { 'X-Audit-Log-Reason': encodeAuditReason(req.body?.reason) },
    });
    res.json({ unbanned: true, userId });
  } catch (err) {
    handleError(res, err);
  }
});

// Read-only full server audit (security, permissions, channels, roles, automod, onboarding)
app.get('/api/discord/guilds/:guildId/audit', async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const [guild, channels, roles, emojis, stickers] = await Promise.all([
      discordFetch<Record<string, unknown>>(`/guilds/${guildId}?with_counts=true`),
      discordFetch<Array<Record<string, unknown>>>(`/guilds/${guildId}/channels`),
      discordFetch<Array<Record<string, unknown>>>(`/guilds/${guildId}/roles`),
      discordFetch<Array<Record<string, unknown>>>(`/guilds/${guildId}/emojis`),
      discordFetch<Array<Record<string, unknown>>>(`/guilds/${guildId}/stickers`),
    ]);

    let automodRules: Array<Record<string, unknown>> = [];
    let automodError: string | null = null;
    try {
      automodRules = await discordFetch<Array<Record<string, unknown>>>(`/guilds/${guildId}/auto-moderation/rules`);
    } catch (e) {
      automodError = e instanceof Error ? e.message : 'unavailable';
    }

    let onboarding: Record<string, unknown> | null = null;
    let onboardingError: string | null = null;
    try {
      onboarding = await discordFetch<Record<string, unknown>>(`/guilds/${guildId}/onboarding`);
    } catch (e) {
      onboardingError = e instanceof Error ? e.message : 'unavailable';
    }

    let invitesCount: number | null = null;
    let permanentInvites = 0;
    try {
      const invites = await discordFetch<Array<Record<string, unknown>>>(`/guilds/${guildId}/invites`);
      invitesCount = invites.length;
      permanentInvites = invites.filter((i) => i.max_age === 0).length;
    } catch {
      // Missing Manage Guild or similar
    }

    let webhooksCount: number | null = null;
    try {
      const webhooks = await discordFetch<Array<Record<string, unknown>>>(`/guilds/${guildId}/webhooks`);
      webhooksCount = webhooks.length;
    } catch {
      // Missing Manage Webhooks
    }

    let welcomeScreen: Record<string, unknown> | null = null;
    try {
      welcomeScreen = await discordFetch<Record<string, unknown>>(`/guilds/${guildId}/welcome-screen`);
    } catch {
      // Not configured
    }

    res.json({
      guild: {
        id: guild.id,
        name: guild.name,
        description: guild.description,
        verification_level: guild.verification_level,
        default_message_notifications: guild.default_message_notifications,
        explicit_content_filter: guild.explicit_content_filter,
        mfa_level: guild.mfa_level,
        nsfw_level: guild.nsfw_level,
        premium_tier: guild.premium_tier,
        premium_subscription_count: guild.premium_subscription_count,
        approximate_member_count: guild.approximate_member_count,
        approximate_presence_count: guild.approximate_presence_count,
        system_channel_id: guild.system_channel_id,
        system_channel_flags: guild.system_channel_flags,
        rules_channel_id: guild.rules_channel_id,
        public_updates_channel_id: guild.public_updates_channel_id,
        safety_alerts_channel_id: guild.safety_alerts_channel_id,
        afk_channel_id: guild.afk_channel_id,
        afk_timeout: guild.afk_timeout,
        banner: Boolean(guild.banner),
        splash: Boolean(guild.splash),
        vanity_url_code: guild.vanity_url_code ?? null,
        features: guild.features,
        preferred_locale: guild.preferred_locale,
      },
      counts: {
        channels: channels.length,
        roles: roles.length,
        emojis: emojis.length,
        stickers: stickers.length,
        invites: invitesCount,
        permanentInvites,
        webhooks: webhooksCount,
      },
      roles: roles.map((r) => ({
        id: r.id,
        name: r.name,
        color: r.color,
        position: r.position,
        hoist: r.hoist,
        mentionable: r.mentionable,
        managed: r.managed,
        permissions: r.permissions,
      })),
      channels: channels.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        parent_id: c.parent_id ?? null,
        position: c.position,
        topic: c.topic ?? null,
        nsfw: Boolean(c.nsfw),
        rate_limit_per_user: c.rate_limit_per_user ?? 0,
        permission_overwrites: c.permission_overwrites ?? [],
      })),
      automodRules: automodRules.map((r) => ({
        name: r.name,
        enabled: r.enabled,
        event_type: r.event_type,
        trigger_type: r.trigger_type,
      })),
      automodError,
      onboarding: onboarding
        ? {
            enabled: onboarding.enabled,
            mode: onboarding.mode,
            default_channel_ids: onboarding.default_channel_ids,
            promptsCount: Array.isArray(onboarding.prompts) ? onboarding.prompts.length : 0,
            prompts: onboarding.prompts,
          }
        : null,
      onboardingError,
      welcomeScreen,
    });
  } catch (err) {
    handleError(res, err);
  }
});

// Bot Guard (contextual Strong Bot protection: 3 warnings -> timeout)
app.get('/api/discord/guilds/:guildId/guard', (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    res.json(getGuildGuardSnapshot(guildId));
  } catch (err) {
    handleError(res, err);
  }
});

app.patch('/api/discord/guilds/:guildId/guard', verifyMutationRequest, (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const patch: Record<string, unknown> = {};
    if (typeof req.body?.enabled === 'boolean') patch.enabled = req.body.enabled;
    if (Number.isInteger(req.body?.maxWarnings)) patch.maxWarnings = req.body.maxWarnings;
    if (Number.isInteger(req.body?.timeoutMinutes)) patch.timeoutMinutes = req.body.timeoutMinutes;
    if (typeof req.body?.escalateTimeouts === 'boolean') {
      patch.escalateTimeouts = req.body.escalateTimeouts;
    }
    if (typeof req.body?.escalationMultiplier === 'number') {
      patch.escalationMultiplier = req.body.escalationMultiplier;
    }
    if (Number.isInteger(req.body?.maxTimeoutMinutes)) {
      patch.maxTimeoutMinutes = req.body.maxTimeoutMinutes;
    }
    if (typeof req.body?.confidenceThreshold === 'number') {
      patch.confidenceThreshold = req.body.confidenceThreshold;
    }
    if (req.body?.logChannelId === null) {
      patch.logChannelId = null;
    } else if (typeof req.body?.logChannelId === 'string') {
      patch.logChannelId = validateSnowflake(req.body.logChannelId, 'log channel ID');
    }
    const config = updateGuildGuardConfig(guildId, patch);
    res.json({ config });
  } catch (err) {
    handleError(res, err);
  }
});

app.post('/api/discord/guilds/:guildId/guard/reconnect', verifyMutationRequest, (_req, res) => {
  retryBotGuardConnection();
  res.json({ ok: true });
});

app.post('/api/discord/guilds/:guildId/guard/test', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 800) : '';
    const authorName =
      typeof req.body?.authorName === 'string' && req.body.authorName.trim()
        ? req.body.authorName.trim().slice(0, 64)
        : 'member';
    const rawContext: unknown[] = Array.isArray(req.body?.contextMessages) ? req.body.contextMessages : [];
    const contextMessages: ContextMessageInput[] = rawContext
      .filter(
        (m: unknown): m is { author?: unknown; content?: unknown; isBot?: unknown } =>
          Boolean(m) && typeof m === 'object'
      )
      .slice(-12)
      .map((m) => ({
        author: typeof m.author === 'string' && m.author.trim() ? m.author.trim().slice(0, 64) : 'user',
        content: typeof m.content === 'string' ? m.content.trim().slice(0, 300) : '',
        isBot: Boolean(m.isBot),
      }))
      .filter((m) => m.content.length > 0);

    if (!message) {
      res.status(400).json({ error: 'Enter a message to test.' });
      return;
    }

    const { config } = getGuildGuardSnapshot(guildId);
    const verdict = await analyzeMessageContext({
      message,
      authorName,
      contextMessages,
      confidenceThreshold: config.confidenceThreshold,
    });
    res.json({ verdict });
  } catch (err) {
    handleError(res, err);
  }
});

app.delete(
  '/api/discord/guilds/:guildId/guard/warnings/:userId',
  verifyMutationRequest,
  (req, res) => {
    try {
      const guildId = resolveGuildIdParam(req.params.guildId);
      const userId = validateSnowflake(req.params.userId, 'user ID');
      const cleared = clearUserWarnings(guildId, userId);
      res.json({ cleared, userId });
    } catch (err) {
      handleError(res, err);
    }
  }
);

// Mod Oversight (audit-log monitoring -> staff chat explanation -> Gemini abuse review -> punishment)
app.get('/api/discord/guilds/:guildId/oversight', (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    res.json(getGuildOversightSnapshot(guildId));
  } catch (err) {
    handleError(res, err);
  }
});

app.patch('/api/discord/guilds/:guildId/oversight', verifyMutationRequest, (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const patch: Record<string, unknown> = {};
    if (typeof req.body?.enabled === 'boolean') patch.enabled = req.body.enabled;
    if (typeof req.body?.ignoreOwner === 'boolean') patch.ignoreOwner = req.body.ignoreOwner;
    if (typeof req.body?.stripModRolesOnHigh === 'boolean') {
      patch.stripModRolesOnHigh = req.body.stripModRolesOnHigh;
    }
    if (typeof req.body?.autoRevertOnAbuse === 'boolean') {
      patch.autoRevertOnAbuse = req.body.autoRevertOnAbuse;
    }
    if (typeof req.body?.confidenceThreshold === 'number') {
      patch.confidenceThreshold = req.body.confidenceThreshold;
    }
    if (Number.isInteger(req.body?.reminderMinutes)) {
      patch.reminderMinutes = req.body.reminderMinutes;
    }
    if (Number.isInteger(req.body?.responseDeadlineMinutes)) {
      patch.responseDeadlineMinutes = req.body.responseDeadlineMinutes;
    }
    if (Number.isInteger(req.body?.mediumTimeoutMinutes)) {
      patch.mediumTimeoutMinutes = req.body.mediumTimeoutMinutes;
    }
    if (Number.isInteger(req.body?.highTimeoutMinutes)) {
      patch.highTimeoutMinutes = req.body.highTimeoutMinutes;
    }
    if (req.body?.staffChatChannelId === null) {
      patch.staffChatChannelId = null;
    } else if (typeof req.body?.staffChatChannelId === 'string') {
      patch.staffChatChannelId = validateSnowflake(
        req.body.staffChatChannelId,
        'staff chat channel ID'
      );
    }
    if (req.body?.logChannelId === null) {
      patch.logChannelId = null;
    } else if (typeof req.body?.logChannelId === 'string') {
      patch.logChannelId = validateSnowflake(req.body.logChannelId, 'log channel ID');
    }
    const config = updateGuildOversightConfig(guildId, patch);
    res.json({ config });
  } catch (err) {
    handleError(res, err);
  }
});

app.post('/api/discord/guilds/:guildId/oversight/test', verifyMutationRequest, async (req, res) => {
  try {
    const ai = getGuardAi();
    if (!ai) {
      res.status(503).json({ error: 'GEMINI_API_KEY is not configured.' });
      return;
    }
    const actionLabel =
      typeof req.body?.actionLabel === 'string' && req.body.actionLabel.trim()
        ? req.body.actionLabel.trim().slice(0, 80)
        : 'Member Timeout (60m)';
    const explanation =
      typeof req.body?.explanation === 'string' ? req.body.explanation.trim().slice(0, 1200) : '';
    const auditReason =
      typeof req.body?.auditReason === 'string' && req.body.auditReason.trim()
        ? req.body.auditReason.trim().slice(0, 300)
        : null;
    const attempt = Number.isInteger(req.body?.attempt) ? Math.min(Math.max(req.body.attempt, 1), 2) : 1;
    const highSeverityAction = Boolean(req.body?.highSeverityAction);
    const burstCount5m = Number.isInteger(req.body?.burstCount5m) ? Math.max(0, req.body.burstCount5m) : 0;
    const priorAbuseCount = Number.isInteger(req.body?.priorAbuseCount) ? Math.max(0, req.body.priorAbuseCount) : 0;
    const priorUnansweredCount = Number.isInteger(req.body?.priorUnansweredCount)
      ? Math.max(0, req.body.priorUnansweredCount)
      : 0;

    if (!explanation) {
      res.status(400).json({ error: 'Provide a moderator explanation to test.' });
      return;
    }

    const verdict = await evaluateModeratorExplanation(ai, {
      actionLabel,
      actionDetails: actionLabel,
      auditReason,
      moderatorName: 'test_moderator',
      targetName: 'test_member',
      explanations: [explanation],
      attempt,
      priorAbuseCount,
      priorUnansweredCount,
      highSeverityAction,
      burstCount5m,
    });
    res.json({ verdict });
  } catch (err) {
    handleError(res, err);
  }
});

app.post(
  '/api/discord/guilds/:guildId/oversight/cases/:caseId/dismiss',
  verifyMutationRequest,
  (req, res) => {
    try {
      const guildId = resolveGuildIdParam(req.params.guildId);
      const caseId = String(req.params.caseId || '').trim();
      if (!/^M-\d+$/.test(caseId)) {
        res.status(400).json({ error: 'Invalid case ID.' });
        return;
      }
      const dismissed = dismissOversightCase(guildId, caseId);
      res.json({ dismissed, caseId });
    } catch (err) {
      handleError(res, err);
    }
  }
);

// Staff Desk (token-budgeted live Gemini query executor in a private staff channel)
app.get('/api/discord/guilds/:guildId/helpdesk', (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    res.json(getGuildHelpdeskSnapshot(guildId));
  } catch (err) {
    handleError(res, err);
  }
});

app.patch('/api/discord/guilds/:guildId/helpdesk', verifyMutationRequest, (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const patch: Record<string, unknown> = {};
    if (typeof req.body?.enabled === 'boolean') patch.enabled = req.body.enabled;
    if (req.body?.channelId === null) {
      patch.channelId = null;
    } else if (typeof req.body?.channelId === 'string') {
      patch.channelId = validateSnowflake(req.body.channelId, 'helpdesk channel ID');
    }
    if (req.body?.logChannelId === null) {
      patch.logChannelId = null;
    } else if (typeof req.body?.logChannelId === 'string') {
      patch.logChannelId = validateSnowflake(req.body.logChannelId, 'log channel ID');
    }
    if (Number.isInteger(req.body?.dailyLimit)) patch.dailyLimit = req.body.dailyLimit;
    if (Number.isInteger(req.body?.perUserHourlyLimit)) {
      patch.perUserHourlyLimit = req.body.perUserHourlyLimit;
    }
    if (Number.isInteger(req.body?.perUserCooldownSeconds)) {
      patch.perUserCooldownSeconds = req.body.perUserCooldownSeconds;
    }
    if (Number.isInteger(req.body?.maxQueryChars)) patch.maxQueryChars = req.body.maxQueryChars;
    if (typeof req.body?.confidenceThreshold === 'number') {
      patch.confidenceThreshold = req.body.confidenceThreshold;
    }
    if (Array.isArray(req.body?.allowedRoleIds)) {
      patch.allowedRoleIds = (req.body.allowedRoleIds as unknown[]).filter(
        (id): id is string => typeof id === 'string' && SNOWFLAKE_RE.test(id)
      );
    }
    const config = updateGuildHelpdeskConfig(guildId, patch);
    res.json({ config });
  } catch (err) {
    handleError(res, err);
  }
});

app.post('/api/discord/guilds/:guildId/helpdesk/test', verifyMutationRequest, async (req, res) => {
  try {
    const guildId = resolveGuildIdParam(req.params.guildId);
    const token = getBotToken();
    if (!token) {
      throw new DiscordApiError(503, 'DISCORD_BOT_TOKEN is not configured.', 'MISSING_TOKEN');
    }
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    if (!query) {
      res.status(400).json({ error: 'Enter a staff query to dry-run.' });
      return;
    }
    const plan = await runDryPlanTest(oversightDeps, token, guildId, query);
    res.json({ plan });
  } catch (err) {
    handleError(res, err);
  }
});

// STRONG BOT: TRIBUNAL (Discord Activity & Standalone Browser game endpoints)
app.post('/api/charge', async (req, res) => {
  try {
    const playerName = typeof req.body?.playerName === 'string' ? req.body.playerName : 'Defendant';
    const round = Number(req.body?.round) || 1;
    const previousCharges = Array.isArray(req.body?.previousCharges)
      ? (req.body.previousCharges as unknown[]).filter((c): c is string => typeof c === 'string')
      : [];
    const charge = await generateTribunalCharge({ playerName, round, previousCharges });
    res.json(charge);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to generate charge citation.';
    console.warn('[Tribunal] /api/charge error:', message);
    res.status(502).json({ error: message });
  }
});

app.post('/api/judge', async (req, res) => {
  try {
    const playerName = typeof req.body?.playerName === 'string' ? req.body.playerName : 'Defendant';
    const charge = typeof req.body?.charge === 'string' ? req.body.charge : '';
    const defense = typeof req.body?.defense === 'string' ? req.body.defense : '';
    const round = Number(req.body?.round) || 1;
    if (!charge.trim()) {
      res.status(400).json({ error: 'Active charge is required for judgment.' });
      return;
    }
    const verdict = await judgeTribunalDefense({ playerName, charge, defense, round });
    res.json(verdict);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to render Tribunal verdict.';
    console.warn('[Tribunal] /api/judge error:', message);
    res.status(502).json({ error: message });
  }
});

// Discord Activity OAuth2 token exchange + automatic server join (guilds.join)
app.post('/api/discord/token', async (req, res) => {
  try {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    if (!code) {
      res.status(400).json({ error: 'Missing OAuth2 authorization code.' });
      return;
    }

    const clientId = process.env.VITE_DISCORD_CLIENT_ID?.trim() ?? '';
    const clientSecret = process.env.DISCORD_CLIENT_SECRET?.trim() ?? '';
    if (!clientId || !clientSecret) {
      res.status(503).json({
        error: 'Discord OAuth2 credentials (VITE_DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET) are not configured.',
      });
      return;
    }

    // 1. Exchange authorization code for access_token
    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: 'https://127.0.0.1',
    });

    const tokenRes = await fetch(`${DISCORD_API_BASE}/oauth2/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'GuildDesk/1.0',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(12_000),
    });

    const tokenData = (await tokenRes.json().catch(() => ({}))) as Record<string, unknown>;
    const accessToken = typeof tokenData.access_token === 'string' ? tokenData.access_token : '';
    if (!tokenRes.ok || !accessToken) {
      const msg =
        typeof tokenData.error_description === 'string'
          ? tokenData.error_description
          : `Discord OAuth2 token exchange failed (HTTP ${tokenRes.status}).`;
      res.status(tokenRes.status >= 400 && tokenRes.status < 500 ? 400 : 502).json({ error: msg });
      return;
    }

    // 2. Fetch authenticated user profile
    const userRes = await fetch(`${DISCORD_API_BASE}/users/@me`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'GuildDesk/1.0',
      },
      signal: AbortSignal.timeout(12_000),
    });

    const userData = (await userRes.json().catch(() => ({}))) as Record<string, unknown>;
    const userId = typeof userData.id === 'string' ? userData.id : '';
    if (!userRes.ok || !userId) {
      res.status(502).json({ error: `Failed to fetch Discord user profile (HTTP ${userRes.status}).` });
      return;
    }

    const user = {
      id: userId,
      username: typeof userData.username === 'string' ? userData.username : 'defendant',
      global_name: typeof userData.global_name === 'string' ? userData.global_name : null,
      avatar: typeof userData.avatar === 'string' ? userData.avatar : null,
    };

    // 3. Automatically add the user to TARGET_GUILD_ID (graceful fallback on error)
    let joinedGuild = false;
    const targetGuildId =
      process.env.TARGET_GUILD_ID?.trim() || process.env.GUILD_ID?.trim() || '';
    const botToken = getBotToken();

    if (targetGuildId && SNOWFLAKE_RE.test(targetGuildId) && botToken) {
      try {
        const joinRes = await fetch(
          `${DISCORD_API_BASE}/guilds/${targetGuildId}/members/${user.id}`,
          {
            method: 'PUT',
            headers: {
              Authorization: `Bot ${botToken}`,
              'Content-Type': 'application/json',
              'User-Agent': 'GuildDesk/1.0',
            },
            body: JSON.stringify({ access_token: accessToken }),
            signal: AbortSignal.timeout(12_000),
          }
        );

        // 201 Created = newly added, 204 No Content = already a member
        if (joinRes.status === 201 || joinRes.status === 204) {
          joinedGuild = true;
        } else {
          const errBody = (await joinRes.json().catch(() => ({}))) as Record<string, unknown>;
          const reason = typeof errBody.message === 'string' ? errBody.message : `HTTP ${joinRes.status}`;
          console.warn(`[Tribunal] Guild auto-join did not succeed for user ${user.id}: ${reason}`);
        }
      } catch (err) {
        console.warn(
          '[Tribunal] Guild auto-join error:',
          err instanceof Error ? err.message : 'Network error'
        );
      }
    }

    res.json({
      access_token: accessToken,
      user,
      joinedGuild,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Discord token exchange failed.';
    console.warn('[Tribunal] /api/discord/token error:', message);
    res.status(502).json({ error: message });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`GuildDesk server listening on http://localhost:${port}`);
    startBotGuard();
  });
}

process.on('SIGTERM', () => {
  stopBotGuard();
  process.exit(0);
});
process.on('SIGINT', () => {
  stopBotGuard();
  process.exit(0);
});

startServer().catch((err) => {
  console.error('Failed to start GuildDesk server:', err);
  process.exit(1);
});
