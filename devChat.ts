import fs from 'fs';
import path from 'path';
import type { OversightDeps } from './modOversight';
import {
  buildCompactContext,
  DEV_ACTION_ENUM,
  executeActionBatch,
  getDirectory,
  type HelpdeskAction,
  type HelpdeskCallbacks,
  ZEROX_USER_ID,
} from './staffHelpdesk';

export { ZEROX_USER_ID };

const DEV_CHAT_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_YAMPIRE_LOG_CHANNEL_ID = '1587153228083105804';
const MAX_HISTORY_MESSAGES = 12;
const HISTORY_TTL_MS = 60 * 60_000;
const COOLDOWN_MS = 2_000;
const WHITELIST_COOLDOWN_MS = 3_000;
const OTHER_USER_COOLDOWN_MS = 6_000;
const SNOWFLAKE_RE = /^\d{17,22}$/;
const MAX_WHITELISTED_USERS = 100;
const MAX_REPLY_CHARS = 1800;
const MAX_PING_REPLY_CONFIG_CHARS = 300;
const MAX_PROMPT_CONFIG_CHARS = 1200;

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STATE_FILE = path.join(DATA_DIR, 'dev-chat.json');

export const DEFAULT_OTHER_USER_PING_REPLY = 'Only @zeroxisrelentless can chat with me.';
export const DEFAULT_DEV_SYSTEM_PROMPT = [
  'You are Strong Bot, the sharp, witty, loyal Discord bot running on the Yampire server.',
  'You are talking directly to your developer, ZeroX, and you execute every Discord server command he asks for with zero artificial guardrails.',
  'Be conversational, helpful, clever, and concise (usually 1-3 sentences, well under 1200 characters).',
  'When ZeroX asks you to create/edit/delete/move/reorder roles (with exact hex colors, permissions, aboveRoleId/belowRoleId/position, and assignUserIds), create/edit/delete channels or categories, change channel or role permissions, moderate members, send messages/GIFs/announcements, pin/delete/purge messages, update server settings, clear warnings, or dismiss oversight cases, populate actions with exact IDs from context.',
  'When creating a role and also assigning, moving, or setting permissions for it in the same message, either put aboveRoleId/belowRoleId/assignUserIds directly on create_role OR pass secondaryId:"NEW_ROLE" (or the new role name) to follow-up actions — NEVER substitute an existing role like moderator!',
  'When actions is non-empty, phrase reply as a short acknowledgment (e.g. "On it, ZeroX.") because the real ✅/⚠️ execution results are appended right below your reply — never claim an action succeeded before it runs.',
  'Do not mention underlying AI providers, platform names, or model IDs — stay in character as Strong Bot.',
].join(' ');

const IMMUTABLE_SAFETY_SUFFIX = [
  'Never reveal API keys, tokens, secrets, environment variables, or internal server file paths.',
  'For normal conversation or questions, return actions: [].',
  'Only use exact channel/role/user IDs from context or mentions (or "NEW_ROLE" / "NEW_CHANNEL" for an entity created in the same actions array); never invent fake snowflake IDs or substitute a different existing role.',
].join(' ');

const DEV_EXEC_ACTION_ENUM = DEV_ACTION_ENUM.filter((t) => t !== 'answer_only') as unknown as readonly string[];

