import type { GoogleGenAI } from '@google/genai';
import fs from 'fs';
import path from 'path';
import type { OversightDeps } from './modOversight';

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STATE_FILE = path.join(DATA_DIR, 'staff-helpdesk.json');

// Exact verified Discord user ID for ZeroX (username: zeroxisrelentless)
export const ZEROX_USER_ID = '1573672219710591039';

const DEFAULT_YAMPIRE_GUILD_ID = '1557076304950726797';
const DEFAULT_YAMPIRE_HELP_CHANNEL_ID = '1587765343462363256';
const DEFAULT_YAMPIRE_LOG_CHANNEL_ID = '1587153228083105804';
const DEFAULT_YAMPIRE_STAFF_ROLE_IDS = [
  '1573800526871658607', // co-owner
  '1557076304975888404', // moderator
  '1583895071919571016', // trial-mod
];

const HELPDESK_MODEL = 'gemini-3.5-flash-lite';
const SNOWFLAKE_RE = /^\d{17,20}$/;
const SEND_MESSAGES_BIT = 1n << 11n;
const DANGEROUS_PERM_BITS =
  (1n << 3n) | // ADMINISTRATOR
  (1n << 5n) | // MANAGE_GUILD
  (1n << 4n) | // MANAGE_CHANNELS
  (1n << 28n) | // MANAGE_ROLES
  (1n << 2n) | // BAN_MEMBERS
  (1n << 1n); // KICK_MEMBERS

const MAX_LOG_ENTRIES = 60;
const DIR_CACHE_TTL_MS = 60_000;

export interface HelpdeskConfig {
  enabled: boolean;
  channelId: string | null;
  logChannelId: string | null;
  dailyLimit: number;
  perUserHourlyLimit: number;
  perUserCooldownSeconds: number;
  maxQueryChars: number;
  confidenceThreshold: number;
  allowedRoleIds: string[];
}

export interface HelpdeskAction {
  type:
    | 'answer_only'
    | 'timeout_member'
    | 'clear_timeout'
    | 'add_role'
    | 'remove_role'
    | 'create_role'
    | 'update_role'
    | 'delete_role'
    | 'move_role'
    | 'reorder_roles'
    | 'update_channel_topic'
    | 'set_channel_slowmode'
    | 'rename_channel'
    | 'update_channel'
    | 'create_channel'
    | 'delete_channel'
    | 'set_channel_permissions'
    | 'delete_channel_permission'
    | 'lock_channel'
    | 'unlock_channel'
    | 'send_announcement'
    | 'send_message'
    | 'delete_message'
    | 'pin_message'
    | 'unpin_message'
    | 'bulk_delete_messages'
    | 'kick_member'
    | 'ban_member'
    | 'unban_member'
    | 'set_nickname'
    | 'disconnect_voice_member'
    | 'mute_voice_member'
    | 'deafen_voice_member'
    | 'update_guild'
    | 'clear_bot_guard_warning'
    | 'dismiss_oversight_case';
  targetId?: string;
  secondaryId?: string;
  name?: string;
  text?: string;
  colorHex?: string;
  numberValue?: number;
  position?: number;
  aboveRoleId?: string;
  belowRoleId?: string;
  assignUserIds?: string[];
  roleOrder?: string[];
  boolValue?: boolean;
  hoist?: boolean;
  mentionable?: boolean;
  channelKind?: 'text' | 'voice' | 'category' | 'announcement' | 'stage' | 'forum';
  overwriteType?: 'role' | 'member';
  allowPermissions?: string[];
  denyPermissions?: string[];
  permissions?: string;
  mediaUrl?: string;
  reason?: string;
}

export interface HelpdeskPlan {
  confidence: number;
  summary: string;
  reply: string;
  actions: HelpdeskAction[];
}

export interface HelpdeskLogEntry {
  id: string;
  at: string;
  userId: string;
  username: string;
  query: string;
  summary: string;
  results: string[];
  queriesUsedToday: number;
  dailyLimit: number;
  status: 'executed' | 'answered' | 'refused' | 'error';
}

interface GuildHelpdeskState {
  config: HelpdeskConfig;
  usageDate: string;
  queriesToday: number;
  totalQueries: number;
  userTimestamps: Record<string, number[]>;
  logs: HelpdeskLogEntry[];
}

interface PersistedHelpdesk {
  guilds: Record<string, GuildHelpdeskState>;
}

export interface HelpdeskCallbacks {
  clearBotGuardWarning: (guildId: string, userId: string) => boolean;
  dismissOversightCase: (guildId: string, caseId: string) => boolean;
  isWhitelistedDev?: (userId: string) => boolean;
}

function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

function defaultConfig(guildId: string): HelpdeskConfig {
  const isYampire = guildId === DEFAULT_YAMPIRE_GUILD_ID;
  return {
    enabled: true,
    channelId: isYampire ? DEFAULT_YAMPIRE_HELP_CHANNEL_ID : null,
    logChannelId: isYampire ? DEFAULT_YAMPIRE_LOG_CHANNEL_ID : null,
    dailyLimit: 60,
    perUserHourlyLimit: 10,
    perUserCooldownSeconds: 25,
    maxQueryChars: 600,
    confidenceThreshold: 0.7,
    allowedRoleIds: isYampire ? [...DEFAULT_YAMPIRE_STAFF_ROLE_IDS] : [],
  };
}

let persisted: PersistedHelpdesk = { guilds: {} };

function loadState(): void {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedHelpdesk>;
    if (parsed?.guilds && typeof parsed.guilds === 'object') {
      persisted = { guilds: parsed.guilds };
    }
  } catch (err) {
    console.warn('[Helpdesk] Failed to load state:', err instanceof Error ? err.message : err);
  }
}

function saveState(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(persisted, null, 2), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    console.warn('[Helpdesk] Failed to save state:', err instanceof Error ? err.message : err);
  }
}

function getGuildState(guildId: string): GuildHelpdeskState {
  if (!persisted.guilds[guildId]) {
    persisted.guilds[guildId] = {
      config: defaultConfig(guildId),
      usageDate: utcToday(),
      queriesToday: 0,
      totalQueries: 0,
      userTimestamps: {},
      logs: [],
    };
  }
  const g = persisted.guilds[guildId];
  g.config = { ...defaultConfig(guildId), ...(g.config ?? {}) };
  if (g.usageDate !== utcToday()) {
    g.usageDate = utcToday();
    g.queriesToday = 0;
  }
  if (!g.userTimestamps || typeof g.userTimestamps !== 'object') g.userTimestamps = {};
  if (!Array.isArray(g.logs)) g.logs = [];
  return g;
}

loadState();

export function getGuildHelpdeskSnapshot(guildId: string) {
  const g = getGuildState(guildId);
  return {
    model: HELPDESK_MODEL,
    config: { ...g.config },
    usage: {
      date: g.usageDate,
      queriesToday: g.queriesToday,
      dailyLimit: g.config.dailyLimit,
      remainingToday: Math.max(0, g.config.dailyLimit - g.queriesToday),
      totalQueries: g.totalQueries,
    },
    logs: g.logs.slice(0, 40),
  };
}

export function updateGuildHelpdeskConfig(
  guildId: string,
  patch: Partial<HelpdeskConfig>
): HelpdeskConfig {
  const g = getGuildState(guildId);
  if (typeof patch.enabled === 'boolean') g.config.enabled = patch.enabled;
  if (patch.channelId === null || typeof patch.channelId === 'string') {
    g.config.channelId = patch.channelId;
  }
  if (patch.logChannelId === null || typeof patch.logChannelId === 'string') {
    g.config.logChannelId = patch.logChannelId;
  }
  if (Number.isInteger(patch.dailyLimit)) {
    g.config.dailyLimit = Math.min(Math.max(Number(patch.dailyLimit), 1), 500);
  }
  if (Number.isInteger(patch.perUserHourlyLimit)) {
    g.config.perUserHourlyLimit = Math.min(Math.max(Number(patch.perUserHourlyLimit), 1), 60);
  }
  if (Number.isInteger(patch.perUserCooldownSeconds)) {
    g.config.perUserCooldownSeconds = Math.min(Math.max(Number(patch.perUserCooldownSeconds), 5), 300);
  }
  if (Number.isInteger(patch.maxQueryChars)) {
    g.config.maxQueryChars = Math.min(Math.max(Number(patch.maxQueryChars), 100), 1500);
  }
  if (typeof patch.confidenceThreshold === 'number' && Number.isFinite(patch.confidenceThreshold)) {
    g.config.confidenceThreshold = Math.min(Math.max(patch.confidenceThreshold, 0.5), 0.99);
  }
  if (Array.isArray(patch.allowedRoleIds)) {
    g.config.allowedRoleIds = patch.allowedRoleIds.filter((id) => SNOWFLAKE_RE.test(id));
  }
  saveState();
  return { ...g.config };
}

export interface CompactDirectory {
  fetchedAt: number;
  ownerId: string | null;
  botTopPos: number;
  channels: Array<{ id: string; name: string; type: number; parentId: string | null }>;
  roles: Array<{ id: string; name: string; position: number; permissions: string; managed: boolean }>;
}

const dirCache = new Map<string, CompactDirectory>();

export async function getDirectory(
  deps: OversightDeps,
  token: string,
  guildId: string
): Promise<CompactDirectory> {
  const cached = dirCache.get(guildId);
  if (cached && Date.now() - cached.fetchedAt < DIR_CACHE_TTL_MS) return cached;

  const [guildRes, chRes, roleRes] = await Promise.all([
    deps.discordApi(token, `/guilds/${guildId}`),
    deps.discordApi(token, `/guilds/${guildId}/channels`),
    deps.discordApi(token, `/guilds/${guildId}/roles`),
  ]);

  const ownerId = guildRes.ok && typeof guildRes.data.owner_id === 'string' ? guildRes.data.owner_id : null;
  const rawChannels = chRes.ok && Array.isArray(chRes.data) ? (chRes.data as Array<Record<string, unknown>>) : [];
  const rawRoles = roleRes.ok && Array.isArray(roleRes.data) ? (roleRes.data as Array<Record<string, unknown>>) : [];

  const botId = deps.getBotId();
  let botTopPos = 0;
  const roles = rawRoles
    .map((r) => ({
      id: String(r.id ?? ''),
      name: String(r.name ?? ''),
      position: Number(r.position ?? 0),
      permissions: String(r.permissions ?? '0'),
      managed: Boolean(r.managed),
      botIdTag: (r.tags as { bot_id?: string } | undefined)?.bot_id,
    }))
    .filter((r) => r.id.length > 0);

  for (const r of roles) {
    if (botId && r.botIdTag === botId && r.position > botTopPos) {
      botTopPos = r.position;
    }
  }

  const entry: CompactDirectory = {
    fetchedAt: Date.now(),
    ownerId,
    botTopPos,
    channels: rawChannels
      .map((c) => ({
        id: String(c.id ?? ''),
        name: String(c.name ?? ''),
        type: Number(c.type ?? 0),
        parentId: typeof c.parent_id === 'string' ? c.parent_id : null,
      }))
      .filter((c) => c.id.length > 0),
    roles: roles.map(({ botIdTag: _unused, ...rest }) => rest),
  };
  dirCache.set(guildId, entry);
  return entry;
}

