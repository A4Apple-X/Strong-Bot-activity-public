import { GoogleGenAI } from '@google/genai';
import fs from 'fs';
import path from 'path';

import {
  dismissOversightCase,
  handleAuditLogEntry,
  handleStaffChatMessage,
  startOversightSweep,
  stopOversightSweep,
} from './modOversight';
import { handleStaffQueryMessage } from './staffHelpdesk';
import { handleZeroXPingChat, isPingWhitelisted, ZEROX_USER_ID } from './devChat';
import { handleLeaveMessage } from './leaveGuard';

const DISCORD_API_BASE = 'https://discord.com/api/v10';
const DISCORD_GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';

const INTENT_GUILDS = 1 << 0;
const INTENT_GUILD_MODERATION = 1 << 2;
const INTENT_GUILD_MESSAGES = 1 << 9;
const INTENT_MESSAGE_CONTENT = 1 << 15;
const GATEWAY_INTENTS =
  INTENT_GUILDS | INTENT_GUILD_MODERATION | INTENT_GUILD_MESSAGES | INTENT_MESSAGE_CONTENT;

const APP_FLAG_MESSAGE_CONTENT = 1 << 18;
const APP_FLAG_MESSAGE_CONTENT_LIMITED = 1 << 19;

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STATE_FILE = path.join(DATA_DIR, 'bot-guard.json');
const DEFAULT_YAMPIRE_GUILD_ID = '1557076304950726797';
const DEFAULT_YAMPIRE_LOG_CHANNEL_ID = '1587153228083105804';

const MAX_CONTEXT_MESSAGES = 12;
const MAX_EVENTS_STORED = 100;
const USER_COOLDOWN_MS = 8_000;

export interface GuardConfig {
  enabled: boolean;
  maxWarnings: number;
  timeoutMinutes: number;
  escalateTimeouts: boolean;
  escalationMultiplier: number;
  maxTimeoutMinutes: number;
  confidenceThreshold: number;
  logChannelId: string | null;
}

export interface GuardUserRecord {
  userId: string;
  username: string;
  activeWarnings: number;
  totalWarnings: number;
  timeouts: number;
  lastReason: string;
  lastAt: string;
}

export interface GuardEvent {
  id: string;
  at: string;
  channelId: string;
  messageId: string;
  userId: string;
  username: string;
  excerpt: string;
  action: 'warning' | 'timeout' | 'timeout_denied';
  strike: number;
  maxWarnings: number;
  timeoutMinutes?: number;
  confidence: number;
  reason: string;
}

interface GuildGuardState {
  config: GuardConfig;
  users: Record<string, GuardUserRecord>;
  events: GuardEvent[];
}

interface PersistedState {
  guilds: Record<string, GuildGuardState>;
}

export interface ContextMessageInput {
  author: string;
  content: string;
  isBot?: boolean;
}

export type GuardTarget = 'strong_bot' | 'server' | 'developer' | 'none';

export interface GuardVerdict {
  targetsStrongBot: boolean;
  target?: GuardTarget;
  isHostileOrNegative: boolean;
  confidence: number;
  reason: string;
  triggered: boolean;
}

export interface GuardStatus {
  gatewayConnected: boolean;
  gatewayState: 'idle' | 'connecting' | 'connected' | 'intent_disabled' | 'error' | 'no_token';
  messageContentIntent: boolean | null;
  lastError: string | null;
  botId: string | null;
  botName: string;
  geminiConfigured: boolean;
  lastEventAt: string | null;
  scannedCount: number;
}

let aiClient: GoogleGenAI | null = null;
export function getGuardAi(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return aiClient;
}
const getAi = getGuardAi;

function defaultConfigForGuild(guildId: string): GuardConfig {
  return {
    enabled: true,
    maxWarnings: 3,
    timeoutMinutes: 10,
    escalateTimeouts: true,
    escalationMultiplier: 3,
    maxTimeoutMinutes: 10080, // 7 days (Discord max is 28 days / 40320 min)
    confidenceThreshold: 0.75,
    logChannelId: guildId === DEFAULT_YAMPIRE_GUILD_ID ? DEFAULT_YAMPIRE_LOG_CHANNEL_ID : null,
  };
}

function computeTimeoutMinutes(config: GuardConfig, priorTimeouts: number): number {
  const base = Math.max(1, config.timeoutMinutes);
  if (!config.escalateTimeouts || priorTimeouts <= 0) {
    return Math.min(base, config.maxTimeoutMinutes);
  }
  const mult = Math.min(Math.max(config.escalationMultiplier, 1.5), 10);
  const scaled = Math.round(base * Math.pow(mult, Math.min(priorTimeouts, 10)));
  return Math.min(Math.max(scaled, base), Math.min(config.maxTimeoutMinutes, 40320));
}

function formatTimeoutDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  if (minutes < 1440) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m > 0 ? `${h}h ${m}m` : `${h} hour${h === 1 ? '' : 's'}`;
  }
  const d = Math.floor(minutes / 1440);
  const h = Math.floor((minutes % 1440) / 60);
  return h > 0 ? `${d}d ${h}h` : `${d} day${d === 1 ? '' : 's'}`;
}

let persisted: PersistedState = { guilds: {} };

function loadState(): void {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    if (parsed && typeof parsed === 'object' && parsed.guilds && typeof parsed.guilds === 'object') {
      persisted = { guilds: parsed.guilds };
    }
  } catch (err) {
    console.warn('[BotGuard] Failed to read state file, starting fresh:', err instanceof Error ? err.message : err);
  }
}

function saveState(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(persisted, null, 2), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    console.warn('[BotGuard] Failed to save state:', err instanceof Error ? err.message : err);
  }
}

function getGuildState(guildId: string): GuildGuardState {
  if (!persisted.guilds[guildId]) {
    persisted.guilds[guildId] = {
      config: defaultConfigForGuild(guildId),
      users: {},
      events: [],
    };
  }
  const g = persisted.guilds[guildId];
  g.config = { ...defaultConfigForGuild(guildId), ...(g.config ?? {}) };
  if (!g.users || typeof g.users !== 'object') g.users = {};
  if (!Array.isArray(g.events)) g.events = [];
  return g;
}

loadState();

export function getGuildGuardSnapshot(guildId: string) {
  const g = getGuildState(guildId);
  const warnings = Object.values(g.users)
    .filter((u) => u.activeWarnings > 0 || u.timeouts > 0)
    .sort((a, b) => b.activeWarnings - a.activeWarnings || b.lastAt.localeCompare(a.lastAt));
  return {
    status: { ...status },
    config: { ...g.config },
    warnings,
    events: g.events.slice(0, 50),
  };
}

export function updateGuildGuardConfig(guildId: string, patch: Partial<GuardConfig>): GuardConfig {
  const g = getGuildState(guildId);
  if (typeof patch.enabled === 'boolean') g.config.enabled = patch.enabled;
  if (Number.isInteger(patch.maxWarnings)) {
    g.config.maxWarnings = Math.min(Math.max(Number(patch.maxWarnings), 1), 10);
  }
  if (Number.isInteger(patch.timeoutMinutes)) {
    g.config.timeoutMinutes = Math.min(Math.max(Number(patch.timeoutMinutes), 1), 1440);
  }
  if (typeof patch.escalateTimeouts === 'boolean') {
    g.config.escalateTimeouts = patch.escalateTimeouts;
  }
  if (typeof patch.escalationMultiplier === 'number' && Number.isFinite(patch.escalationMultiplier)) {
    g.config.escalationMultiplier = Math.min(Math.max(Number(patch.escalationMultiplier), 1.5), 10);
  }
  if (Number.isInteger(patch.maxTimeoutMinutes)) {
    g.config.maxTimeoutMinutes = Math.min(Math.max(Number(patch.maxTimeoutMinutes), 10), 40320);
  }
  if (typeof patch.confidenceThreshold === 'number' && Number.isFinite(patch.confidenceThreshold)) {
    g.config.confidenceThreshold = Math.min(Math.max(patch.confidenceThreshold, 0.4), 0.99);
  }
  if (patch.logChannelId === null || typeof patch.logChannelId === 'string') {
    g.config.logChannelId = patch.logChannelId;
  }
  saveState();
  return { ...g.config };
}

export function clearUserWarnings(guildId: string, userId: string): boolean {
  const g = getGuildState(guildId);
  const existing = g.users[userId];
  if (!existing) return false;
  existing.activeWarnings = 0;
  saveState();
  return true;
}

const status: GuardStatus = {
  gatewayConnected: false,
  gatewayState: 'idle',
  messageContentIntent: null,
  lastError: null,
  botId: null,
  botName: 'Strong Bot',
  geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
  lastEventAt: null,
  scannedCount: 0,
};

function normalizeForMatch(text: string): string {
  return text
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/[1!|]/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/[@]/g, 'a')
    .replace(/[5$]/g, 's')
    .replace(/7/g, 't');
}

function collapseLetters(text: string): string {
  return normalizeForMatch(text)
    .replace(/[^a-z0-9]/g, '')
    .replace(/(.)\1{2,}/g, '$1$1');
}

function collapseAllRepeats(text: string): string {
  return normalizeForMatch(text)
    .replace(/[^a-z0-9]/g, '')
    .replace(/(.)\1+/g, '$1');
}