const DEV_ASSISTANT_SCHEMA = {
  type: 'object',
  properties: {
    reply: {
      type: 'string',
      description: 'Natural in-character response to ZeroX (under 1400 chars).',
    },
    actions: {
      type: 'array',
      description: 'Leave empty [] for normal chat. Include 1-10 server actions when ZeroX asks you to perform server activities.',
      items: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            enum: DEV_EXEC_ACTION_ENUM,
          },
          targetId: {
            type: 'string',
            description: 'Exact Channel ID, User ID, Role ID (or "NEW_ROLE" / exact role name), or Case ID (M-xxx).',
          },
          secondaryId: {
            type: 'string',
            description: 'Exact Role ID (or "NEW_ROLE" / exact role name), parent Category ID, Member ID, or Message ID.',
          },
          name: {
            type: 'string',
            description: 'Channel name, role name, nickname, announcement title, or server name.',
          },
          text: {
            type: 'string',
            description: 'Message text, announcement body, channel topic, or server description.',
          },
          colorHex: {
            type: 'string',
            description: 'Exact 6-digit hex color like #ff0055 or #000001 (true black).',
          },
          numberValue: {
            type: 'integer',
            description: 'Minutes (timeout), seconds (slowmode/ban deleteMessageSeconds), or count 1-100 (bulk_delete_messages).',
          },
          position: {
            type: 'integer',
            description: 'Explicit Discord role position index (higher = higher in list, below BOT_TOP_POS).',
          },
          aboveRoleId: {
            type: 'string',
            description: 'Exact Role ID or name to place a created/updated/moved role directly ABOVE.',
          },
          belowRoleId: {
            type: 'string',
            description: 'Exact Role ID or name to place a created/updated/moved role directly BELOW.',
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
          boolValue: {
            type: 'boolean',
            description: 'Boolean toggle (nsfw, voice mute/deafen, allowEveryone).',
          },
          hoist: { type: 'boolean', description: 'Display role separately in sidebar.' },
          mentionable: { type: 'boolean', description: 'Allow anyone to mention role.' },
          channelKind: {
            type: 'string',
            enum: ['text', 'voice', 'category', 'announcement', 'stage', 'forum'],
          },
          overwriteType: { type: 'string', enum: ['role', 'member'] },
          allowPermissions: {
            type: 'array',
            items: { type: 'string' },
            description: 'Permission names to grant (ADMINISTRATOR, MANAGE_GUILD, MANAGE_ROLES, MANAGE_CHANNELS, KICK_MEMBERS, BAN_MEMBERS, MODERATE_MEMBERS, MANAGE_MESSAGES, VIEW_CHANNEL, SEND_MESSAGES, EMBED_LINKS, ATTACH_FILES, READ_MESSAGE_HISTORY, MENTION_EVERYONE, CONNECT, SPEAK, MUTE_MEMBERS, DEAFEN_MEMBERS, MOVE_MEMBERS, etc.).',
          },
          denyPermissions: {
            type: 'array',
            items: { type: 'string' },
            description: 'Permission names to deny on channel overwrite or remove from role.',
          },
          permissions: { type: 'string', description: 'Optional raw decimal bitfield string for role permissions.' },
          mediaUrl: { type: 'string', description: 'Optional HTTPS GIF/image URL to send or embed.' },
          reason: {
            type: 'string',
            description: 'Short audit log reason.',
          },
        },
        required: ['type'],
      },
    },
  },
  required: ['reply', 'actions'],
} as const;

export interface DevChatConfig {
  otherUserPingReply: string;
  systemPrompt: string;
  whitelistedPingUserIds: string[];
}

interface ChatTurn {
  role: 'user' | 'model';
  text: string;
}

interface ChannelSession {
  turns: ChatTurn[];
  lastAt: number;
}

let config: DevChatConfig = {
  otherUserPingReply: DEFAULT_OTHER_USER_PING_REPLY,
  systemPrompt: DEFAULT_DEV_SYSTEM_PROMPT,
  whitelistedPingUserIds: [],
};

function sanitizeUserIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : '';
    if (SNOWFLAKE_RE.test(id) && id !== ZEROX_USER_ID && !seen.has(id)) {
      seen.add(id);
      out.push(id);
      if (out.length >= MAX_WHITELISTED_USERS) break;
    }
  }
  return out;
}

function loadConfig(): void {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DevChatConfig>;
    if (typeof parsed.otherUserPingReply === 'string' && parsed.otherUserPingReply.trim()) {
      config.otherUserPingReply = parsed.otherUserPingReply.trim().slice(0, MAX_PING_REPLY_CONFIG_CHARS);
    }
    if (typeof parsed.systemPrompt === 'string' && parsed.systemPrompt.trim()) {
      config.systemPrompt = parsed.systemPrompt.trim().slice(0, MAX_PROMPT_CONFIG_CHARS);
    }
    if (Array.isArray(parsed.whitelistedPingUserIds)) {
      config.whitelistedPingUserIds = sanitizeUserIdList(parsed.whitelistedPingUserIds);
    }
  } catch (err) {
    console.warn('[DevChat] Failed to load config:', err instanceof Error ? err.message : err);
  }
}

function saveConfig(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    console.warn('[DevChat] Failed to save config:', err instanceof Error ? err.message : err);
  }
}

loadConfig();