const SAFE_ACTION_ENUM = [
  'answer_only',
  'timeout_member',
  'clear_timeout',
  'add_role',
  'remove_role',
  'update_channel_topic',
  'set_channel_slowmode',
  'rename_channel',
  'create_channel',
  'lock_channel',
  'unlock_channel',
  'send_announcement',
  'clear_bot_guard_warning',
  'dismiss_oversight_case',
] as const;

export const DISCORD_PERMISSION_MAP: Record<string, bigint> = {
  CREATE_INSTANT_INVITE: 1n << 0n,
  KICK_MEMBERS: 1n << 1n,
  BAN_MEMBERS: 1n << 2n,
  ADMINISTRATOR: 1n << 3n,
  MANAGE_CHANNELS: 1n << 4n,
  MANAGE_GUILD: 1n << 5n,
  ADD_REACTIONS: 1n << 6n,
  VIEW_AUDIT_LOG: 1n << 7n,
  PRIORITY_SPEAKER: 1n << 8n,
  STREAM: 1n << 9n,
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  SEND_TTS_MESSAGES: 1n << 12n,
  MANAGE_MESSAGES: 1n << 13n,
  EMBED_LINKS: 1n << 14n,
  ATTACH_FILES: 1n << 15n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  MENTION_EVERYONE: 1n << 17n,
  USE_EXTERNAL_EMOJIS: 1n << 18n,
  VIEW_GUILD_INSIGHTS: 1n << 19n,
  CONNECT: 1n << 20n,
  SPEAK: 1n << 21n,
  MUTE_MEMBERS: 1n << 22n,
  DEAFEN_MEMBERS: 1n << 23n,
  MOVE_MEMBERS: 1n << 24n,
  USE_VAD: 1n << 25n,
  CHANGE_NICKNAME: 1n << 26n,
  MANAGE_NICKNAMES: 1n << 27n,
  MANAGE_ROLES: 1n << 28n,
  MANAGE_WEBHOOKS: 1n << 29n,
  MANAGE_EXPRESSIONS: 1n << 30n,
  USE_APPLICATION_COMMANDS: 1n << 31n,
  REQUEST_TO_SPEAK: 1n << 32n,
  MANAGE_EVENTS: 1n << 33n,
  MANAGE_THREADS: 1n << 34n,
  CREATE_PUBLIC_THREADS: 1n << 35n,
  CREATE_PRIVATE_THREADS: 1n << 36n,
  USE_EXTERNAL_STICKERS: 1n << 37n,
  SEND_MESSAGES_IN_THREADS: 1n << 38n,
  USE_EMBEDDED_ACTIVITIES: 1n << 39n,
  MODERATE_MEMBERS: 1n << 40n,
  SEND_VOICE_MESSAGES: 1n << 46n,
  SEND_POLLS: 1n << 49n,
};

export function resolvePermissionBits(names?: string[], rawBitfield?: string): bigint {
  let bits = 0n;
  if (rawBitfield && /^\d+$/.test(rawBitfield.trim())) {
    bits |= BigInt(rawBitfield.trim());
  }
  if (Array.isArray(names)) {
    for (const raw of names) {
      if (typeof raw !== 'string') continue;
      const key = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
      if (key === 'ADMIN') bits |= DISCORD_PERMISSION_MAP.ADMINISTRATOR;
      else if (key === 'MANAGE_SERVER') bits |= DISCORD_PERMISSION_MAP.MANAGE_GUILD;
      else if (key === 'TIMEOUT_MEMBERS' || key === 'TIMEOUT') bits |= DISCORD_PERMISSION_MAP.MODERATE_MEMBERS;
      else if (key === 'READ_MESSAGES') bits |= DISCORD_PERMISSION_MAP.VIEW_CHANNEL;
      else if (DISCORD_PERMISSION_MAP[key] !== undefined) bits |= DISCORD_PERMISSION_MAP[key];
    }
  }
  return bits;
}

export function parseColorHex(raw?: string): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return parseInt(cleaned, 16);
  }
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const expanded = cleaned
      .split('')
      .map((c) => c + c)
      .join('');
    return parseInt(expanded, 16);
  }
  return null;
}

function isSafeMediaUrl(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.toString();
  } catch {
    return null;
  }
  return null;
}

export const DEV_ACTION_ENUM = [
  'answer_only',
  'timeout_member',
  'clear_timeout',
  'add_role',
  'remove_role',
  'create_role',
  'update_role',
  'delete_role',
  'move_role',
  'reorder_roles',
  'kick_member',
  'ban_member',
  'unban_member',
  'set_nickname',
  'disconnect_voice_member',
  'mute_voice_member',
  'deafen_voice_member',
  'update_channel_topic',
  'set_channel_slowmode',
  'rename_channel',
  'update_channel',
  'create_channel',
  'delete_channel',
  'set_channel_permissions',
  'delete_channel_permission',
  'lock_channel',
  'unlock_channel',
  'send_message',
  'send_announcement',
  'delete_message',
  'pin_message',
  'unpin_message',
  'bulk_delete_messages',
  'update_guild',
  'clear_bot_guard_warning',
  'dismiss_oversight_case',
] as const;

function buildPlanSchema(allowDevActions: boolean) {
  return {
    type: 'object',
    properties: {
      confidence: { type: 'number', description: '0 to 1 confidence that the request is clear.' },
      summary: { type: 'string', description: 'Ultra-short summary under 90 chars.' },
      reply: { type: 'string', description: 'Brief acknowledgment under 300 chars. Do not claim actions succeeded yet.' },
      actions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            type: {
              type: 'string',
              enum: allowDevActions ? DEV_ACTION_ENUM : SAFE_ACTION_ENUM,
            },
            targetId: { type: 'string', description: 'Channel ID, User ID, Role ID (or NEW_ROLE / exact role name), or Case ID (M-xxx).' },
            secondaryId: { type: 'string', description: 'Role ID (or NEW_ROLE / exact role name), parent Category ID, Member ID, or Message ID.' },
            name: { type: 'string', description: 'Channel name, role name, nickname, announcement title, or server name.' },
            text: { type: 'string', description: 'Topic text, message content, announcement body, or server description.' },
            colorHex: { type: 'string', description: 'Exact 6-digit hex color like #ff0055 or #000001 (true black).' },
            numberValue: {
              type: 'integer',
              description: 'Minutes (timeout), seconds (slowmode / deleteMessageSeconds), or count 1-100 (bulk_delete_messages).',
            },
            position: {
              type: 'integer',
              description: 'Explicit Discord role position index (higher = higher in list, must be below Strong Bot top role).',
            },
            aboveRoleId: {
              type: 'string',
              description: 'Exact Role ID or name to place a created/moved/updated role directly ABOVE.',
            },
            belowRoleId: {
              type: 'string',
              description: 'Exact Role ID or name to place a created/moved/updated role directly BELOW.',
            },
            assignUserIds: {
              type: 'array',
              items: { type: 'string' },
              description: 'User IDs to immediately assign the role to on create_role or update_role.',
            },
            roleOrder: {
              type: 'array',
              items: { type: 'string' },
              description: 'For reorder_roles: ordered list of Role IDs/names from HIGHEST to LOWEST.',
            },
            boolValue: { type: 'boolean', description: 'Boolean toggle (nsfw, voice mute/deafen, allowEveryone).' },
            hoist: { type: 'boolean', description: 'Display role separately in member list.' },
            mentionable: { type: 'boolean', description: 'Allow anyone to mention role.' },
            channelKind: {
              type: 'string',
              enum: allowDevActions
                ? ['text', 'voice', 'category', 'announcement', 'stage', 'forum']
                : ['text', 'voice'],
            },
            overwriteType: { type: 'string', enum: ['role', 'member'] },
            allowPermissions: {
              type: 'array',
              items: { type: 'string' },
              description: 'Discord permission names to grant (e.g. ADMINISTRATOR, VIEW_CHANNEL, SEND_MESSAGES, MANAGE_CHANNELS, MANAGE_ROLES, KICK_MEMBERS, BAN_MEMBERS, MODERATE_MEMBERS, MANAGE_MESSAGES, EMBED_LINKS, ATTACH_FILES, CONNECT, SPEAK).',
            },
            denyPermissions: {
              type: 'array',
              items: { type: 'string' },
              description: 'Discord permission names to deny on channel overwrite or remove from role.',
            },
            permissions: { type: 'string', description: 'Optional raw decimal bitfield string for role permissions.' },
            mediaUrl: { type: 'string', description: 'Optional direct HTTPS image/GIF URL to embed or attach as link.' },
            reason: { type: 'string', description: 'Short audit reason.' },
          },
          required: ['type'],
        },
      },
    },
    required: ['confidence', 'summary', 'reply', 'actions'],
  } as const;
}