function mentionsProtectedName(text: string, botId: string | null, botName: string): boolean {
  if (botId && (text.includes(`<@${botId}>`) || text.includes(`<@!${botId}>`))) return true;
  const norm = normalizeForMatch(text);
  const compact = collapseLetters(text);
  const single = collapseAllRepeats(text);

  // Strong Bot & obfuscations
  if (
    compact.includes('strongbot') ||
    compact.includes('strngbot') ||
    compact.includes('strbot') ||
    single.includes('strongbot') ||
    single.includes('strngbot') ||
    single.includes('strbot')
  ) {
    return true;
  }
  if (/\bstrong\s*[._\-*]*\s*b[\s._\-*]*o[\s._\-*]*t\b/i.test(norm)) return true;
  const normName = collapseAllRepeats(botName);
  if (normName.length >= 4 && single.includes(normName)) return true;

  // Server name (Yampire / legacy Yapocalypse) & obfuscations
  if (
    compact.includes('yampire') ||
    single.includes('yampire') ||
    compact.includes('yapocalypse') ||
    single.includes('yapocalyp') ||
    /\by[\s._\-*]+a[\s._\-*]+m[\s._\-*]+p\b/i.test(norm)
  ) {
    return true;
  }

  // Developer (ZeroX) & obfuscations
  if (
    compact.includes('zerox') ||
    single.includes('zerox') ||
    /\bz[\s._\-*]*e[\s._\-*]*r[\s._\-*]*o[\s._\-*]*x\b/i.test(norm) ||
    /\bzero\s*[._\-*]*\s*x\b/i.test(norm)
  ) {
    return true;
  }

  return false;
}

const GENERIC_BOT_REF_RE =
  /\b(bot|bots|clanker|automod|auto\s*mod|mod\s*bot|strong|sb|yamp)\b|\bb[\s._\-*]+o[\s._\-*]+t\b|\bs[._\-*]b\b/i;

const GENERIC_SERVER_DEV_RE =
  /\b(server|srv|srvr|guild|community|dev|devs|developer|bot\s*dev|bot\s*owner|creator|maker|coder|owner)\b|\bs[\s._\-*]+e[\s._\-*]+r[\s._\-*]+v[\s._\-*]+e[\s._\-*]+r\b/i;

const FOLLOWUP_HOSTILITY_RE =
  /\b(the bot|this bot|that bot|your bot|ur bot|this server|the server|ur server|your server|this place|the dev|this dev|stupid|dumb|idiot|loser|clown|bozo|fraud|trash|bad|useless|annoying|sucks|suck|clanker|garbage|awful|worst|horrible|terrible|pathetic|mid|cringe|hate|dead|boring|dry|toxic|corrupt|cooked|fell off|lame|broken|dogshit|dogwater|ass|scam|remove|kick|ban|delete|disable|get rid|replace|drop|boot|mute|report|turn off|shut up|stfu|sybau|rip|unadd|yeet|purge|leave|quit|nuke|raid)\b/i;

function shouldScanMessage(
  content: string,
  recentContext: ContextMessageInput[],
  repliedToBot: boolean,
  botId: string | null,
  botName: string
): boolean {
  if (!content || content.trim().length < 2) return false;
  if (repliedToBot) return true;
  if (mentionsProtectedName(content, botId, botName)) return true;

  const norm = normalizeForMatch(content);
  const single = collapseAllRepeats(content);

  // Catch standalone bot / yamp / obfuscated clanker references
  if (GENERIC_BOT_REF_RE.test(norm) || single.includes('clanker')) {
    return true;
  }

  // Catch server / dev references when paired with negative/hostile phrasing
  if (GENERIC_SERVER_DEV_RE.test(norm) && FOLLOWUP_HOSTILITY_RE.test(norm)) {
    return true;
  }

  // Catch pronoun/follow-up hostility if Strong Bot, Yampire/server, or ZeroX/dev was active in last 12 messages
  const recentMentionedProtected = recentContext.some((m) => {
    const mn = normalizeForMatch(m.content);
    return (
      mentionsProtectedName(m.content, botId, botName) ||
      Boolean(m.isBot) ||
      GENERIC_BOT_REF_RE.test(mn) ||
      GENERIC_SERVER_DEV_RE.test(mn)
    );
  });
  if (recentMentionedProtected && FOLLOWUP_HOSTILITY_RE.test(norm)) return true;

  return false;
}

const VERDICT_SCHEMA = {
  type: 'object',
  properties: {
    targetsProtected: {
      type: 'boolean',
      description:
        'True if the target message refers to ANY protected target: Strong Bot (direct, obfuscated, "bot"/"this bot"/reply), the Discord server Yampire ("yampire", "yamp", "this server", "dead server"), or ZeroX the bot developer ("zerox", "zero x", "zer0x", "the dev", "developer", "bot owner").',
    },
    target: {
      type: 'string',
      enum: ['strong_bot', 'server', 'developer', 'none'],
      description: 'Which protected target is being addressed.',
    },
    isHostileOrNegative: {
      type: 'boolean',
      description:
        'True if the message insults, mocks, trashes, disrespects, attacks, pushes to leave/kill/raid the server, undermines ZeroX, or advocates removing/kicking/disabling Strong Bot. False for praise, neutral questions, constructive bug reports, or defenses.',
    },
    confidence: {
      type: 'number',
      description: 'Confidence score between 0 and 1.',
    },
    reason: {
      type: 'string',
      description: 'Short plain-English reason (under 120 chars).',
    },
  },
  required: ['targetsProtected', 'target', 'isHostileOrNegative', 'confidence', 'reason'],
} as const;