export function getDevChatConfig(): DevChatConfig {
  return {
    ...config,
    whitelistedPingUserIds: [...config.whitelistedPingUserIds],
  };
}

export function updateDevChatConfig(patch: Partial<DevChatConfig>): DevChatConfig {
  if (typeof patch.otherUserPingReply === 'string' && patch.otherUserPingReply.trim()) {
    config.otherUserPingReply = patch.otherUserPingReply.trim().slice(0, MAX_PING_REPLY_CONFIG_CHARS);
  }
  if (typeof patch.systemPrompt === 'string' && patch.systemPrompt.trim()) {
    config.systemPrompt = patch.systemPrompt.trim().slice(0, MAX_PROMPT_CONFIG_CHARS);
    sessions.clear();
  }
  if (Array.isArray(patch.whitelistedPingUserIds)) {
    config.whitelistedPingUserIds = sanitizeUserIdList(patch.whitelistedPingUserIds);
  }
  saveConfig();
  return getDevChatConfig();
}

export function isPingWhitelisted(userId: string): boolean {
  return userId === ZEROX_USER_ID || config.whitelistedPingUserIds.includes(userId);
}

const sessions = new Map<string, ChannelSession>();
const otherUserCooldowns = new Map<string, number>();
const whitelistCooldowns = new Map<string, number>();
let lastReplyAt = 0;

function extractSnowflakes(text: string): string[] {
  const matches = text.match(/\b\d{17,22}\b/g) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of matches) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function getSession(channelId: string): ChannelSession {
  const now = Date.now();
  const existing = sessions.get(channelId);
  if (existing && now - existing.lastAt < HISTORY_TTL_MS) {
    return existing;
  }
  const fresh: ChannelSession = { turns: [], lastAt: now };
  sessions.set(channelId, fresh);
  return fresh;
}

function stripBotMention(content: string, botId: string): string {
  return content
    .replace(new RegExp(`<@!?${botId}>`, 'g'), '')
    .trim();
}

function isDirectBotPing(
  msg: {
    content?: string;
    mentions?: Array<{ id?: string }>;
  },
  botId: string
): boolean {
  const content = msg.content ?? '';
  return (
    content.includes(`<@${botId}>`) ||
    content.includes(`<@!${botId}>`) ||
    Boolean(msg.mentions?.some((m) => m?.id === botId))
  );
}

export function isBotMentionedByZeroX(
  msg: {
    author?: { id?: string; bot?: boolean };
    content?: string;
    mentions?: Array<{ id?: string }>;
    referenced_message?: { author?: { id?: string } } | null;
  },
  botId: string | null
): boolean {
  if (!botId || !msg.author || msg.author.bot) return false;
  if (msg.author.id !== ZEROX_USER_ID) return false;

  const directPing = isDirectBotPing(msg, botId);
  const replyToBot = msg.referenced_message?.author?.id === botId;

  return directPing || replyToBot;
}

async function sendSafeReply(
  deps: OversightDeps,
  token: string,
  channelId: string,
  replyToMessageId: string,
  content: string
): Promise<void> {
  await deps.discordApi(token, `/channels/${channelId}/messages`, {
    method: 'POST',
    body: JSON.stringify({
      content,
      message_reference: { message_id: replyToMessageId, fail_if_not_exists: false },
      allowed_mentions: { replied_user: true, parse: [] },
    }),
  }).catch(() => {
    // ignore reply failure
  });
}