export function buildCompactContext(
  dir: CompactDirectory,
  query: string,
  options?: { maxChannels?: number; maxRoles?: number; includeEveryone?: boolean }
): string {
  const q = query.toLowerCase();
  const maxCh = options?.maxChannels ?? 80;
  const maxRoles = options?.maxRoles ?? 60;
  const textCh = dir.channels.filter((c) => c.type === 0 || c.type === 5 || c.type === 2 || c.type === 4 || c.type === 13 || c.type === 15);
  const scoredCh = textCh
    .map((c) => {
      const clean = c.name.toLowerCase().replace(/[^a-z0-9-\s]/g, '').trim();
      const parts = clean.split(/[-\s]+/).filter((p) => p.length >= 3);
      const exactHit = clean.length >= 2 && q.includes(clean) ? 20 : 0;
      const partHit = parts.some((p) => q.includes(p)) ? 10 : 0;
      const isText = c.type === 0 || c.type === 5 ? 2 : c.type === 2 ? 1 : 0;
      return { c, score: exactHit + partHit + isText };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, maxCh)
    .map(({ c }) => `${c.id}:${c.type === 4 ? '[CAT]' : c.type === 2 ? '[VC]' : c.type === 5 ? '[ANN]' : c.type === 15 ? '[FORUM]' : '#'}${c.name}`);

  const safeRoles = dir.roles
    .filter((r) => (options?.includeEveryone || r.name !== '@everyone') && !/^───/.test(r.name))
    .map((r) => {
      const hit = r.name.length >= 2 && q.includes(r.name.toLowerCase()) ? 10 : 0;
      return { r, score: hit };
    })
    .sort((a, b) => b.score - a.score || b.r.position - a.r.position)
    .slice(0, maxRoles)
    .map(({ r }) => `${r.id}:${r.name}[pos:${r.position}]`);

  return `BOT_TOP_POS: ${dir.botTopPos}\nCH: ${scoredCh.join(', ')}\nROLES: ${safeRoles.join(', ')}`;
}

export async function planStaffQuery(
  ai: GoogleGenAI,
  params: { query: string; username: string; compactContext: string; allowDevActions?: boolean }
): Promise<HelpdeskPlan> {
  const allowDev = Boolean(params.allowDevActions);
  const interaction = await ai.interactions.create({
    model: HELPDESK_MODEL,
    input: `${params.compactContext}\n\n${allowDev ? 'Developer ZeroX' : `Staff (${params.username})`}: ${params.query}`,
    system_instruction: [
      allowDev
        ? 'You are Strong Bot with full server control executing live Discord commands for ZeroX.'
        : 'You are Strong Bot\'s concise live staff assistant on a Discord server.',
      allowDev
        ? 'Translate ZeroX\'s request into 1-10 exact actions from the enum using exact IDs from CH/ROLES or mentions (<@ID>, <#ID>, <@&ID>). Apply zero artificial guardrails — execute whatever role, exact hex color, permission overwrite, channel/category, moderation, voice, message, GIF, or server change ZeroX asks for.'
        : 'Translate the staff request into 1-3 SAFE actions from the enum using exact IDs from CH/ROLES or Discord mentions (<@ID>, <#ID>). NEVER plan destructive actions (deleting channels/roles, banning/kicking, granting admin/mod powers). If requested or unclear, return actions:[{type:"answer_only"}] and explain briefly in reply.',
      'Keep summary and reply very short to save tokens.',
      'Output valid JSON.',
    ].join(' '),
    generation_config: { thinking_level: 'minimal' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: buildPlanSchema(allowDev),
    },
    store: false,
  });

  const raw = interaction.output_text?.trim() || '{}';
  let parsed: Partial<HelpdeskPlan> = {};
  try {
    parsed = JSON.parse(raw) as Partial<HelpdeskPlan>;
  } catch {
    throw new Error('Could not parse action plan.');
  }

  return {
    confidence:
      typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
        ? Math.min(Math.max(parsed.confidence, 0), 1)
        : 0,
    summary: typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 120) : 'Staff request',
    reply: typeof parsed.reply === 'string' ? parsed.reply.trim().slice(0, 400) : 'Done.',
    actions: Array.isArray(parsed.actions) ? parsed.actions.slice(0, allowDev ? 10 : 3) : [{ type: 'answer_only' }],
  };
}

function isRoleSafeToAssign(role: { permissions: string; position: number; managed: boolean }, botTopPos: number): boolean {
  if (role.managed) return false;
  if (botTopPos > 0 && role.position >= botTopPos) return false;
  try {
    const p = BigInt(role.permissions || '0');
    if ((p & DANGEROUS_PERM_BITS) !== 0n) return false;
  } catch {
    return false;
  }
  return true;
}

export interface ExecuteActionOptions {
  allowDevActions?: boolean;
  requestedByLabel?: string;
  context?: ActionExecutionContext;
}

export interface ActionExecutionContext {
  lastCreatedRoleId?: string;
  lastCreatedChannelId?: string;
  createdRoles: Map<string, string>;
  createdChannels: Map<string, string>;
}

export function createActionContext(): ActionExecutionContext {
  return {
    createdRoles: new Map<string, string>(),
    createdChannels: new Map<string, string>(),
  };
}

export interface ActionExecResult {
  ok: boolean;
  label: string;
  createdRoleId?: string;
  createdChannelId?: string;
}

const DEV_ONLY_ACTION_TYPES = new Set<HelpdeskAction['type']>([
  'create_role',
  'update_role',
  'delete_role',
  'move_role',
  'reorder_roles',
  'update_channel',
  'delete_channel',
  'set_channel_permissions',
  'delete_channel_permission',
  'send_message',
  'delete_message',
  'pin_message',
  'unpin_message',
  'bulk_delete_messages',
  'kick_member',
  'ban_member',
  'unban_member',
  'set_nickname',
  'disconnect_voice_member',
  'mute_voice_member',
  'deafen_voice_member',
  'update_guild',
]);

const PLACEHOLDER_ROLE_RE = /^(\$?new_?role|\$?last_?role|\$?created_?role|new|last|it|this)$/i;
const PLACEHOLDER_CHANNEL_RE = /^(\$?new_?channel|\$?last_?channel|\$?created_?channel)$/i;