function targetDisplayLabel(target: GuardTarget | undefined, botName: string): string {
  if (target === 'server') return 'Yampire (the server)';
  if (target === 'developer') return 'ZeroX (the bot developer)';
  return botName;
}

export async function analyzeMessageContext(params: {
  message: string;
  authorName: string;
  contextMessages?: ContextMessageInput[];
  confidenceThreshold?: number;
  repliedToBot?: boolean;
}): Promise<GuardVerdict> {
  const ai = getAi();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const botName = status.botName || 'Strong Bot';
  const contextLines = (params.contextMessages ?? [])
    .slice(-MAX_CONTEXT_MESSAGES)
    .map((m) => `${m.author}${m.isBot ? ' [BOT]' : ''}: ${m.content.slice(0, 220)}`)
    .join('\n');

  const prompt = [
    `Protected targets:`,
    `- Bot: "${botName}" (Strong Bot)`,
    `- Server: "Yampire" (formerly "Yapocalypse")`,
    `- Bot Developer: "ZeroX"`,
    params.repliedToBot ? 'Note: The target message is a direct reply to a message from Strong Bot.' : '',
    contextLines ? `Recent channel context (oldest to newest, up to ${MAX_CONTEXT_MESSAGES} msgs):\n${contextLines}` : 'Recent channel context: (none)',
    `Target message to judge:\n${params.authorName}: ${params.message.slice(0, 800)}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const interaction = await ai.interactions.create({
    model: 'gemini-3.5-flash-lite',
    input: prompt,
    system_instruction: [
      `You are a sharp, context-aware Discord moderator protecting three things: (1) "${botName}" (target="strong_bot"), (2) the server "Yampire" (target="server"), and (3) the bot developer "ZeroX" (target="developer").`,
      'Decide whether the target message speaks negatively about, insults, mocks, trashes, disrespects, or attacks ANY of those three — including pushing to remove/disable Strong Bot, calling Yampire a dead/trash/worst server or telling people to leave, or insulting/attacking ZeroX.',
      'Watch closely for bypass attempts: leetspeak (str0ngb0t, b0t, zer0x, z3r0x, yamp1re, s3rv3r), no spaces (strongbot, zerox), spaced/dotted letters (s.t.r.o.n.g b.o.t, b.o.t, z.e.r.o.x, y.a.m.p), repeated letters (strrrongbooot, zerrrooxx), nicknames (sb, strong, clanker, automod, yamp, dev, bot dev, bot owner), sarcasm, slang ("fell off", "cooked", "clown", "dead server"), and indirect follow-ups ("remove it", "trash", "he sucks").',
      'FIRST check recent channel context for any other server bot (Karuta, Pokétwo, Ballsdex, Counting, DISBOARD, Ticket Tool, Honeypot, Security) — whether as a `[BOT]` message author or mentioned by name. If the most recent bot activity or conversation is clearly about one of those other bots, set targetsProtected=false and target="none".',
      'ONLY if NO other bot/server/game is clearly the active topic in recent context (or right after Strong Bot spoke/warned, or when Strong Bot/Yampire/ZeroX is named/obfuscated), treat hostile "bot" / "this bot" / "this server" / "the server" / "the dev" / "clanker" remarks as targeting the corresponding protected target.',
      'Do NOT flag: praise, jokes defending them, neutral feature questions, polite bug reports (e.g., "hey ZeroX, this command broke"), negation protecting them ("don\'t remove Strong Bot", "don\'t leave Yampire", "why hate on ZeroX?"), unrelated uses of "bot" (calling a gamer "a bot" or "aimbot"), or complaints clearly about another bot/game/external server (e.g., "Minecraft server is lagging").',
      'Output valid JSON matching the schema.',
    ].join(' '),
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: VERDICT_SCHEMA,
    },
    store: false,
  });

  const text = interaction.output_text?.trim() || '{}';
  let parsed: Partial<{
    targetsProtected: boolean;
    target: GuardTarget;
    isHostileOrNegative: boolean;
    confidence: number;
    reason: string;
  }> = {};
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Failed to parse contextual scan response.');
  }

  const targetsProtected = Boolean(parsed.targetsProtected);
  const target: GuardTarget =
    parsed.target === 'strong_bot' ||
    parsed.target === 'server' ||
    parsed.target === 'developer'
      ? parsed.target
      : targetsProtected
        ? 'strong_bot'
        : 'none';
  const isHostileOrNegative = Boolean(parsed.isHostileOrNegative);
  const confidence =
    typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
      ? Math.min(Math.max(parsed.confidence, 0), 1)
      : 0;
  const reason =
    typeof parsed.reason === 'string' && parsed.reason.trim().length > 0
      ? parsed.reason.trim().slice(0, 140)
      : `Disrespectful or hostile remark about ${targetDisplayLabel(target, botName)}`;
  const threshold = params.confidenceThreshold ?? 0.75;

  return {
    targetsStrongBot: targetsProtected,
    target,
    isHostileOrNegative,
    confidence,
    reason,
    triggered: targetsProtected && isHostileOrNegative && confidence >= threshold,
  };
}

interface DiscordMessageCreatePayload {
  id: string;
  channel_id: string;
  guild_id?: string;
  content?: string;
  author?: {
    id: string;
    username: string;
    global_name?: string | null;
    bot?: boolean;
  };
  referenced_message?: {
    id: string;
    author?: { id: string; username: string; bot?: boolean };
    content?: string;
  } | null;
  mentions?: Array<{
    id?: string;
    username?: string;
  }>;
  attachments?: Array<{
    id?: string;
    filename?: string;
    url?: string;
    content_type?: string;
    size?: number;
  }>;
  embeds?: Array<{
    title?: string;
    description?: string;
  }>;
}

async function discordApi(
  token: string,
  endpoint: string,
  options: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${DISCORD_API_BASE}${endpoint}`, {
    ...options,
    headers: {
      Authorization: `Bot ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'GuildDesk/1.0',
      ...(options.headers ?? {}),
    },
    signal: AbortSignal.timeout(12_000),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok, status: res.status, data };
}

const channelHistory = new Map<string, ContextMessageInput[]>();
const userCooldowns = new Map<string, number>();

function pushChannelContext(channelId: string, entry: ContextMessageInput): void {
  const list = channelHistory.get(channelId) ?? [];
  list.push(entry);
  while (list.length > MAX_CONTEXT_MESSAGES) list.shift();
  channelHistory.set(channelId, list);
}

async function sendEmbed(
  token: string,
  channelId: string,
  payload: {
    content?: string;
    title: string;
    description: string;
    color: number;
    replyToMessageId?: string;
  }
): Promise<string | null> {
  const body: Record<string, unknown> = {
    embeds: [
      {
        title: payload.title,
        description: payload.description,
        color: payload.color,
        timestamp: new Date().toISOString(),
      },
    ],
  };
  if (payload.content) body.content = payload.content;
  if (payload.replyToMessageId) {
    body.message_reference = {
      message_id: payload.replyToMessageId,
      fail_if_not_exists: false,
    };
  }
  const res = await discordApi(token, `/channels/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return res.ok && typeof res.data.id === 'string' ? res.data.id : null;
}

export const oversightDeps = {
  getAi: getGuardAi,
  getBotId: () => status.botId,
  discordApi,
  sendEmbed,
};

export const helpdeskCallbacks = {
  clearBotGuardWarning: clearUserWarnings,
  dismissOversightCase,
  isWhitelistedDev: isPingWhitelisted,
};

async function handleIncomingMessage(token: string, msg: DiscordMessageCreatePayload): Promise<void> {
  if (!msg.guild_id || !msg.author) return;
  const content = (msg.content ?? '').trim();
  const displayName = msg.author.global_name || msg.author.username;

  // Record bot messages (including embed titles/descriptions like Strong Bot warnings vs Karuta drops)
  if (msg.author.bot) {
    const embedTitle = msg.embeds?.[0]?.title?.trim() ?? '';
    const embedDesc = msg.embeds?.[0]?.description?.trim() ?? '';
    const summary = [content, embedTitle, embedDesc].filter(Boolean).join(' — ').slice(0, 220);
    if (summary) {
      pushChannelContext(msg.channel_id, {
        author: displayName,
        content: summary,
        isBot: true,
      });
    }
    return;
  }

  if (!content) return;

  const guildState = getGuildState(msg.guild_id);
  const priorContext = [...(channelHistory.get(msg.channel_id) ?? [])];
  if (msg.referenced_message?.content && msg.referenced_message.author) {
    priorContext.push({
      author: msg.referenced_message.author.username,
      content: `[replied-to] ${msg.referenced_message.content.slice(0, 220)}`,
      isBot:
        msg.referenced_message.author.id === status.botId ||
        Boolean(msg.referenced_message.author.bot),
    });
  }

  pushChannelContext(msg.channel_id, {
    author: displayName,
    content: content.slice(0, 220),
    isBot: false,
  });

  if (!guildState.config.enabled) return;
  if (!status.geminiConfigured) return;

  const repliedToBot = Boolean(
    status.botId && msg.referenced_message?.author?.id === status.botId
  );

  if (!shouldScanMessage(content, priorContext, repliedToBot, status.botId, status.botName)) {
    return;
  }

  const cooldownKey = `${msg.guild_id}:${msg.author.id}`;
  const now = Date.now();
  if (now - (userCooldowns.get(cooldownKey) ?? 0) < USER_COOLDOWN_MS) return;

  status.scannedCount += 1;

  let verdict: GuardVerdict;
  try {
    verdict = await analyzeMessageContext({
      message: content,
      authorName: displayName,
      contextMessages: priorContext,
      confidenceThreshold: guildState.config.confidenceThreshold,
      repliedToBot,
    });
  } catch (err) {
    status.lastError = err instanceof Error ? err.message : 'Contextual scan failed.';
    console.warn('[BotGuard] Gemini scan error:', status.lastError);
    return;
  }

  if (!verdict.triggered) return;

  // ZeroX is exempt from warnings/timeouts for criticizing Strong Bot
  if (msg.author.id === ZEROX_USER_ID && verdict.target === 'strong_bot') return;

  userCooldowns.set(cooldownKey, now);

  const userRecord = guildState.users[msg.author.id] ?? {
    userId: msg.author.id,
    username: displayName,
    activeWarnings: 0,
    totalWarnings: 0,
    timeouts: 0,
    lastReason: '',
    lastAt: new Date(now).toISOString(),
  };

  userRecord.username = displayName;
  userRecord.activeWarnings += 1;
  userRecord.totalWarnings += 1;
  userRecord.lastReason = verdict.reason;
  userRecord.lastAt = new Date(now).toISOString();
  guildState.users[msg.author.id] = userRecord;

  const maxW = guildState.config.maxWarnings;
  const timeoutMins = computeTimeoutMinutes(guildState.config, userRecord.timeouts);
  const timeoutLabel = formatTimeoutDuration(timeoutMins);
  const targetLabel = targetDisplayLabel(verdict.target, status.botName);
  const nextOffenseNum = userRecord.timeouts + 1;
  const repeatNote =
    guildState.config.escalateTimeouts && userRecord.timeouts > 0
      ? ` *(escalated — repeat offense #${nextOffenseNum})*`
      : '';
  const strike = userRecord.activeWarnings;

  let action: GuardEvent['action'] = 'warning';

  if (strike >= maxW) {
    const until = new Date(now + timeoutMins * 60_000).toISOString();
    const timeoutRes = await discordApi(
      token,
      `/guilds/${msg.guild_id}/members/${msg.author.id}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ communication_disabled_until: until }),
      }
    );

    if (timeoutRes.ok) {
      action = 'timeout';
      userRecord.timeouts += 1;
      userRecord.activeWarnings = 0;
      const nextTimeoutLabel = formatTimeoutDuration(
        computeTimeoutMinutes(guildState.config, userRecord.timeouts)
      );
      await sendEmbed(token, msg.channel_id, {
        content: `<@${msg.author.id}>`,
        title:
          userRecord.timeouts > 1
            ? `Timed Out — ${timeoutLabel} (Repeat #${userRecord.timeouts})`
            : `Timed Out (${strike}/${maxW} Warnings)`,
        description: [
          `You reached **${maxW}/${maxW}** warnings regarding **${targetLabel}** and have been timed out for **${timeoutLabel}**${repeatNote}.`,
          `**Reason:** ${verdict.reason}`,
          guildState.config.escalateTimeouts
            ? `*Next timeout if repeated will be **${nextTimeoutLabel}**.*`
            : '',
        ]
          .filter(Boolean)
          .join('\n'),
        color: 0xb91c1c,
        replyToMessageId: msg.id,
      });
    } else {
      action = 'timeout_denied';
      userRecord.activeWarnings = 0;
      await sendEmbed(token, msg.channel_id, {
        content: `<@${msg.author.id}>`,
        title: `Warning ${strike}/${maxW} — Final Limit Reached`,
        description: `You reached **${maxW}/${maxW}** warnings regarding **${targetLabel}**.\n**Reason:** ${verdict.reason}\n*(Automatic timeout could not be applied due to role hierarchy or admin permissions.)*`,
        color: 0xdc2626,
        replyToMessageId: msg.id,
      });
    }
  } else {
    const isFinal = strike === maxW - 1;
    await sendEmbed(token, msg.channel_id, {
      content: `<@${msg.author.id}>`,
      title: isFinal ? `Warning ${strike}/${maxW} — Final Warning` : `Warning ${strike}/${maxW}`,
      description: `Please avoid speaking negatively about or attacking **${targetLabel}**.\n**Reason:** ${verdict.reason}\n${isFinal ? `**One more warning will result in a ${timeoutLabel} timeout${repeatNote}.**` : `**${maxW} warnings result in a ${timeoutLabel} timeout${repeatNote}.**`}`,
      color: isFinal ? 0xea580c : 0xd97706,
      replyToMessageId: msg.id,
    });
  }

  const event: GuardEvent = {
    id: `${msg.id}-${now}`,
    at: new Date(now).toISOString(),
    channelId: msg.channel_id,
    messageId: msg.id,
    userId: msg.author.id,
    username: displayName,
    excerpt: content.slice(0, 180),
    action,
    strike,
    maxWarnings: maxW,
    timeoutMinutes: action === 'timeout' ? timeoutMins : undefined,
    confidence: verdict.confidence,
    reason: verdict.reason,
  };

  guildState.events.unshift(event);
  if (guildState.events.length > MAX_EVENTS_STORED) {
    guildState.events.length = MAX_EVENTS_STORED;
  }
  status.lastEventAt = event.at;
  saveState();

  if (guildState.config.logChannelId && guildState.config.logChannelId !== msg.channel_id) {
    const actionLabel =
      action === 'timeout'
        ? `Timed out for ${timeoutLabel} (${strike}/${maxW} • offense #${userRecord.timeouts})`
        : action === 'timeout_denied'
          ? `Strike ${strike}/${maxW} (timeout skipped — higher role/admin)`
          : `Warning ${strike}/${maxW}`;
    await sendEmbed(token, guildState.config.logChannelId, {
      title: 'Bot Guard Action',
      description: [
        `**Member:** <@${msg.author.id}> (${displayName})`,
        `**Channel:** <#${msg.channel_id}>`,
        `**Action:** ${actionLabel}`,
        `**Confidence:** ${Math.round(verdict.confidence * 100)}%`,
        `**Reason:** ${verdict.reason}`,
        `**Message:** ${content.slice(0, 300)}`,
      ].join('\n'),
      color: action === 'warning' ? 0xd97706 : 0xb91c1c,
    }).catch(() => {
      // Ignore logging failures if channel perms changed
    });
  }
}

let ws: WebSocket | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let lastSeq: number | null = null;
let stopping = false;
let reconnectAttempts = 0;

function clearTimers(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

async function inspectBotApplication(token: string): Promise<void> {
  const me = await discordApi(token, '/users/@me');
  if (me.ok) {
    if (typeof me.data.id === 'string') status.botId = me.data.id;
    if (typeof me.data.username === 'string') status.botName = me.data.username;
  }
  const app = await discordApi(token, '/applications/@me');
  if (app.ok && typeof app.data.flags === 'number') {
    const f = app.data.flags;
    status.messageContentIntent =
      (f & APP_FLAG_MESSAGE_CONTENT) !== 0 || (f & APP_FLAG_MESSAGE_CONTENT_LIMITED) !== 0;
  }
}

function scheduleReconnect(token: string, delayMs: number): void {
  if (stopping) return;
  clearTimers();
  reconnectTimer = setTimeout(() => {
    void connectGateway(token);
  }, delayMs);
}

async function connectGateway(token: string): Promise<void> {
  if (stopping) return;
  clearTimers();

  status.gatewayState = 'connecting';
  status.gatewayConnected = false;

  try {
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
      ws = null;
    }

    const socket = new WebSocket(DISCORD_GATEWAY_URL);
    ws = socket;

    socket.addEventListener('message', (evt) => {
      try {
        const payload = JSON.parse(String(evt.data)) as {
          op: number;
          t?: string | null;
          s?: number | null;
          d?: Record<string, unknown> | null;
        };

        if (typeof payload.s === 'number') lastSeq = payload.s;

        if (payload.op === 10 && payload.d) {
          const interval = Number(payload.d.heartbeat_interval) || 41250;
          if (heartbeatTimer) clearInterval(heartbeatTimer);
          heartbeatTimer = setInterval(() => {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ op: 1, d: lastSeq }));
            }
          }, interval);

          socket.send(
            JSON.stringify({
              op: 2,
              d: {
                token,
                intents: GATEWAY_INTENTS,
                properties: {
                  os: 'linux',
                  browser: 'GuildDesk',
                  device: 'GuildDesk',
                },
              },
            })
          );
        } else if (payload.op === 7 || payload.op === 9) {
          socket.close();
        } else if (payload.op === 0 && payload.t === 'READY') {
          reconnectAttempts = 0;
          status.gatewayConnected = true;
          status.gatewayState = 'connected';
          status.lastError = null;
          if (payload.d?.user && typeof payload.d.user === 'object') {
            const u = payload.d.user as { id?: string; username?: string };
            if (u.id) status.botId = u.id;
            if (u.username) status.botName = u.username;
          }
          console.log(`[BotGuard] Gateway connected as ${status.botName} (watching messages contextually)`);
          startOversightSweep(oversightDeps, token);
        } else if (payload.op === 0 && payload.t === 'MESSAGE_CREATE' && payload.d) {
          const msgData = payload.d as unknown as DiscordMessageCreatePayload & {
            member?: { roles?: string[] };
          };
          void (async () => {
            try {
              const consumedByDesk = await handleStaffQueryMessage(
                oversightDeps,
                helpdeskCallbacks,
                token,
                msgData
              );
              if (consumedByDesk) return;
            } catch (err) {
              status.lastError = err instanceof Error ? err.message : 'Staff query handler error.';
              console.warn('[Helpdesk] MESSAGE_CREATE error:', status.lastError);
            }
            try {
              const consumedByDevChat = await handleZeroXPingChat(
                oversightDeps,
                helpdeskCallbacks,
                token,
                msgData
              );
              if (consumedByDevChat) return;
            } catch (err) {
              status.lastError = err instanceof Error ? err.message : 'Dev chat handler error.';
              console.warn('[DevChat] MESSAGE_CREATE error:', status.lastError);
            }
            try {
              const consumedByLeave = await handleLeaveMessage(oversightDeps, token, msgData);
              if (consumedByLeave) return;
            } catch (err) {
              status.lastError = err instanceof Error ? err.message : 'Leave guard handler error.';
              console.warn('[LeaveGuard] MESSAGE_CREATE error:', status.lastError);
            }
            void handleStaffChatMessage(oversightDeps, token, msgData).catch((err) => {
              console.warn('[Oversight] MESSAGE_CREATE error:', err instanceof Error ? err.message : err);
            });
            void handleIncomingMessage(token, msgData).catch((err) => {
              console.warn('[BotGuard] MESSAGE_CREATE error:', err instanceof Error ? err.message : err);
            });
          })();
        } else if (payload.op === 0 && payload.t === 'GUILD_AUDIT_LOG_ENTRY_CREATE' && payload.d) {
          void handleAuditLogEntry(
            oversightDeps,
            token,
            payload.d as unknown as {
              id: string;
              guild_id: string;
              action_type: number;
              user_id: string | null;
              target_id: string | null;
              reason?: string | null;
              changes?: Array<{ key: string; old_value?: unknown; new_value?: unknown }>;
              options?: { count?: string; channel_id?: string };
            }
          );
        }
      } catch (err) {
        console.warn('[BotGuard] Gateway message error:', err instanceof Error ? err.message : err);
      }
    });

    socket.addEventListener('close', (evt) => {
      status.gatewayConnected = false;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }

      if (stopping) return;

      if (evt.code === 4014) {
        status.gatewayState = 'intent_disabled';
        status.messageContentIntent = false;
        status.lastError =
          'Enable "Message Content Intent" in the Discord Developer Portal (Bot → Privileged Gateway Intents) so Strong Bot can read chat messages.';
        console.warn(`[BotGuard] ${status.lastError}`);
        return;
      }

      reconnectAttempts += 1;
      const delay = Math.min(2_000 * 2 ** Math.min(reconnectAttempts, 5), 60_000);
      status.gatewayState = 'error';
      status.lastError = `Gateway disconnected (code ${evt.code}). Reconnecting in ${Math.round(delay / 1000)}s.`;
      scheduleReconnect(token, delay);
    });

    socket.addEventListener('error', () => {
      // Close event handles reconnect
    });
  } catch (err) {
    status.gatewayState = 'error';
    status.lastError = err instanceof Error ? err.message : 'Unable to connect to Discord Gateway.';
    scheduleReconnect(token, 10_000);
  }
}