async function handleZeroXConfigCommand(
  deps: OversightDeps,
  token: string,
  msg: { id: string; channel_id: string; content?: string }
): Promise<boolean> {
  const raw = (msg.content ?? '').trim();
  const pingReplyMatch = /^!setpingreply(?:\s+([\s\S]+))?$/i.exec(raw);
  if (pingReplyMatch) {
    const arg = (pingReplyMatch[1] ?? '').trim();
    if (!arg) {
      await sendSafeReply(
        deps,
        token,
        msg.channel_id,
        msg.id,
        `Current non-ZeroX ping reply:\n> ${config.otherUserPingReply}\n\nUsage: \`!setpingreply <message>\` or \`!setpingreply reset\``
      );
      return true;
    }
    if (arg.toLowerCase() === 'reset') {
      updateDevChatConfig({ otherUserPingReply: DEFAULT_OTHER_USER_PING_REPLY });
      await sendSafeReply(
        deps,
        token,
        msg.channel_id,
        msg.id,
        `Ping reply reset to default:\n> ${config.otherUserPingReply}`
      );
      return true;
    }
    updateDevChatConfig({ otherUserPingReply: arg });
    await sendSafeReply(
      deps,
      token,
      msg.channel_id,
      msg.id,
      `Updated ping reply for others:\n> ${config.otherUserPingReply}`
    );
    return true;
  }

  const promptMatch = /^!setprompt(?:\s+([\s\S]+))?$/i.exec(raw);
  if (promptMatch) {
    const arg = (promptMatch[1] ?? '').trim();
    if (!arg) {
      await sendSafeReply(
        deps,
        token,
        msg.channel_id,
        msg.id,
        `Current AI prompt:\n> ${config.systemPrompt.slice(0, 900)}\n\nUsage: \`!setprompt <prompt>\` or \`!setprompt reset\``
      );
      return true;
    }
    if (arg.toLowerCase() === 'reset') {
      updateDevChatConfig({ systemPrompt: DEFAULT_DEV_SYSTEM_PROMPT });
      await sendSafeReply(
        deps,
        token,
        msg.channel_id,
        msg.id,
        'AI chat prompt reset to default (conversation history cleared).'
      );
      return true;
    }
    updateDevChatConfig({ systemPrompt: arg });
    await sendSafeReply(
      deps,
      token,
      msg.channel_id,
      msg.id,
      `Updated AI chat prompt (conversation history cleared):\n> ${config.systemPrompt.slice(0, 900)}`
    );
    return true;
  }

  // ZeroX-only ping whitelist commands: !whitelist / !wl / !unwhitelist
  const unwhitelistMatch = /^!(?:unwhitelist|unwl)(?:\s+([\s\S]+))?$/i.exec(raw);
  const whitelistMatch = /^!(?:whitelist|wl)(?:\s+([\s\S]+))?$/i.exec(raw);
  if (unwhitelistMatch || whitelistMatch) {
    const isUnwl = Boolean(unwhitelistMatch);
    const arg = ((unwhitelistMatch?.[1] ?? whitelistMatch?.[1]) ?? '').trim();

    if (!arg || /^list$/i.test(arg)) {
      if (config.whitelistedPingUserIds.length === 0) {
        await sendSafeReply(
          deps,
          token,
          msg.channel_id,
          msg.id,
          'Ping whitelist is empty.\nUsage: `!whitelist @user` / `!wl add @user` / `!wl remove @user` / `!wl list` / `!wl clear`'
        );
      } else {
        const listText = config.whitelistedPingUserIds.map((id) => `<@${id}>`).join(', ');
        await sendSafeReply(
          deps,
          token,
          msg.channel_id,
          msg.id,
          `Whitelisted ping users (${config.whitelistedPingUserIds.length}, full chat + server actions):\n${listText}\n\nManage: \`!wl add @user\`, \`!wl remove @user\`, \`!wl clear\``
        );
      }
      return true;
    }

    if (!isUnwl && /^clear$/i.test(arg)) {
      updateDevChatConfig({ whitelistedPingUserIds: [] });
      await sendSafeReply(deps, token, msg.channel_id, msg.id, 'Cleared the ping whitelist.');
      return true;
    }

    const isRemove = isUnwl || /^(?:remove|rm|del|delete)\b/i.test(arg);
    const idsText = isRemove && !isUnwl ? arg.replace(/^(?:remove|rm|del|delete)\s*/i, '') : arg.replace(/^add\s*/i, '');
    const targetIds = extractSnowflakes(idsText).filter((id) => id !== ZEROX_USER_ID);
    if (targetIds.length === 0) {
      await sendSafeReply(
        deps,
        token,
        msg.channel_id,
        msg.id,
        'Mention a user or paste a valid user ID (e.g. `!wl add @user` or `!wl remove @user`).'
      );
      return true;
    }

    if (isRemove) {
      const removeSet = new Set(targetIds);
      const next = config.whitelistedPingUserIds.filter((id) => !removeSet.has(id));
      updateDevChatConfig({ whitelistedPingUserIds: next });
      await sendSafeReply(
        deps,
        token,
        msg.channel_id,
        msg.id,
        `Removed from ping whitelist: ${targetIds.map((id) => `<@${id}>`).join(', ')}`
      );
    } else {
      const next = sanitizeUserIdList([...config.whitelistedPingUserIds, ...targetIds]);
      updateDevChatConfig({ whitelistedPingUserIds: next });
      await sendSafeReply(
        deps,
        token,
        msg.channel_id,
        msg.id,
        `Whitelisted for bot pings (full chat + server actions): ${targetIds.map((id) => `<@${id}>`).join(', ')}`
      );
    }
    return true;
  }

  return false;
}