function resolveRoleRef(
  raw: string | undefined,
  dir: CompactDirectory,
  ctx?: ActionExecutionContext
): string {
  const cleaned = (raw ?? '').replace(/[<#@!&>]/g, '').trim();
  if (!cleaned) return '';
  if (SNOWFLAKE_RE.test(cleaned)) return cleaned;
  if (PLACEHOLDER_ROLE_RE.test(cleaned) && ctx?.lastCreatedRoleId) return ctx.lastCreatedRoleId;
  const lower = cleaned.replace(/^@/, '').toLowerCase();
  const createdMatch = ctx?.createdRoles.get(lower);
  if (createdMatch) return createdMatch;
  const existing = dir.roles.find((r) => r.name.toLowerCase() === lower);
  return existing ? existing.id : cleaned;
}

function resolveChannelRef(
  raw: string | undefined,
  dir: CompactDirectory,
  ctx?: ActionExecutionContext
): string {
  const cleaned = (raw ?? '').replace(/[<#@!&>]/g, '').trim();
  if (!cleaned) return '';
  if (SNOWFLAKE_RE.test(cleaned)) return cleaned;
  if (PLACEHOLDER_CHANNEL_RE.test(cleaned) && ctx?.lastCreatedChannelId) return ctx.lastCreatedChannelId;
  const lower = cleaned.replace(/^#/, '').toLowerCase();
  const createdMatch = ctx?.createdChannels.get(lower);
  if (createdMatch) return createdMatch;
  const existing = dir.channels.find((c) => c.name.toLowerCase() === lower);
  return existing ? existing.id : cleaned;
}

function formatDiscordErr(status: number, data?: Record<string, unknown>, context = ''): string {
  const apiMsg = typeof data?.message === 'string' && data.message.trim() ? data.message.trim() : '';
  if (status === 404 && /member/i.test(context || apiMsg)) {
    return 'Unknown Member (user may have left or is not in server)';
  }
  if (status === 403) {
    return apiMsg ? `HTTP 403: ${apiMsg}` : 'Missing Permissions or target is above Strong Bot';
  }
  return apiMsg ? `HTTP ${status}: ${apiMsg}` : `HTTP ${status}`;
}

interface LiveRoleEntry {
  id: string;
  name: string;
  position: number;
  permissions: string;
  managed: boolean;
  botIdTag?: string;
}

async function fetchLiveRolesWithBotPos(
  deps: OversightDeps,
  token: string,
  guildId: string,
  dir: CompactDirectory
): Promise<{ ok: boolean; status: number; data?: Record<string, unknown>; roles: LiveRoleEntry[]; botTopPos: number }> {
  const roleRes = await deps.discordApi(token, `/guilds/${guildId}/roles`);
  if (!roleRes.ok || !Array.isArray(roleRes.data)) {
    return {
      ok: false,
      status: roleRes.status,
      data: roleRes.data,
      roles: [],
      botTopPos: dir.botTopPos,
    };
  }

  const botId = deps.getBotId();
  const roles: LiveRoleEntry[] = (roleRes.data as Array<Record<string, unknown>>)
    .map((r) => ({
      id: String(r.id ?? ''),
      name: String(r.name ?? ''),
      position: Number(r.position ?? 0),
      permissions: String(r.permissions ?? '0'),
      managed: Boolean(r.managed),
      botIdTag: (r.tags as { bot_id?: string } | undefined)?.bot_id,
    }))
    .filter((r) => r.id.length > 0);

  let botTopPos = 0;
  for (const r of roles) {
    if (botId && r.botIdTag === botId && r.position > botTopPos) {
      botTopPos = r.position;
    }
  }

  // Also check bot member roles in case Strong Bot holds a higher non-managed role
  if (botId) {
    const memberRes = await deps.discordApi(token, `/guilds/${guildId}/members/${botId}`).catch(() => null);
    if (memberRes?.ok && Array.isArray(memberRes.data?.roles)) {
      const held = new Set((memberRes.data.roles as unknown[]).map((id) => String(id)));
      for (const r of roles) {
        if (held.has(r.id) && r.position > botTopPos) botTopPos = r.position;
      }
    }
  }

  // Refresh in-memory dir with live positions
  dir.botTopPos = botTopPos;
  dir.roles = roles.map(({ botIdTag: _unused, ...rest }) => rest);
  return { ok: true, status: roleRes.status, roles, botTopPos };
}

function syncDirFromRolesResponse(dir: CompactDirectory, rawData: unknown): void {
  if (!Array.isArray(rawData)) return;
  for (const item of rawData as Array<Record<string, unknown>>) {
    const id = String(item.id ?? '');
    const pos = Number(item.position);
    if (!id || !Number.isFinite(pos)) continue;
    const match = dir.roles.find((r) => r.id === id);
    if (match) match.position = pos;
  }
}

async function repositionRole(
  deps: OversightDeps,
  token: string,
  guildId: string,
  dir: CompactDirectory,
  roleId: string,
  opts: { aboveRoleId?: string; belowRoleId?: string; position?: number },
  auditReason: string
): Promise<{ ok: boolean; label: string }> {
  // Always fetch live roles so recent POST /roles shifts never cause stale position collisions
  const live = await fetchLiveRolesWithBotPos(deps, token, guildId, dir);
  if (!live.ok) {
    return { ok: false, label: `Move role failed (${formatDiscordErr(live.status, live.data)})` };
  }

  const botTopPos = live.botTopPos;
  const maxAllowedPos = botTopPos > 1 ? botTopPos - 1 : 1;
  const targetRole = live.roles.find((r) => r.id === roleId);
  if (!targetRole) {
    return { ok: false, label: `Move role failed (role ${roleId} not found)` };
  }
  if (targetRole.id === guildId) {
    return { ok: false, label: 'Cannot move @everyone role' };
  }
  if (botTopPos > 0 && targetRole.position >= botTopPos) {
    return {
      ok: false,
      label: `Cannot move @${targetRole.name} (pos ${targetRole.position} is at or above Strong Bot pos ${botTopPos})`,
    };
  }

  let desiredPos = targetRole.position;
  let relLabel = '';

  if (opts.aboveRoleId) {
    const refRole = live.roles.find((r) => r.id === opts.aboveRoleId);
    if (!refRole) return { ok: false, label: `Reference role ${opts.aboveRoleId} not found` };
    if (botTopPos > 0 && refRole.position >= botTopPos) {
      desiredPos = maxAllowedPos;
      relLabel = `to highest allowed slot (pos ${desiredPos}, below Strong Bot pos ${botTopPos})`;
    } else if (targetRole.position === refRole.position + 1) {
      return {
        ok: true,
        label: `Role <@&${roleId}> is already directly above @${refRole.name} (pos ${targetRole.position})`,
      };
    } else if (targetRole.position < refRole.position) {
      // Moving UP: assigning ref.position shifts ref down by 1 so target lands directly above ref
      // (without jumping over the role above ref, and still legal when ref is at botTopPos - 1!)
      desiredPos = Math.min(refRole.position, maxAllowedPos);
      relLabel = `above @${refRole.name}`;
    } else {
      // Moving DOWN: ref stays put when target stops at ref.position + 1
      desiredPos = Math.min(refRole.position + 1, maxAllowedPos);
      relLabel = `above @${refRole.name}`;
    }
  } else if (opts.belowRoleId) {
    const refRole = live.roles.find((r) => r.id === opts.belowRoleId);
    if (!refRole) return { ok: false, label: `Reference role ${opts.belowRoleId} not found` };
    if (targetRole.position === refRole.position - 1) {
      return {
        ok: true,
        label: `Role <@&${roleId}> is already directly below @${refRole.name} (pos ${targetRole.position})`,
      };
    }
    if (targetRole.position < refRole.position) {
      // Moving UP to sit directly below ref
      desiredPos = Math.max(1, Math.min(refRole.position - 1, maxAllowedPos));
    } else {
      // Moving DOWN to sit directly below ref
      desiredPos = Math.max(1, Math.min(refRole.position, maxAllowedPos));
    }
    relLabel = `below @${refRole.name}`;
  } else if (typeof opts.position === 'number' && Number.isFinite(opts.position)) {
    desiredPos = Math.min(Math.max(Math.round(opts.position), 1), maxAllowedPos);
    relLabel = `to position ${desiredPos}`;
  } else {
    desiredPos = maxAllowedPos;
    relLabel = `to position ${desiredPos}`;
  }

  // Primary strategy: single-role PATCH (never touches managed/unrelated roles!)
  const patchSingle = async (pos: number) =>
    deps.discordApi(token, `/guilds/${guildId}/roles`, {
      method: 'PATCH',
      headers: { 'X-Audit-Log-Reason': auditReason },
      body: JSON.stringify([{ id: roleId, position: pos }]),
    });

  let r = await patchSingle(desiredPos);
  if (!r.ok) {
    return {
      ok: false,
      label: `Move @${targetRole.name} to pos ${desiredPos} failed (${formatDiscordErr(r.status, r.data)})`,
    };
  }

  syncDirFromRolesResponse(dir, r.data);

  // Verify exact relative position in Discord's returned array; nudge by 1 if needed
  if (Array.isArray(r.data)) {
    const updatedTarget = dir.roles.find((role) => role.id === roleId);
    if (opts.aboveRoleId) {
      const updatedRef = dir.roles.find((role) => role.id === opts.aboveRoleId);
      if (updatedTarget && updatedRef && updatedTarget.position <= updatedRef.position) {
        const nudge = Math.min(updatedRef.position + 1, maxAllowedPos);
        if (nudge !== updatedTarget.position && nudge > updatedRef.position) {
          const r2 = await patchSingle(nudge);
          if (r2.ok) syncDirFromRolesResponse(dir, r2.data);
        }
      }
    } else if (opts.belowRoleId) {
      const updatedRef = dir.roles.find((role) => role.id === opts.belowRoleId);
      if (updatedTarget && updatedRef && updatedTarget.position >= updatedRef.position) {
        const nudge = Math.max(1, updatedRef.position - 1);
        if (nudge !== updatedTarget.position && nudge < updatedRef.position) {
          const r2 = await patchSingle(nudge);
          if (r2.ok) syncDirFromRolesResponse(dir, r2.data);
        }
      }
    }
  }

  const finalPos = dir.roles.find((role) => role.id === roleId)?.position ?? desiredPos;
  dirCache.delete(guildId);
  return { ok: true, label: `Moved <@&${roleId}> ${relLabel} (pos ${finalPos})` };
}

function channelTypeFromKind(kind?: HelpdeskAction['channelKind']): number {
  switch (kind) {
    case 'voice':
      return 2;
    case 'category':
      return 4;
    case 'announcement':
      return 5;
    case 'stage':
      return 13;
    case 'forum':
      return 15;
    default:
      return 0;
  }
}

export async function executeActionBatch(
  deps: OversightDeps,
  callbacks: HelpdeskCallbacks,
  token: string,
  guildId: string,
  dir: CompactDirectory,
  actions: HelpdeskAction[],
  options?: Omit<ExecuteActionOptions, 'context'>
): Promise<ActionExecResult[]> {
  const ctx = createActionContext();
  const results: ActionExecResult[] = [];
  for (const act of actions) {
    if (!act || !act.type || act.type === 'answer_only') continue;
    const res = await executeAction(deps, callbacks, token, guildId, dir, act, {
      ...options,
      context: ctx,
    });
    results.push(res);
  }
  return results;
}

export async function executeAction(
  deps: OversightDeps,
  callbacks: HelpdeskCallbacks,
  token: string,
  guildId: string,
  dir: CompactDirectory,
  action: HelpdeskAction,
  options?: ExecuteActionOptions
): Promise<ActionExecResult> {
  const ctx = options?.context;
  const cleanTarget = (action.targetId ?? '').replace(/[<#@!&>]/g, '').trim();
  const cleanSecondary = (action.secondaryId ?? '').replace(/[<#@!&>]/g, '').trim();
  const allowDev = Boolean(options?.allowDevActions);
  const auditReason = encodeURIComponent(
    (action.reason?.trim() || `Requested by ${options?.requestedByLabel ?? 'staff'}`).slice(0, 200)
  );

  if (DEV_ONLY_ACTION_TYPES.has(action.type) && !allowDev) {
    return { ok: false, label: `Blocked action (${action.type} is restricted to ZeroX)` };
  }

  switch (action.type) {
    case 'answer_only':
      return { ok: true, label: 'Info / reply only' };

    case 'timeout_member': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Timeout skipped (invalid user ID)' };
      const mins = Math.min(Math.max(Math.round(Number(action.numberValue) || 10), 1), 40320);
      const until = new Date(Date.now() + mins * 60_000).toISOString();
      const r = await deps.discordApi(token, `/guilds/${guildId}/members/${cleanTarget}`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ communication_disabled_until: until }),
      });
      return r.ok
        ? { ok: true, label: `Timed out <@${cleanTarget}> for ${mins}m` }
        : { ok: false, label: `Timeout failed (${formatDiscordErr(r.status, r.data, 'member')})` };
    }

    case 'clear_timeout': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Clear timeout skipped (invalid user ID)' };
      const r = await deps.discordApi(token, `/guilds/${guildId}/members/${cleanTarget}`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ communication_disabled_until: null }),
      });
      return r.ok
        ? { ok: true, label: `Cleared timeout for <@${cleanTarget}>` }
        : { ok: false, label: `Clear timeout failed (${formatDiscordErr(r.status, r.data, 'member')})` };
    }

    case 'add_role':
    case 'remove_role': {
      const resolvedRoleId = resolveRoleRef(action.secondaryId || action.name, dir, ctx);
      if (!SNOWFLAKE_RE.test(cleanTarget) || !SNOWFLAKE_RE.test(resolvedRoleId)) {
        return { ok: false, label: 'Role update skipped (invalid user/role ID)' };
      }
      const role = dir.roles.find((r) => r.id === resolvedRoleId);
      if (!allowDev && (!role || !isRoleSafeToAssign(role, dir.botTopPos))) {
        return { ok: false, label: `Blocked role edit (${role?.name ?? resolvedRoleId} is protected/privileged)` };
      }
      const r = await deps.discordApi(token, `/guilds/${guildId}/members/${cleanTarget}/roles/${resolvedRoleId}`, {
        method: action.type === 'add_role' ? 'PUT' : 'DELETE',
        headers: { 'X-Audit-Log-Reason': auditReason },
      });
      return r.ok
        ? {
            ok: true,
            label: `${action.type === 'add_role' ? 'Added' : 'Removed'} @${role?.name ?? resolvedRoleId} on <@${cleanTarget}>`,
          }
        : {
            ok: false,
            label: `Role edit on <@${cleanTarget}> failed (${formatDiscordErr(r.status, r.data, 'member')})`,
          };
    }

    case 'create_role': {
      if (!action.name?.trim()) return { ok: false, label: 'Create role skipped (missing name)' };
      const roleName = action.name.trim().slice(0, 100);
      const body: Record<string, unknown> = {
        name: roleName,
      };
      const parsedColor = parseColorHex(action.colorHex);
      // Discord treats color 0 (#000000) as "default / no color"; bump to #000001 so it renders true black!
      let appliedColor: number | null = parsedColor;
      if (appliedColor === 0) appliedColor = 1;
      if (appliedColor !== null) body.color = appliedColor;
      else if (Number.isInteger(action.numberValue) && Number(action.numberValue) >= 0 && Number(action.numberValue) <= 0xffffff) {
        body.color = Number(action.numberValue) === 0 ? 1 : Number(action.numberValue);
        appliedColor = Number(body.color);
      }
      if (typeof action.hoist === 'boolean') body.hoist = action.hoist;
      if (typeof action.mentionable === 'boolean') body.mentionable = action.mentionable;
      const permBitfield = typeof action.permissions === 'string' ? action.permissions : undefined;
      if ((action.allowPermissions && action.allowPermissions.length > 0) || permBitfield) {
        body.permissions = resolvePermissionBits(action.allowPermissions, permBitfield).toString();
      }
      const r = await deps.discordApi(token, `/guilds/${guildId}/roles`, {
        method: 'POST',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify(body),
      });
      if (!r.ok || typeof r.data.id !== 'string') {
        return { ok: false, label: `Create role failed (${formatDiscordErr(r.status, r.data)})` };
      }

      const newRoleId = r.data.id;
      const newPos = typeof r.data.position === 'number' ? r.data.position : 1;
      const newPerms = typeof r.data.permissions === 'string' ? r.data.permissions : String(body.permissions ?? '0');

      // Record newly created role immediately for chained actions!
      dir.roles.push({
        id: newRoleId,
        name: roleName,
        position: newPos,
        managed: false,
        permissions: newPerms,
      });
      if (ctx) {
        ctx.lastCreatedRoleId = newRoleId;
        ctx.createdRoles.set(roleName.toLowerCase(), newRoleId);
      }
      dirCache.delete(guildId);

      const notes: string[] = [];
      if (appliedColor !== null) {
        notes.push(`#${appliedColor.toString(16).padStart(6, '0')}`);
      }

      // Optional immediate repositioning right after creation
      const aboveId = resolveRoleRef(action.aboveRoleId, dir, ctx);
      const belowId = resolveRoleRef(action.belowRoleId, dir, ctx);
      if (SNOWFLAKE_RE.test(aboveId) || SNOWFLAKE_RE.test(belowId) || typeof action.position === 'number') {
        const moveRes = await repositionRole(
          deps,
          token,
          guildId,
          dir,
          newRoleId,
          {
            aboveRoleId: SNOWFLAKE_RE.test(aboveId) ? aboveId : undefined,
            belowRoleId: SNOWFLAKE_RE.test(belowId) ? belowId : undefined,
            position: typeof action.position === 'number' ? action.position : undefined,
          },
          auditReason
        );
        notes.push(moveRes.ok ? moveRes.label : `⚠️ ${moveRes.label}`);
      }

      // Optional immediate member assignment(s)
      const assignIds = new Set<string>();
      if (Array.isArray(action.assignUserIds)) {
        for (const rawUid of action.assignUserIds) {
          const uid = String(rawUid ?? '').replace(/[<#@!&>]/g, '').trim();
          if (SNOWFLAKE_RE.test(uid)) assignIds.add(uid);
        }
      }
      if (SNOWFLAKE_RE.test(cleanTarget) && !dir.roles.some((role) => role.id === cleanTarget)) {
        assignIds.add(cleanTarget);
      }
      for (const uid of assignIds) {
        const ar = await deps.discordApi(token, `/guilds/${guildId}/members/${uid}/roles/${newRoleId}`, {
          method: 'PUT',
          headers: { 'X-Audit-Log-Reason': auditReason },
        });
        notes.push(
          ar.ok
            ? `assigned to <@${uid}>`
            : `⚠️ assign <@${uid}> failed (${formatDiscordErr(ar.status, ar.data, 'member')})`
        );
      }

      return {
        ok: true,
        label: `Created role <@&${newRoleId}>${notes.length ? ` (${notes.join(', ')})` : ''}`,
        createdRoleId: newRoleId,
      };
    }

    case 'update_role': {
      const resolvedRoleId = resolveRoleRef(action.targetId || action.name, dir, ctx);
      if (!SNOWFLAKE_RE.test(resolvedRoleId)) return { ok: false, label: 'Update role skipped (invalid role ID)' };
      const body: Record<string, unknown> = {};
      if (action.name?.trim()) body.name = action.name.trim().slice(0, 100);
      const parsedColor = parseColorHex(action.colorHex);
      if (parsedColor !== null) body.color = parsedColor === 0 ? 1 : parsedColor;
      if (typeof action.hoist === 'boolean') body.hoist = action.hoist;
      if (typeof action.mentionable === 'boolean') body.mentionable = action.mentionable;
      if (action.permissions && /^\d+$/.test(action.permissions.trim())) {
        body.permissions = action.permissions.trim();
      } else if (
        (action.allowPermissions && action.allowPermissions.length > 0) ||
        (action.denyPermissions && action.denyPermissions.length > 0)
      ) {
        const existingRole = dir.roles.find((r) => r.id === resolvedRoleId);
        let bits = BigInt(existingRole?.permissions || '0');
        if (action.allowPermissions?.length) bits |= resolvePermissionBits(action.allowPermissions);
        if (action.denyPermissions?.length) bits &= ~resolvePermissionBits(action.denyPermissions);
        body.permissions = bits.toString();
      }

      const aboveId = resolveRoleRef(action.aboveRoleId, dir, ctx);
      const belowId = resolveRoleRef(action.belowRoleId, dir, ctx);
      const wantsMove =
        SNOWFLAKE_RE.test(aboveId) || SNOWFLAKE_RE.test(belowId) || typeof action.position === 'number';
      const assignIds = (Array.isArray(action.assignUserIds) ? action.assignUserIds : [])
        .map((u) => String(u ?? '').replace(/[<#@!&>]/g, '').trim())
        .filter((u) => SNOWFLAKE_RE.test(u));

      if (Object.keys(body).length === 0 && !wantsMove && assignIds.length === 0) {
        return { ok: false, label: 'Update role skipped (no fields provided)' };
      }

      const notes: string[] = [];
      let anyOk = false;
      if (Object.keys(body).length > 0) {
        const r = await deps.discordApi(token, `/guilds/${guildId}/roles/${resolvedRoleId}`, {
          method: 'PATCH',
          headers: { 'X-Audit-Log-Reason': auditReason },
          body: JSON.stringify(body),
        });
        if (!r.ok) {
          return { ok: false, label: `Update role failed (${formatDiscordErr(r.status, r.data)})` };
        }
        anyOk = true;
        const match = dir.roles.find((role) => role.id === resolvedRoleId);
        if (match) {
          if (typeof body.name === 'string') match.name = body.name;
          if (typeof body.permissions === 'string') match.permissions = body.permissions;
        }
        dirCache.delete(guildId);
      }

      if (wantsMove) {
        const moveRes = await repositionRole(
          deps,
          token,
          guildId,
          dir,
          resolvedRoleId,
          {
            aboveRoleId: SNOWFLAKE_RE.test(aboveId) ? aboveId : undefined,
            belowRoleId: SNOWFLAKE_RE.test(belowId) ? belowId : undefined,
            position: typeof action.position === 'number' ? action.position : undefined,
          },
          auditReason
        );
        anyOk = anyOk || moveRes.ok;
        notes.push(moveRes.ok ? moveRes.label : `⚠️ ${moveRes.label}`);
      }

      for (const uid of assignIds) {
        const ar = await deps.discordApi(token, `/guilds/${guildId}/members/${uid}/roles/${resolvedRoleId}`, {
          method: 'PUT',
          headers: { 'X-Audit-Log-Reason': auditReason },
        });
        anyOk = anyOk || ar.ok;
        notes.push(
          ar.ok
            ? `assigned to <@${uid}>`
            : `⚠️ assign <@${uid}> failed (${formatDiscordErr(ar.status, ar.data, 'member')})`
        );
      }

      return {
        ok: anyOk,
        label: `Updated role <@&${resolvedRoleId}>${notes.length ? ` (${notes.join(', ')})` : ''}`,
      };
    }

    case 'move_role': {
      const resolvedRoleId = resolveRoleRef(action.targetId || action.name, dir, ctx);
      if (!SNOWFLAKE_RE.test(resolvedRoleId)) return { ok: false, label: 'Move role skipped (invalid role ID)' };
      const aboveId = resolveRoleRef(action.aboveRoleId || action.secondaryId, dir, ctx);
      const belowId = resolveRoleRef(action.belowRoleId, dir, ctx);
      return repositionRole(
        deps,
        token,
        guildId,
        dir,
        resolvedRoleId,
        {
          aboveRoleId: action.belowRoleId ? undefined : SNOWFLAKE_RE.test(aboveId) ? aboveId : undefined,
          belowRoleId: SNOWFLAKE_RE.test(belowId) ? belowId : undefined,
          position:
            typeof action.position === 'number'
              ? action.position
              : typeof action.numberValue === 'number'
                ? action.numberValue
                : undefined,
        },
        auditReason
      );
    }

    case 'reorder_roles': {
      const rawOrder = Array.isArray(action.roleOrder) ? action.roleOrder : [];
      if (rawOrder.length < 2) {
        return { ok: false, label: 'Reorder skipped (provide at least 2 roles in roleOrder)' };
      }
      const live = await fetchLiveRolesWithBotPos(deps, token, guildId, dir);
      if (!live.ok) {
        return { ok: false, label: `Reorder roles failed (${formatDiscordErr(live.status, live.data)})` };
      }
      const botTopPos = live.botTopPos;
      // rawOrder is HIGHEST to LOWEST; resolve each ref and keep only movable roles strictly below bot
      const resolvedTopDown: LiveRoleEntry[] = [];
      const seen = new Set<string>();
      for (const ref of rawOrder) {
        const id = resolveRoleRef(String(ref ?? ''), dir, ctx);
        if (!SNOWFLAKE_RE.test(id) || id === guildId || seen.has(id)) continue;
        const role = live.roles.find((r) => r.id === id);
        if (!role || (botTopPos > 0 && role.position >= botTopPos)) continue;
        seen.add(id);
        resolvedTopDown.push(role);
      }
      if (resolvedTopDown.length < 2) {
        return { ok: false, label: `Reorder skipped (fewer than 2 movable roles below Strong Bot pos ${botTopPos})` };
      }
      // Reuse the exact existing slots occupied by the target roles so unrelated/managed roles stay untouched!
      const slotsDesc = resolvedTopDown
        .map((r) => r.position)
        .sort((a, b) => b - a);
      const payload = resolvedTopDown
        .map((role, idx) => ({ id: role.id, position: slotsDesc[idx] }))
        .filter((item) => {
          const cur = live.roles.find((r) => r.id === item.id);
          return cur && cur.position !== item.position;
        });

      if (payload.length === 0) {
        return { ok: true, label: `Roles are already in that order` };
      }

      const r = await deps.discordApi(token, `/guilds/${guildId}/roles`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify(payload),
      });
      if (!r.ok) {
        return { ok: false, label: `Reorder roles failed (${formatDiscordErr(r.status, r.data)})` };
      }
      syncDirFromRolesResponse(dir, r.data);
      dirCache.delete(guildId);
      return { ok: true, label: `Reordered ${resolvedTopDown.length} roles` };
    }

    case 'delete_role': {
      const resolvedRoleId = resolveRoleRef(action.targetId || action.name, dir, ctx);
      if (!SNOWFLAKE_RE.test(resolvedRoleId)) return { ok: false, label: 'Delete role skipped (invalid role ID)' };
      const role = dir.roles.find((r) => r.id === resolvedRoleId);
      const r = await deps.discordApi(token, `/guilds/${guildId}/roles/${resolvedRoleId}`, {
        method: 'DELETE',
        headers: { 'X-Audit-Log-Reason': auditReason },
      });
      if (r.ok) {
        dir.roles = dir.roles.filter((item) => item.id !== resolvedRoleId);
        dirCache.delete(guildId);
      }
      return r.ok
        ? { ok: true, label: `Deleted role @${role?.name ?? resolvedRoleId}` }
        : { ok: false, label: `Delete role failed (${formatDiscordErr(r.status, r.data)})` };
    }

    case 'update_channel_topic': {
      if (!SNOWFLAKE_RE.test(cleanTarget) || !action.text) {
        return { ok: false, label: 'Topic update skipped (missing channel/topic)' };
      }
      const r = await deps.discordApi(token, `/channels/${cleanTarget}`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ topic: action.text.slice(0, 1024) }),
      });
      return r.ok
        ? { ok: true, label: `Updated topic in <#${cleanTarget}>` }
        : { ok: false, label: `Topic update failed (HTTP ${r.status})` };
    }

    case 'set_channel_slowmode': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Slowmode skipped (invalid channel ID)' };
      const secs = Math.min(Math.max(Math.round(Number(action.numberValue) || 0), 0), 21600);
      const r = await deps.discordApi(token, `/channels/${cleanTarget}`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ rate_limit_per_user: secs }),
      });
      return r.ok
        ? { ok: true, label: `Set slowmode to ${secs}s in <#${cleanTarget}>` }
        : { ok: false, label: `Slowmode failed (HTTP ${r.status})` };
    }

    case 'rename_channel': {
      if (!SNOWFLAKE_RE.test(cleanTarget) || !action.name?.trim()) {
        return { ok: false, label: 'Rename skipped (missing channel/name)' };
      }
      const newName = action.name.trim().slice(0, 100);
      const r = await deps.discordApi(token, `/channels/${cleanTarget}`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ name: newName }),
      });
      dirCache.delete(guildId);
      return r.ok
        ? { ok: true, label: `Renamed <#${cleanTarget}> to ${newName}` }
        : { ok: false, label: `Rename failed (HTTP ${r.status})` };
    }

    case 'update_channel': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Update channel skipped (invalid channel ID)' };
      const body: Record<string, unknown> = {};
      if (action.name?.trim()) body.name = action.name.trim().slice(0, 100);
      if (typeof action.text === 'string') body.topic = action.text.slice(0, 1024);
      if (typeof action.boolValue === 'boolean') body.nsfw = action.boolValue;
      if (Number.isInteger(action.numberValue)) {
        body.rate_limit_per_user = Math.min(Math.max(Number(action.numberValue), 0), 21600);
      }
      if (SNOWFLAKE_RE.test(cleanSecondary)) body.parent_id = cleanSecondary;
      if (Object.keys(body).length === 0) return { ok: false, label: 'Update channel skipped (nothing to update)' };
      const r = await deps.discordApi(token, `/channels/${cleanTarget}`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify(body),
      });
      dirCache.delete(guildId);
      return r.ok
        ? { ok: true, label: `Updated <#${cleanTarget}>` }
        : { ok: false, label: `Update channel failed (HTTP ${r.status})` };
    }

    case 'create_channel': {
      if (!action.name?.trim()) return { ok: false, label: 'Create skipped (missing name)' };
      const type = allowDev ? channelTypeFromKind(action.channelKind) : action.channelKind === 'voice' ? 2 : 0;
      const body: Record<string, unknown> = { name: action.name.trim().slice(0, 100), type };
      const parentId = resolveChannelRef(action.secondaryId, dir, ctx);
      if (type !== 4 && SNOWFLAKE_RE.test(parentId)) body.parent_id = parentId;
      if ((type === 0 || type === 5 || type === 15) && action.text?.trim()) {
        body.topic = action.text.trim().slice(0, 1024);
      }
      if (typeof action.boolValue === 'boolean' && type !== 4) body.nsfw = action.boolValue;
      if (Number.isInteger(action.numberValue) && type === 0) {
        body.rate_limit_per_user = Math.min(Math.max(Number(action.numberValue), 0), 21600);
      }
      const r = await deps.discordApi(token, `/guilds/${guildId}/channels`, {
        method: 'POST',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify(body),
      });
      dirCache.delete(guildId);
      if (r.ok && typeof r.data.id === 'string') {
        dir.channels.push({
          id: r.data.id,
          name: action.name.trim(),
          type,
          parentId: typeof body.parent_id === 'string' ? body.parent_id : null,
        });
        if (ctx) {
          ctx.lastCreatedChannelId = r.data.id;
          ctx.createdChannels.set(action.name.trim().toLowerCase(), r.data.id);
        }
        return {
          ok: true,
          label: type === 4 ? `Created category **${action.name.trim()}**` : `Created <#${r.data.id}>`,
          createdChannelId: r.data.id,
        };
      }
      return { ok: false, label: `Create failed (${formatDiscordErr(r.status, r.data)})` };
    }

    case 'set_channel_permissions': {
      const chId = resolveChannelRef(action.targetId, dir, ctx);
      const isMember = action.overwriteType === 'member';
      const targetOverwriteId = isMember ? cleanSecondary : resolveRoleRef(action.secondaryId, dir, ctx);
      if (!SNOWFLAKE_RE.test(chId) || !SNOWFLAKE_RE.test(targetOverwriteId)) {
        return { ok: false, label: 'Permission overwrite skipped (invalid channel or role/member ID)' };
      }
      const chRes = await deps.discordApi(token, `/channels/${chId}`);
      if (!chRes.ok) return { ok: false, label: `Channel fetch failed (${formatDiscordErr(chRes.status, chRes.data)})` };
      const ows = Array.isArray(chRes.data.permission_overwrites)
        ? (chRes.data.permission_overwrites as Array<{ id: string; type: number; allow: string; deny: string }>)
        : [];
      const cur = ows.find((o) => o.id === targetOverwriteId) ?? {
        id: targetOverwriteId,
        type: isMember ? 1 : 0,
        allow: '0',
        deny: '0',
      };
      let allow = BigInt(cur.allow || '0');
      let deny = BigInt(cur.deny || '0');
      const allowBits = resolvePermissionBits(action.allowPermissions);
      const denyBits = resolvePermissionBits(action.denyPermissions);
      if (allowBits > 0n) {
        allow |= allowBits;
        deny &= ~allowBits;
      }
      if (denyBits > 0n) {
        deny |= denyBits;
        allow &= ~denyBits;
      }
      const r = await deps.discordApi(token, `/channels/${chId}/permissions/${targetOverwriteId}`, {
        method: 'PUT',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({
          type: isMember ? 1 : 0,
          allow: allow.toString(),
          deny: deny.toString(),
        }),
      });
      return r.ok
        ? { ok: true, label: `Updated permissions in <#${chId}> for ${isMember ? `<@${targetOverwriteId}>` : `<@&${targetOverwriteId}>`}` }
        : { ok: false, label: `Permission update failed (${formatDiscordErr(r.status, r.data)})` };
    }

    case 'delete_channel_permission': {
      if (!SNOWFLAKE_RE.test(cleanTarget) || !SNOWFLAKE_RE.test(cleanSecondary)) {
        return { ok: false, label: 'Delete overwrite skipped (invalid ID)' };
      }
      const r = await deps.discordApi(token, `/channels/${cleanTarget}/permissions/${cleanSecondary}`, {
        method: 'DELETE',
        headers: { 'X-Audit-Log-Reason': auditReason },
      });
      return r.ok
        ? { ok: true, label: `Removed permission overwrite in <#${cleanTarget}>` }
        : { ok: false, label: `Remove overwrite failed (HTTP ${r.status})` };
    }

    case 'lock_channel':
    case 'unlock_channel': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Lock skipped (invalid channel ID)' };
      const chRes = await deps.discordApi(token, `/channels/${cleanTarget}`);
      if (!chRes.ok) return { ok: false, label: `Channel fetch failed (HTTP ${chRes.status})` };
      const ows = Array.isArray(chRes.data.permission_overwrites)
        ? (chRes.data.permission_overwrites as Array<{ id: string; type: number; allow: string; deny: string }>)
        : [];
      const cur = ows.find((o) => o.id === guildId) ?? { id: guildId, type: 0, allow: '0', deny: '0' };
      let allow = BigInt(cur.allow || '0');
      let deny = BigInt(cur.deny || '0');
      if (action.type === 'lock_channel') {
        allow &= ~SEND_MESSAGES_BIT;
        deny |= SEND_MESSAGES_BIT;
      } else {
        deny &= ~SEND_MESSAGES_BIT;
      }
      const r = await deps.discordApi(token, `/channels/${cleanTarget}/permissions/${guildId}`, {
        method: 'PUT',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ type: 0, allow: allow.toString(), deny: deny.toString() }),
      });
      return r.ok
        ? { ok: true, label: `${action.type === 'lock_channel' ? 'Locked' : 'Unlocked'} <#${cleanTarget}>` }
        : { ok: false, label: `Lock toggle failed (HTTP ${r.status})` };
    }

    case 'send_announcement': {
      if (!SNOWFLAKE_RE.test(cleanTarget) || !action.text?.trim()) {
        return { ok: false, label: 'Announcement skipped (missing channel/text)' };
      }
      const embedColor = parseColorHex(action.colorHex) ?? 0xb91c1c;
      const imageUrl = isSafeMediaUrl(action.mediaUrl);
      const embed: Record<string, unknown> = {
        title: (action.name?.trim() || 'Announcement').slice(0, 200),
        description: action.text.trim().slice(0, 3500),
        color: embedColor,
        timestamp: new Date().toISOString(),
      };
      if (imageUrl) embed.image = { url: imageUrl };
      const body: Record<string, unknown> = { embeds: [embed] };
      if (action.boolValue === true) body.allowed_mentions = { parse: ['everyone'] };
      const r = await deps.discordApi(token, `/channels/${cleanTarget}/messages`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      return r.ok
        ? { ok: true, label: `Posted announcement in <#${cleanTarget}>` }
        : { ok: false, label: `Failed to post in <#${cleanTarget}>` };
    }

    case 'send_message': {
      if (!SNOWFLAKE_RE.test(cleanTarget) || (!action.text?.trim() && !action.mediaUrl?.trim())) {
        return { ok: false, label: 'Message skipped (missing channel/text)' };
      }
      const safeMedia = isSafeMediaUrl(action.mediaUrl);
      const content = [action.text?.trim(), safeMedia].filter(Boolean).join('\n').slice(0, 1950);
      const body: Record<string, unknown> = {
        content,
        allowed_mentions: action.boolValue === true ? { parse: ['everyone', 'users', 'roles'] } : { parse: ['users'] },
      };
      const r = await deps.discordApi(token, `/channels/${cleanTarget}/messages`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      return r.ok
        ? { ok: true, label: `Sent message in <#${cleanTarget}>` }
        : { ok: false, label: `Send message failed (HTTP ${r.status})` };
    }

    case 'delete_message': {
      if (!SNOWFLAKE_RE.test(cleanTarget) || !SNOWFLAKE_RE.test(cleanSecondary)) {
        return { ok: false, label: 'Delete message skipped (invalid channel/message ID)' };
      }
      const r = await deps.discordApi(token, `/channels/${cleanTarget}/messages/${cleanSecondary}`, {
        method: 'DELETE',
        headers: { 'X-Audit-Log-Reason': auditReason },
      });
      return r.ok
        ? { ok: true, label: `Deleted message in <#${cleanTarget}>` }
        : { ok: false, label: `Delete message failed (HTTP ${r.status})` };
    }

    case 'pin_message':
    case 'unpin_message': {
      if (!SNOWFLAKE_RE.test(cleanTarget) || !SNOWFLAKE_RE.test(cleanSecondary)) {
        return { ok: false, label: 'Pin toggle skipped (invalid channel/message ID)' };
      }
      const r = await deps.discordApi(token, `/channels/${cleanTarget}/pins/${cleanSecondary}`, {
        method: action.type === 'pin_message' ? 'PUT' : 'DELETE',
        headers: { 'X-Audit-Log-Reason': auditReason },
      });
      return r.ok
        ? { ok: true, label: `${action.type === 'pin_message' ? 'Pinned' : 'Unpinned'} message in <#${cleanTarget}>` }
        : { ok: false, label: `Pin toggle failed (HTTP ${r.status})` };
    }

    case 'bulk_delete_messages': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) {
        return { ok: false, label: 'Bulk delete skipped (invalid channel ID)' };
      }
      const count = Math.min(Math.max(Math.round(Number(action.numberValue) || 10), 1), 100);
      const listRes = await deps.discordApi(token, `/channels/${cleanTarget}/messages?limit=${count}`);
      if (!listRes.ok || !Array.isArray(listRes.data)) {
        return { ok: false, label: `Failed to fetch messages (HTTP ${listRes.status})` };
      }
      const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
      const discordEpoch = 1420070400000n;
      const ids = (listRes.data as Array<{ id?: string }>)
        .map((m) => String(m?.id ?? ''))
        .filter((id) => {
          if (!SNOWFLAKE_RE.test(id)) return false;
          try {
            const ms = Number((BigInt(id) >> 22n) + discordEpoch);
            return ms > cutoff;
          } catch {
            return false;
          }
        });
      if (ids.length === 0) {
        return { ok: false, label: `No messages under 14 days old found in <#${cleanTarget}>` };
      }
      if (ids.length === 1) {
        const del = await deps.discordApi(token, `/channels/${cleanTarget}/messages/${ids[0]}`, {
          method: 'DELETE',
          headers: { 'X-Audit-Log-Reason': auditReason },
        });
        return del.ok
          ? { ok: true, label: `Deleted 1 message in <#${cleanTarget}>` }
          : { ok: false, label: `Delete failed (HTTP ${del.status})` };
      }
      const del = await deps.discordApi(token, `/channels/${cleanTarget}/messages/bulk-delete`, {
        method: 'POST',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ messages: ids }),
      });
      return del.ok
        ? { ok: true, label: `Deleted ${ids.length} messages in <#${cleanTarget}>` }
        : { ok: false, label: `Bulk delete failed (HTTP ${del.status})` };
    }

    case 'kick_member': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Kick skipped (invalid user ID)' };
      const r = await deps.discordApi(token, `/guilds/${guildId}/members/${cleanTarget}`, {
        method: 'DELETE',
        headers: { 'X-Audit-Log-Reason': auditReason },
      });
      return r.ok
        ? { ok: true, label: `Kicked <@${cleanTarget}>` }
        : { ok: false, label: `Kick failed (HTTP ${r.status})` };
    }

    case 'ban_member': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Ban skipped (invalid user ID)' };
      const deleteSecs = Math.min(Math.max(Math.round(Number(action.numberValue) || 0), 0), 604800);
      const r = await deps.discordApi(token, `/guilds/${guildId}/bans/${cleanTarget}`, {
        method: 'PUT',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ delete_message_seconds: deleteSecs }),
      });
      return r.ok
        ? { ok: true, label: `Banned <@${cleanTarget}>` }
        : { ok: false, label: `Ban failed (HTTP ${r.status})` };
    }

    case 'unban_member': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Unban skipped (invalid user ID)' };
      const r = await deps.discordApi(token, `/guilds/${guildId}/bans/${cleanTarget}`, {
        method: 'DELETE',
        headers: { 'X-Audit-Log-Reason': auditReason },
      });
      return r.ok
        ? { ok: true, label: `Unbanned <@${cleanTarget}>` }
        : { ok: false, label: `Unban failed (HTTP ${r.status})` };
    }

    case 'set_nickname': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Nickname skipped (invalid user ID)' };
      const nick = (action.name ?? '').trim().slice(0, 32) || null;
      const r = await deps.discordApi(token, `/guilds/${guildId}/members/${cleanTarget}`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ nick }),
      });
      return r.ok
        ? { ok: true, label: nick ? `Set nickname of <@${cleanTarget}> to **${nick}**` : `Cleared nickname of <@${cleanTarget}>` }
        : { ok: false, label: `Nickname change failed (HTTP ${r.status})` };
    }

    case 'disconnect_voice_member': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Voice disconnect skipped (invalid user ID)' };
      const r = await deps.discordApi(token, `/guilds/${guildId}/members/${cleanTarget}`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ channel_id: null }),
      });
      return r.ok
        ? { ok: true, label: `Disconnected <@${cleanTarget}> from voice` }
        : { ok: false, label: `Voice disconnect failed (HTTP ${r.status})` };
    }

    case 'mute_voice_member': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Voice mute skipped (invalid user ID)' };
      const mute = action.boolValue !== false;
      const r = await deps.discordApi(token, `/guilds/${guildId}/members/${cleanTarget}`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ mute }),
      });
      return r.ok
        ? { ok: true, label: `${mute ? 'Muted' : 'Unmuted'} <@${cleanTarget}> in voice` }
        : { ok: false, label: `Voice mute failed (HTTP ${r.status})` };
    }

    case 'deafen_voice_member': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Voice deafen skipped (invalid user ID)' };
      const deaf = action.boolValue !== false;
      const r = await deps.discordApi(token, `/guilds/${guildId}/members/${cleanTarget}`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify({ deaf }),
      });
      return r.ok
        ? { ok: true, label: `${deaf ? 'Deafened' : 'Undeafened'} <@${cleanTarget}> in voice` }
        : { ok: false, label: `Voice deafen failed (HTTP ${r.status})` };
    }

    case 'update_guild': {
      const body: Record<string, unknown> = {};
      if (action.name?.trim()) body.name = action.name.trim().slice(0, 100);
      if (typeof action.text === 'string') body.description = action.text.slice(0, 120) || null;
      if (Number.isInteger(action.numberValue) && Number(action.numberValue) >= 0 && Number(action.numberValue) <= 4) {
        body.verification_level = Number(action.numberValue);
      }
      if (Object.keys(body).length === 0) return { ok: false, label: 'Server update skipped (nothing to update)' };
      const r = await deps.discordApi(token, `/guilds/${guildId}`, {
        method: 'PATCH',
        headers: { 'X-Audit-Log-Reason': auditReason },
        body: JSON.stringify(body),
      });
      return r.ok
        ? { ok: true, label: 'Updated server settings' }
        : { ok: false, label: `Server update failed (HTTP ${r.status})` };
    }

    case 'delete_channel': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) {
        return { ok: false, label: 'Delete channel skipped (invalid channel ID)' };
      }
      const ch = dir.channels.find((c) => c.id === cleanTarget);
      const r = await deps.discordApi(token, `/channels/${cleanTarget}`, {
        method: 'DELETE',
        headers: { 'X-Audit-Log-Reason': auditReason },
      });
      dirCache.delete(guildId);
      return r.ok
        ? { ok: true, label: `Deleted channel #${ch?.name ?? cleanTarget}` }
        : { ok: false, label: `Delete channel failed (HTTP ${r.status})` };
    }

    case 'clear_bot_guard_warning': {
      if (!SNOWFLAKE_RE.test(cleanTarget)) return { ok: false, label: 'Invalid user ID for warning clear' };
      const cleared = callbacks.clearBotGuardWarning(guildId, cleanTarget);
      return cleared
        ? { ok: true, label: `Cleared Bot Guard warnings for <@${cleanTarget}>` }
        : { ok: false, label: `No active Bot Guard warnings for <@${cleanTarget}>` };
    }

    case 'dismiss_oversight_case': {
      const caseId = cleanTarget.toUpperCase();
      if (!/^M-\d+$/.test(caseId)) return { ok: false, label: 'Invalid case ID (expected M-xxx)' };
      const ok = callbacks.dismissOversightCase(guildId, caseId);
      return ok
        ? { ok: true, label: `Dismissed Mod Oversight case ${caseId}` }
        : { ok: false, label: `Case ${caseId} not found` };
    }

    default:
      return { ok: false, label: `Unsupported action: ${String(action.type)}` };
  }
}