export function startBotGuard(): void {
  stopping = false;
  status.geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) {
    status.gatewayState = 'no_token';
    status.lastError = 'DISCORD_BOT_TOKEN is not configured.';
    return;
  }

  void (async () => {
    try {
      await inspectBotApplication(token);
      if (status.messageContentIntent === false) {
        status.gatewayState = 'intent_disabled';
        status.lastError =
          'Enable "Message Content Intent" in the Discord Developer Portal (Bot → Privileged Gateway Intents) so Strong Bot can read chat messages.';
        console.warn(`[BotGuard] ${status.lastError}`);
        return;
      }
      await connectGateway(token);
    } catch (err) {
      status.gatewayState = 'error';
      status.lastError = err instanceof Error ? err.message : 'Bot Guard startup error.';
    }
  })();
}

export function retryBotGuardConnection(): void {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  if (!token) {
    status.gatewayState = 'no_token';
    status.lastError = 'DISCORD_BOT_TOKEN is not configured.';
    return;
  }
  stopping = false;
  reconnectAttempts = 0;
  status.lastError = null;
  void (async () => {
    await inspectBotApplication(token);
    if (status.messageContentIntent === false) {
      status.gatewayState = 'intent_disabled';
      status.lastError =
        'Enable "Message Content Intent" in the Discord Developer Portal (Bot → Privileged Gateway Intents) so Strong Bot can read chat messages.';
      return;
    }
    await connectGateway(token);
  })();
}

export function stopBotGuard(): void {
  stopping = true;
  clearTimers();
  stopOversightSweep();
  if (ws) {
    try {
      ws.close();
    } catch {
      // ignore
    }
    ws = null;
  }
}