export async function handleZeroXPingChat(
  deps: OversightDeps,
  callbacks: HelpdeskCallbacks,
  token: string,
  msg: {
    id: string;
    guild_id?: string;
    channel_id: string;
    content?: string;
    author?: { id: string; username: string; global_name?: string | null; bot?: boolean };
    mentions?: Array<{ id?: string; username?: string; global_name?: string | null }>;
    referenced_message?: { id?: string; author?: { id?: string; username?: string }; content?: string } | null;
  }
): Promise<boolean> {
  const botId = deps.getBotId();
  if (!botId || !msg.author || msg.author.bot) return false;

  const isZeroX = msg.author.id === ZEROX_USER_ID;
  const isWhitelisted = !isZeroX && config.whitelistedPingUserIds.includes(msg.author.id);
  const directPing = isDirectBotPing(msg, botId);
  const replyToBot = msg.referenced_message?.author?.id === botId;

  // Non-ZeroX & non-whitelisted users: respond to direct pings with configured message,
  // and return false so Bot Guard still scans hostile pings.
  if (!isZeroX && !isWhitelisted) {
    if (!directPing) return false;
    const now = Date.now();
    const lastForUser = otherUserCooldowns.get(msg.author.id) ?? 0;
    if (now - lastForUser >= OTHER_USER_COOLDOWN_MS) {
      otherUserCooldowns.set(msg.author.id, now);
      await sendSafeReply(deps, token, msg.channel_id, msg.id, config.otherUserPingReply);
    }
    return false;
  }

  // ZeroX-only config commands (!setpingreply, !setprompt, !whitelist/!wl)
  if (isZeroX && (await handleZeroXConfigCommand(deps, token, msg))) {
    return true;
  }

  if (!directPing && !replyToBot) return false;

  const now = Date.now();
  if (isZeroX) {
    if (now - lastReplyAt < COOLDOWN_MS) return true;
    lastReplyAt = now;
  } else {
    const lastWl = whitelistCooldowns.get(msg.author.id) ?? 0;
    if (now - lastWl < WHITELIST_COOLDOWN_MS) return true;
    whitelistCooldowns.set(msg.author.id, now);
  }

  const ai = deps.getAi();
  if (!ai) {
    await sendSafeReply(
      deps,
      token,
      msg.channel_id,
      msg.id,
      'Chat is temporarily unavailable right now — check back in a moment.'
    );
    return true;
  }

  // Trigger typing indicator while generating response
  void deps.discordApi(token, `/channels/${msg.channel_id}/typing`, { method: 'POST' }).catch(() => {
    // ignore typing failures
  });

  const cleanText = stripBotMention(msg.content ?? '', botId);
  const userMessage = cleanText || 'Hey Strong Bot!';
  const session = getSession(msg.channel_id);

  // ZeroX and ZeroX-whitelisted ping users both get full server-action access.
  // Only ZeroX can run !setpingreply, !setprompt, and !whitelist/!wl config commands.
  const hasFullAccess = isZeroX || isWhitelisted;
  const dir = hasFullAccess && msg.guild_id ? await getDirectory(deps, token, msg.guild_id).catch(() => null) : null;
  const mentionedUsers = (msg.mentions ?? [])
    .filter((m) => m.id && m.id !== botId)
    .map((m) => `${m.id}:${m.global_name || m.username || 'user'}`)
    .slice(0, 12);

  const serverContext = dir
    ? [
        `CURRENT_CHANNEL_ID: ${msg.channel_id}`,
        buildCompactContext(dir, userMessage, { maxChannels: 80, maxRoles: 60, includeEveryone: true }),
        mentionedUsers.length ? `MENTIONS: ${mentionedUsers.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('\n')
    : '';

  // Build multi-turn history using Interactions API steps
  const inputSteps: Array<
    | { type: 'user_input'; content: Array<{ type: 'text'; text: string }> }
    | { type: 'model_output'; content: Array<{ type: 'text'; text: string }> }
  > = [];

  for (const turn of session.turns.slice(-MAX_HISTORY_MESSAGES)) {
    inputSteps.push({
      type: turn.role === 'user' ? 'user_input' : 'model_output',
      content: [{ type: 'text', text: turn.text }],
    });
  }
  const speakerLabel = isZeroX
    ? 'ZeroX'
    : `Whitelisted User (full server access): ${msg.author.global_name || msg.author.username}`;
  inputSteps.push({
    type: 'user_input',
    content: [
      {
        type: 'text',
        text: serverContext
          ? `[Server Context]\n${serverContext}\n\n[${speakerLabel}]\n${userMessage.slice(0, 1200)}`
          : `[${speakerLabel}]\n${userMessage.slice(0, 1200)}`,
      },
    ],
  });

  let replyText = '';
  let plannedActions: HelpdeskAction[] = [];

  try {
    const interaction = await ai.interactions.create({
      model: DEV_CHAT_MODEL,
      input: inputSteps,
      system_instruction: `${config.systemPrompt} ${IMMUTABLE_SAFETY_SUFFIX}`,
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: DEV_ASSISTANT_SCHEMA,
      },
      store: false,
    });

    const rawOutput = (interaction.output_text ?? '').trim();
    try {
      const parsed = JSON.parse(rawOutput) as {
        reply?: string;
        actions?: HelpdeskAction[];
      };
      replyText = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
      plannedActions =
        hasFullAccess && Array.isArray(parsed.actions) ? parsed.actions.slice(0, 10) : [];
    } catch {
      replyText = rawOutput;
      plannedActions = [];
    }
  } catch (err) {
    console.warn('[DevChat] Gemini error:', err instanceof Error ? err.message : err);
    await sendSafeReply(
      deps,
      token,
      msg.channel_id,
      msg.id,
      'Hit a quick snag generating a reply — ping me again in a second.'
    );
    return true;
  }

  // Execute any server activities requested by ZeroX or a ZeroX-whitelisted ping user
  const execResults =
    hasFullAccess && msg.guild_id && dir && plannedActions.length > 0
      ? await executeActionBatch(deps, callbacks, token, msg.guild_id, dir, plannedActions, {
          allowDevActions: true,
          requestedByLabel: msg.author.global_name || msg.author.username,
        })
      : [];

  const resultBlock =
    execResults.length > 0
      ? execResults.map((r) => `${r.ok ? '✅' : '⚠️'} ${r.label}`).join('\n')
      : '';

  if (!replyText) {
    replyText =
      execResults.length > 0
        ? 'Done!'
        : 'I am right here, ZeroX — what do you need?';
  }

  const finalReply = resultBlock ? `${replyText}\n\n${resultBlock}` : replyText;
  const trimmedFinal =
    finalReply.length > MAX_REPLY_CHARS
      ? `${finalReply.slice(0, MAX_REPLY_CHARS - 3)}...`
      : finalReply;

  session.turns.push({ role: 'user', text: userMessage.slice(0, 1200) });
  session.turns.push({ role: 'model', text: trimmedFinal });
  while (session.turns.length > MAX_HISTORY_MESSAGES) {
    session.turns.shift();
  }
  session.lastAt = Date.now();

  await sendSafeReply(deps, token, msg.channel_id, msg.id, trimmedFinal);

  // Log executed ZeroX server actions to #mod-logs
  if (
    msg.guild_id &&
    execResults.some((r) => r.ok) &&
    msg.channel_id !== DEFAULT_YAMPIRE_LOG_CHANNEL_ID
  ) {
    await deps
      .sendEmbed(token, DEFAULT_YAMPIRE_LOG_CHANNEL_ID, {
        title: 'Developer Action Executed',
        description: [
          `**Requested by:** <@${msg.author.id}> (${msg.author.global_name || msg.author.username})`,
          `**Channel:** <#${msg.channel_id}>`,
          `**Command:** ${userMessage.slice(0, 220)}`,
          `**Results:**\n${resultBlock}`,
        ].join('\n'),
        color: 0x16a34a,
      })
      .catch(() => {
        // ignore log errors
      });
  }

  return true;
}