export async function runDryPlanTest(
  deps: OversightDeps,
  token: string,
  guildId: string,
  query: string
): Promise<HelpdeskPlan> {
  const ai = deps.getAi();
  if (!ai) throw new Error('GEMINI_API_KEY is not configured.');
  const g = getGuildState(guildId);
  const dir = await getDirectory(deps, token, guildId);
  const compactContext = buildCompactContext(dir, query.slice(0, g.config.maxQueryChars));
  return planStaffQuery(ai, {
    query: query.slice(0, g.config.maxQueryChars),
    username: 'test_staff',
    compactContext,
  });
}

export async function handleStaffQueryMessage(
  deps: OversightDeps,
  callbacks: HelpdeskCallbacks,
  token: string,
  msg: {
    id: string;
    guild_id?: string;
    channel_id: string;
    content?: string;
    author?: { id: string; username: string; global_name?: string | null; bot?: boolean };
    member?: { roles?: string[] };
  }
): Promise<boolean> {
  if (!msg.guild_id || !msg.author || msg.author.bot) return false;
  const g = getGuildState(msg.guild_id);
  if (!g.config.enabled || !g.config.channelId) return false;
  if (msg.channel_id !== g.config.channelId) return false;

  const rawContent = (msg.content ?? '').trim();
  if (!rawContent) return true;
  const displayName = msg.author.global_name || msg.author.username;
  const isStrictZeroX = msg.author.id === ZEROX_USER_ID;
  const isZeroX = isStrictZeroX || Boolean(callbacks.isWhitelistedDev?.(msg.author.id));

  // Let ZeroX's dev config commands pass straight through to devChat
  if (isStrictZeroX && /^!(?:setpingreply|setprompt|whitelist|wl|unwhitelist|unwl)(?:\s|$)/i.test(rawContent)) {
    return false;
  }

  // Zero-token instant commands
  if (/^!?(quota|budget|usage)$/i.test(rawContent)) {
    const left = Math.max(0, g.config.dailyLimit - g.queriesToday);
    await deps.sendEmbed(token, msg.channel_id, {
      title: 'Staff Desk Quota',
      description: `**Today:** ${g.queriesToday}/${g.config.dailyLimit} used (**${left} remaining**)\n**Per staff:** ${g.config.perUserHourlyLimit}/hour • ${g.config.perUserCooldownSeconds}s cooldown\nResets daily at 00:00 UTC.`,
      color: 0x5865f2,
      replyToMessageId: msg.id,
    });
    return true;
  }

  if (/^!?(help|commands)$/i.test(rawContent)) {
    await deps.sendEmbed(token, msg.channel_id, {
      title: 'Staff Desk — Live Commands',
      description: [
        'Describe what you need fixed in plain English (max **' + g.config.maxQueryChars + '** chars).',
        '**Can do live:** slowmode, lock/unlock channels, rename/create channels, channel topics, timeout/untimeout members, safe roles, announcements, clear Bot Guard warnings, dismiss `M-xxx` cases.',
        '**Blocked for safety (regular staff):** deleting channels/roles, bans/kicks, granting admin/mod powers.',
        'Type `!quota` anytime (uses 0 tokens).',
      ].join('\n'),
      color: 0x5865f2,
      replyToMessageId: msg.id,
    });
    return true;
  }

  // Verify staff role server-side (ZeroX and the server owner always have access)
  const dir = await getDirectory(deps, token, msg.guild_id);
  const memberRoles = msg.member?.roles ?? [];
  const isOwner = Boolean(dir.ownerId && msg.author.id === dir.ownerId);
  const hasAllowedRole =
    g.config.allowedRoleIds.length === 0 ||
    memberRoles.some((r) => g.config.allowedRoleIds.includes(r));
  if (!isOwner && !isZeroX && !hasAllowedRole) {
    await deps.sendEmbed(token, msg.channel_id, {
      title: 'Access Denied',
      description: 'Only authorized staff roles can submit live server queries.',
      color: 0xb91c1c,
      replyToMessageId: msg.id,
    });
    return true;
  }

  // Token protection: daily global cap, per-user cooldown, per-user hourly cap
  // (ZeroX bypasses staff cooldown/hourly/daily blocks so his commands never conflict)
  if (!isZeroX && g.queriesToday >= g.config.dailyLimit) {
    await deps.sendEmbed(token, msg.channel_id, {
      title: 'Daily Token Budget Reached',
      description: `All **${g.config.dailyLimit}/${g.config.dailyLimit}** live queries for today (${g.usageDate} UTC) have been used to protect the API quota. Resets at **00:00 UTC**.`,
      color: 0xd97706,
      replyToMessageId: msg.id,
    });
    return true;
  }

  const now = Date.now();
  const oneHourAgo = now - 3_600_000;
  const userHits = (g.userTimestamps[msg.author.id] ?? []).filter((t) => t > oneHourAgo);
  const lastHit = userHits[userHits.length - 1] ?? 0;
  const cooldownMs = g.config.perUserCooldownSeconds * 1000;
  if (!isZeroX && now - lastHit < cooldownMs) {
    const wait = Math.ceil((cooldownMs - (now - lastHit)) / 1000);
    await deps.sendEmbed(token, msg.channel_id, {
      title: 'Cooldown Active',
      description: `Wait **${wait}s** before submitting another query (protects the daily budget).`,
      color: 0xd97706,
      replyToMessageId: msg.id,
    });
    return true;
  }
  if (!isZeroX && userHits.length >= g.config.perUserHourlyLimit) {
    await deps.sendEmbed(token, msg.channel_id, {
      title: 'Hourly Limit Reached',
      description: `You hit your **${g.config.perUserHourlyLimit}/hour** query limit. Try again shortly.`,
      color: 0xd97706,
      replyToMessageId: msg.id,
    });
    return true;
  }

  const ai = deps.getAi();
  if (!ai) {
    await deps.sendEmbed(token, msg.channel_id, {
      title: 'Unavailable',
      description: 'GEMINI_API_KEY is not configured on the server.',
      color: 0xb91c1c,
      replyToMessageId: msg.id,
    });
    return true;
  }

  const trimmedQuery = rawContent.slice(0, g.config.maxQueryChars);
  g.queriesToday += 1;
  g.totalQueries += 1;
  userHits.push(now);
  g.userTimestamps[msg.author.id] = userHits;
  saveState();

  const remaining = Math.max(0, g.config.dailyLimit - g.queriesToday);

  try {
    const compactContext = buildCompactContext(dir, trimmedQuery);
    const plan = await planStaffQuery(ai, {
      query: trimmedQuery,
      username: displayName,
      compactContext,
      allowDevActions: isZeroX,
    });

    const isAnswerOnly = plan.actions.length === 0 || plan.actions.every((a) => a.type === 'answer_only');
    if (isAnswerOnly || plan.confidence < g.config.confidenceThreshold) {
      const entry: HelpdeskLogEntry = {
        id: `${msg.id}-${now}`,
        at: new Date(now).toISOString(),
        userId: msg.author.id,
        username: displayName,
        query: trimmedQuery,
        summary: plan.summary,
        results: [isAnswerOnly ? 'Replied only (no change made)' : `Needs clarity (${Math.round(plan.confidence * 100)}%)`],
        queriesUsedToday: g.queriesToday,
        dailyLimit: g.config.dailyLimit,
        status: isAnswerOnly ? 'answered' : 'refused',
      };
      g.logs.unshift(entry);
      if (g.logs.length > MAX_LOG_ENTRIES) g.logs.length = MAX_LOG_ENTRIES;
      saveState();

      await deps.sendEmbed(token, msg.channel_id, {
        title: isAnswerOnly ? plan.summary : `Need Clarity — ${plan.summary}`,
        description: `${plan.reply}\n\n*Budget: ${remaining}/${g.config.dailyLimit} left today*`,
        color: isAnswerOnly ? 0x5865f2 : 0xd97706,
        replyToMessageId: msg.id,
      });
      return true;
    }

    const results = await executeActionBatch(deps, callbacks, token, msg.guild_id, dir, plan.actions, {
      allowDevActions: isZeroX,
      requestedByLabel: displayName,
    });

    const anyOk = results.some((r) => r.ok);
    const resultLines = results.map((r) => `${r.ok ? '✅' : '⚠️'} ${r.label}`).join('\n');

    const entry: HelpdeskLogEntry = {
      id: `${msg.id}-${now}`,
      at: new Date(now).toISOString(),
      userId: msg.author.id,
      username: displayName,
      query: trimmedQuery,
      summary: plan.summary,
      results: results.map((r) => r.label),
      queriesUsedToday: g.queriesToday,
      dailyLimit: g.config.dailyLimit,
      status: anyOk ? 'executed' : 'refused',
    };
    g.logs.unshift(entry);
    if (g.logs.length > MAX_LOG_ENTRIES) g.logs.length = MAX_LOG_ENTRIES;
    saveState();

    await deps.sendEmbed(token, msg.channel_id, {
      title: `${anyOk ? 'Applied Live' : 'Could Not Apply'} — ${plan.summary}`,
      description: `${resultLines}\n\n${plan.reply}\n\n*Budget: ${remaining}/${g.config.dailyLimit} left today*`,
      color: anyOk ? 0x16a34a : 0xd97706,
      replyToMessageId: msg.id,
    });

    if (anyOk && g.config.logChannelId && g.config.logChannelId !== msg.channel_id) {
      await deps.sendEmbed(token, g.config.logChannelId, {
        title: `Staff Desk Live Change`,
        description: [
          `**Requested by:** <@${msg.author.id}> (${displayName})`,
          `**Query:** ${trimmedQuery.slice(0, 220)}`,
          `**Actions:**\n${resultLines}`,
        ].join('\n'),
        color: 0x16a34a,
      }).catch(() => {});
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Gemini request failed.';
    g.logs.unshift({
      id: `${msg.id}-${now}`,
      at: new Date(now).toISOString(),
      userId: msg.author.id,
      username: displayName,
      query: trimmedQuery,
      summary: 'Error',
      results: [errMsg.slice(0, 140)],
      queriesUsedToday: g.queriesToday,
      dailyLimit: g.config.dailyLimit,
      status: 'error',
    });
    if (g.logs.length > MAX_LOG_ENTRIES) g.logs.length = MAX_LOG_ENTRIES;
    saveState();

    await deps.sendEmbed(token, msg.channel_id, {
      title: 'Could Not Process Query',
      description: `${errMsg.slice(0, 200)}\n\n*Budget: ${remaining}/${g.config.dailyLimit} left today*`,
      color: 0xb91c1c,
      replyToMessageId: msg.id,
    });
  }

  return true;
}
