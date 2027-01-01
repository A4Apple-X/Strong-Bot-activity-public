import type { GoogleGenAI } from '@google/genai';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STATE_FILE = path.join(DATA_DIR, 'mod-oversight.json');

const DEFAULT_YAMPIRE_GUILD_ID = '1557076304950726797';
const ZEROX_USER_ID = '1573672219710591039';
const DEFAULT_YAMPIRE_STAFF_CHAT_ID = '1584835197889683457';
const DEFAULT_YAMPIRE_MOD_LOG_ID = '1587153228083105804';
const DEFAULT_YAMPIRE_JAILED_ROLE_ID = '1587153220927627415';
const DEFAULT_YAMPIRE_MOD_ROLE_IDS = [
  '1557076304975888404', // moderator
  '1583895071919571016', // trial-mod
];
const DEFAULT_YAMPIRE_MONITORED_ROLE_IDS = [
  DEFAULT_YAMPIRE_JAILED_ROLE_ID,
  ...DEFAULT_YAMPIRE_MOD_ROLE_IDS,
  '1573800526871658607', // co-owner
];

const AUDIT_ACTION_CHANNEL_DELETE = 12;
const AUDIT_ACTION_CHANNEL_OVERWRITE_DELETE = 15;
const AUDIT_ACTION_KICK = 20;
const AUDIT_ACTION_BAN = 22;
const AUDIT_ACTION_UNBAN = 23;
const AUDIT_ACTION_MEMBER_UPDATE = 24;
const AUDIT_ACTION_MEMBER_ROLE_UPDATE = 25;
const AUDIT_ACTION_MEMBER_DISCONNECT = 26;
const AUDIT_ACTION_ROLE_UPDATE = 31;
const AUDIT_ACTION_ROLE_DELETE = 32;
const AUDIT_ACTION_WEBHOOK_CREATE = 50;
const AUDIT_ACTION_BULK_DELETE = 73;
const AUDIT_ACTION_AUTOMOD_RULE_UPDATE = 141;
const AUDIT_ACTION_AUTOMOD_RULE_DELETE = 142;

const OVERSIGHT_MODEL = 'gemini-3.5-flash-lite';
const MAX_CASES_STORED = 100;
const BURST_WINDOW_MS = 5 * 60_000;
const BURST_THRESHOLD = 3;
const SWEEP_INTERVAL_MS = 60_000;

export interface OversightConfig {
  enabled: boolean;
  staffChatChannelId: string | null;
  logChannelId: string | null;
  ignoreOwner: boolean;
  confidenceThreshold: number;
  reminderMinutes: number;
  responseDeadlineMinutes: number;
  mediumTimeoutMinutes: number;
  highTimeoutMinutes: number;
  stripModRolesOnHigh: boolean;
  autoRevertOnAbuse: boolean;
  monitoredRoleIds: string[];
  punishableRoleIds: string[];
  jailedRoleId: string | null;
}

export interface ModCase {
  id: string;
  guildId: string;
  createdAt: string;
  resolvedAt: string | null;
  status: 'awaiting_explanation' | 'awaiting_followup' | 'justified' | 'mod_abuse' | 'unanswered' | 'dismissed';
  actionType: number;
  actionLabel: string;
  actionDetails: string;
  auditReason: string | null;
  moderatorId: string;
  moderatorName: string;
  targetId: string | null;
  targetName: string | null;
  promptMessageId: string | null;
  reminderMessageId: string | null;
  reminderSentAt: string | null;
  attempts: number;
  explanations: string[];
  highSeverityAction?: boolean;
  burstCount5m?: number;
  revertMeta?: {
    kind: 'timeout' | 'jailed_role';
    roleId?: string;
  } | null;
  verdict: {
    verdict: 'justified' | 'needs_more_info' | 'mod_abuse';
    severity: 'none' | 'low' | 'medium' | 'high';
    confidence: number;
    explanation: string;
    punishmentApplied: string;
  } | null;
}

export interface ModAbuseRecord {
  moderatorId: string;
  username: string;
  justifiedCount: number;
  abuseCount: number;
  unansweredCount: number;
  warnings: number;
  timeouts: number;
  rolesStripped: string[];
  lastAt: string;
  lastReason: string;
}

interface GuildOversightState {
  config: OversightConfig;
  nextCaseNum: number;
  cases: ModCase[];
  modRecords: Record<string, ModAbuseRecord>;
}

interface PersistedOversight {
  guilds: Record<string, GuildOversightState>;
}

export interface OversightVerdict {
  verdict: 'justified' | 'needs_more_info' | 'mod_abuse';
  severity: 'none' | 'low' | 'medium' | 'high';
  confidence: number;
  explanation: string;
  punishmentRecommendation: 'none' | 'warn' | 'timeout_medium' | 'timeout_high_strip';
}

export interface OversightDeps {
  getAi: () => GoogleGenAI | null;
  getBotId: () => string | null;
  discordApi: (
    token: string,
    endpoint: string,
    options?: RequestInit
  ) => Promise<{ ok: boolean; status: number; data: Record<string, unknown> }>;
  sendEmbed: (
    token: string,
    channelId: string,
    payload: {
      content?: string;
      title: string;
      description: string;
      color: number;
      replyToMessageId?: string;
    }
  ) => Promise<string | null>;
}

function defaultConfig(guildId: string): OversightConfig {
  const isYampire = guildId === DEFAULT_YAMPIRE_GUILD_ID;
  return {
    enabled: true,
    staffChatChannelId: isYampire ? DEFAULT_YAMPIRE_STAFF_CHAT_ID : null,
    logChannelId: isYampire ? DEFAULT_YAMPIRE_MOD_LOG_ID : null,
    ignoreOwner: true,
    confidenceThreshold: 0.72,
    reminderMinutes: 15,
    responseDeadlineMinutes: 30,
    mediumTimeoutMinutes: 60,
    highTimeoutMinutes: 1440,
    stripModRolesOnHigh: true,
    autoRevertOnAbuse: true,
    monitoredRoleIds: isYampire ? [...DEFAULT_YAMPIRE_MONITORED_ROLE_IDS] : [],
    punishableRoleIds: isYampire ? [...DEFAULT_YAMPIRE_MOD_ROLE_IDS] : [],
    jailedRoleId: isYampire ? DEFAULT_YAMPIRE_JAILED_ROLE_ID : null,
  };
}

let persisted: PersistedOversight = { guilds: {} };

function loadState(): void {
  try {
    if (!fs.existsSync(STATE_FILE)) return;
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedOversight>;
    if (parsed && typeof parsed === 'object' && parsed.guilds && typeof parsed.guilds === 'object') {
      persisted = { guilds: parsed.guilds };
    }
  } catch (err) {
    console.warn('[ModOversight] Failed to load state:', err instanceof Error ? err.message : err);
  }
}

function saveState(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STATE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(persisted, null, 2), 'utf8');
    fs.renameSync(tmp, STATE_FILE);
  } catch (err) {
    console.warn('[ModOversight] Failed to save state:', err instanceof Error ? err.message : err);
  }
}

function ensureModRecord(g: GuildOversightState, moderatorId: string, username: string): ModAbuseRecord {
  const existing = g.modRecords[moderatorId];
  if (existing) {
    if (!Number.isInteger(existing.justifiedCount)) existing.justifiedCount = 0;
    if (!Number.isInteger(existing.unansweredCount)) existing.unansweredCount = 0;
    if (!Number.isInteger(existing.abuseCount)) existing.abuseCount = 0;
    if (!Number.isInteger(existing.warnings)) existing.warnings = 0;
    if (!Number.isInteger(existing.timeouts)) existing.timeouts = 0;
    if (!Array.isArray(existing.rolesStripped)) existing.rolesStripped = [];
    existing.username = username || existing.username;
    return existing;
  }
  const created: ModAbuseRecord = {
    moderatorId,
    username,
    justifiedCount: 0,
    abuseCount: 0,
    unansweredCount: 0,
    warnings: 0,
    timeouts: 0,
    rolesStripped: [],
    lastAt: new Date().toISOString(),
    lastReason: '',
  };
  g.modRecords[moderatorId] = created;
  return created;
}

function getGuildState(guildId: string): GuildOversightState {
  if (!persisted.guilds[guildId]) {
    persisted.guilds[guildId] = {
      config: defaultConfig(guildId),
      nextCaseNum: 101,
      cases: [],
      modRecords: {},
    };
  }
  const g = persisted.guilds[guildId];
  g.config = { ...defaultConfig(guildId), ...(g.config ?? {}) };
  if (!Number.isInteger(g.nextCaseNum) || g.nextCaseNum < 1) g.nextCaseNum = 101;
  if (!Array.isArray(g.cases)) g.cases = [];
  if (!g.modRecords || typeof g.modRecords !== 'object') g.modRecords = {};
  for (const [id, rec] of Object.entries(g.modRecords)) {
    if (!Number.isInteger(rec.justifiedCount)) rec.justifiedCount = 0;
    if (!Number.isInteger(rec.unansweredCount)) rec.unansweredCount = 0;
    if (!rec.moderatorId) rec.moderatorId = id;
  }
  return g;
}

loadState();

export function getGuildOversightSnapshot(guildId: string) {
  const g = getGuildState(guildId);
  return {
    config: { ...g.config },
    cases: g.cases.slice(0, 60),
    modRecords: Object.values(g.modRecords).sort(
      (a, b) =>
        b.abuseCount - a.abuseCount ||
        b.unansweredCount - a.unansweredCount ||
        b.lastAt.localeCompare(a.lastAt)
    ),
  };
}

export function updateGuildOversightConfig(
  guildId: string,
  patch: Partial<OversightConfig>
): OversightConfig {
  const g = getGuildState(guildId);
  if (typeof patch.enabled === 'boolean') g.config.enabled = patch.enabled;
  if (patch.staffChatChannelId === null || typeof patch.staffChatChannelId === 'string') {
    g.config.staffChatChannelId = patch.staffChatChannelId;
  }
  if (patch.logChannelId === null || typeof patch.logChannelId === 'string') {
    g.config.logChannelId = patch.logChannelId;
  }
  if (typeof patch.ignoreOwner === 'boolean') g.config.ignoreOwner = patch.ignoreOwner;
  if (typeof patch.stripModRolesOnHigh === 'boolean') {
    g.config.stripModRolesOnHigh = patch.stripModRolesOnHigh;
  }
  if (typeof patch.autoRevertOnAbuse === 'boolean') {
    g.config.autoRevertOnAbuse = patch.autoRevertOnAbuse;
  }
  if (typeof patch.confidenceThreshold === 'number' && Number.isFinite(patch.confidenceThreshold)) {
    g.config.confidenceThreshold = Math.min(Math.max(patch.confidenceThreshold, 0.5), 0.99);
  }
  if (Number.isInteger(patch.reminderMinutes)) {
    g.config.reminderMinutes = Math.min(Math.max(Number(patch.reminderMinutes), 2), 720);
  }
  if (Number.isInteger(patch.responseDeadlineMinutes)) {
    g.config.responseDeadlineMinutes = Math.min(Math.max(Number(patch.responseDeadlineMinutes), 5), 1440);
  }
  if (g.config.reminderMinutes >= g.config.responseDeadlineMinutes) {
    g.config.reminderMinutes = Math.max(1, Math.floor(g.config.responseDeadlineMinutes / 2));
  }
  if (Number.isInteger(patch.mediumTimeoutMinutes)) {
    g.config.mediumTimeoutMinutes = Math.min(Math.max(Number(patch.mediumTimeoutMinutes), 1), 10080);
  }
  if (Number.isInteger(patch.highTimeoutMinutes)) {
    g.config.highTimeoutMinutes = Math.min(Math.max(Number(patch.highTimeoutMinutes), 5), 40320);
  }
  saveState();
  return { ...g.config };
}

export function dismissOversightCase(guildId: string, caseId: string): boolean {
  const g = getGuildState(guildId);
  const c = g.cases.find((x) => x.id === caseId);
  if (!c) return false;
  c.status = 'dismissed';
  c.resolvedAt = new Date().toISOString();
  saveState();
  return true;
}

const OVERSIGHT_SCHEMA = {
  type: 'object',
  properties: {
    verdict: {
      type: 'string',
      enum: ['justified', 'needs_more_info', 'mod_abuse'],
      description: 'Whether the moderation action is justified, needs clearer evidence, or constitutes mod abuse.',
    },
    severity: {
      type: 'string',
      enum: ['none', 'low', 'medium', 'high'],
      description: 'Severity of mod abuse (use "none" when verdict is justified or needs_more_info).',
    },
    confidence: {
      type: 'number',
      description: 'Confidence score from 0 to 1.',
    },
    explanation: {
      type: 'string',
      description: 'Concise plain-English ruling for staff chat (under 240 chars).',
    },
    punishmentRecommendation: {
      type: 'string',
      enum: ['none', 'warn', 'timeout_medium', 'timeout_high_strip'],
      description: 'Recommended accountability action.',
    },
  },
  required: ['verdict', 'severity', 'confidence', 'explanation', 'punishmentRecommendation'],
} as const;

export interface EvidenceImageBlock {
  mime_type: string;
  data: string;
}

export async function evaluateModeratorExplanation(
  ai: GoogleGenAI,
  params: {
    actionLabel: string;
    actionDetails: string;
    auditReason: string | null;
    moderatorName: string;
    targetName: string | null;
    explanations: string[];
    attempt: number;
    priorAbuseCount: number;
    priorUnansweredCount?: number;
    priorJustifiedCount?: number;
    highSeverityAction?: boolean;
    burstCount5m?: number;
    evidenceImages?: EvidenceImageBlock[];
  }
): Promise<OversightVerdict> {
  const prompt = [
    `Moderation Action: ${params.actionLabel}${params.highSeverityAction ? ' [HIGH-SEVERITY ACTION — strict proof required]' : ''}`,
    `Action Details: ${params.actionDetails}`,
    `Moderator: ${params.moderatorName}`,
    `Target Member: ${params.targetName ?? 'Unknown / Multiple'}`,
    `Original Audit Log Reason: ${params.auditReason ?? '(none provided)'}`,
    `Moderator Track Record: ${params.priorJustifiedCount ?? 0} justified, ${params.priorAbuseCount} confirmed abuse, ${params.priorUnansweredCount ?? 0} unanswered deadlines`,
    params.burstCount5m && params.burstCount5m >= BURST_THRESHOLD
      ? `WARNING: BURST ACTIVITY — ${params.burstCount5m} moderation actions by this moderator in the last 5 minutes.`
      : '',
    `Explanation Attempt #: ${params.attempt} of 2`,
    `Moderator Explanation(s):\n${params.explanations.map((e, i) => `${i + 1}. ${e}`).join('\n')}`,
    params.evidenceImages?.length
      ? `Attached Screenshot Evidence: ${params.evidenceImages.length} image(s) provided below.`
      : 'Attached Screenshot Evidence: none',
  ]
    .filter(Boolean)
    .join('\n');

  const inputPayload =
    params.evidenceImages && params.evidenceImages.length > 0
      ? [
          ...params.evidenceImages.map((img) => ({
            type: 'image' as const,
            mime_type: img.mime_type,
            data: img.data,
          })),
          { type: 'text' as const, text: prompt },
        ]
      : prompt;

  const interaction = await ai.interactions.create({
    model: OVERSIGHT_MODEL,
    input: inputPayload,
    system_instruction: [
      'You are an impartial, strict Head of Moderation Oversight auditing a Discord moderator\'s action.',
      'Evaluate whether their explanation and any attached screenshot evidence genuinely justify the action taken, proportionately to its severity.',
      '- Return "justified" if there is a credible, concrete rule violation (spam, slurs, harassment, scam links, NSFW, raid, ban evasion, repeated warnings ignored) with specific facts or screenshot proof, OR a clearly accidental action that was promptly undone.',
      '- Return "needs_more_info" ONLY on Attempt 1 if the explanation is vague, lazy, buzzword-only ("spam", "toxic", "being annoying", "trust me", "everyone agreed", "rule break" with no quote/screenshot/details), or lacks proof for a HIGH-SEVERITY action (ban, kick, bulk delete, channel/role/AutoMod delete, webhook create, staff/jail role change).',
      '- Return "mod_abuse" if: (a) the moderator admits bias/revenge/boredom/joking/trolling/disagreement/power-tripping ("I don\'t like him", "funny", "because I can", "he disagreed with me"), (b) punishes disproportionately or during suspicious burst activity without raid evidence, OR (c) still gives no concrete facts/evidence on Attempt 2.',
      '- For severity: "low" = minor/frivolous timeout, mute, or nickname edit; "medium" = abusive kick, long timeout, jail, voice disconnect, or retaliatory action; "high" = abusive ban, mass delete, channel/role/AutoMod tamper, unauthorized webhook, severe power-trip, or repeat offender.',
      '- Map punishmentRecommendation cleanly: justified/needs_more_info -> "none"; low -> "warn"; medium -> "timeout_medium"; high -> "timeout_high_strip".',
      'Respond with valid JSON matching the schema.',
    ].join(' '),
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: OVERSIGHT_SCHEMA,
    },
    store: false,
  });

  const raw = interaction.output_text?.trim() || '{}';
  let parsed: Partial<OversightVerdict> = {};
  try {
    parsed = JSON.parse(raw) as Partial<OversightVerdict>;
  } catch {
    throw new Error('Failed to parse oversight verdict.');
  }

  const verdict: OversightVerdict['verdict'] =
    parsed.verdict === 'mod_abuse' || parsed.verdict === 'needs_more_info' ? parsed.verdict : 'justified';
  const severity: OversightVerdict['severity'] =
    parsed.severity === 'low' || parsed.severity === 'medium' || parsed.severity === 'high'
      ? parsed.severity
      : 'none';
  const confidence =
    typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
      ? Math.min(Math.max(parsed.confidence, 0), 1)
      : 0;
  const explanation =
    typeof parsed.explanation === 'string' && parsed.explanation.trim().length > 0
      ? parsed.explanation.trim().slice(0, 260)
      : 'Review completed.';
  const punishmentRecommendation: OversightVerdict['punishmentRecommendation'] =
    parsed.punishmentRecommendation === 'warn' ||
    parsed.punishmentRecommendation === 'timeout_medium' ||
    parsed.punishmentRecommendation === 'timeout_high_strip'
      ? parsed.punishmentRecommendation
      : 'none';

  return { verdict, severity, confidence, explanation, punishmentRecommendation };
}

interface AuditLogEntryPayload {
  id: string;
  guild_id: string;
  action_type: number;
  user_id: string | null;
  target_id: string | null;
  reason?: string | null;
  changes?: Array<{
    key: string;
    old_value?: unknown;
    new_value?: unknown;
  }>;
  options?: {
    count?: string;
    channel_id?: string;
  };
}

interface GuildMemberCache {
  ownerId: string | null;
  expiresAt: number;
}
const guildOwnerCache = new Map<string, GuildMemberCache>();

async function getGuildOwnerId(deps: OversightDeps, token: string, guildId: string): Promise<string | null> {
  const cached = guildOwnerCache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.ownerId;
  const res = await deps.discordApi(token, `/guilds/${guildId}`);
  const ownerId = res.ok && typeof res.data.owner_id === 'string' ? res.data.owner_id : null;
  guildOwnerCache.set(guildId, { ownerId, expiresAt: Date.now() + 10 * 60_000 });
  return ownerId;
}

async function resolveUserDisplay(
  deps: OversightDeps,
  token: string,
  userId: string | null
): Promise<{ name: string; isBot: boolean }> {
  if (!userId) return { name: 'Unknown', isBot: false };
  const res = await deps.discordApi(token, `/users/${userId}`);
  if (!res.ok) return { name: userId, isBot: false };
  const username =
    (typeof res.data.global_name === 'string' && res.data.global_name) ||
    (typeof res.data.username === 'string' && res.data.username) ||
    userId;
  return { name: username, isBot: Boolean(res.data.bot) };
}

interface DescribedAction {
  label: string;
  details: string;
  highSeverity: boolean;
  revertMeta: ModCase['revertMeta'];
}

function getChangeValue(entry: AuditLogEntryPayload, key: string) {
  return (entry.changes ?? []).find((c) => c.key === key);
}

function describeAuditAction(
  entry: AuditLogEntryPayload,
  monitoredRoleIds: Set<string>,
  jailedRoleId: string | null
): DescribedAction | null {
  switch (entry.action_type) {
    case AUDIT_ACTION_KICK:
      return { label: 'Member Kick', details: 'Kicked member from the server.', highSeverity: true, revertMeta: null };
    case AUDIT_ACTION_BAN:
      return { label: 'Member Ban', details: 'Permanently banned member from the server.', highSeverity: true, revertMeta: null };
    case AUDIT_ACTION_UNBAN:
      return { label: 'Member Unban', details: 'Removed a ban from the server.', highSeverity: true, revertMeta: null };
    case AUDIT_ACTION_MEMBER_DISCONNECT:
      return {
        label: 'Voice Disconnect',
        details: 'Forcibly disconnected a member from voice.',
        highSeverity: false,
        revertMeta: null,
      };
    case AUDIT_ACTION_CHANNEL_DELETE: {
      const nameCh = getChangeValue(entry, 'name');
      const chName = typeof nameCh?.old_value === 'string' ? `#${nameCh.old_value}` : entry.target_id ?? 'channel';
      return {
        label: 'Channel Deleted',
        details: `Deleted channel ${chName}.`,
        highSeverity: true,
        revertMeta: null,
      };
    }
    case AUDIT_ACTION_CHANNEL_OVERWRITE_DELETE:
      return {
        label: 'Channel Permission Overwrite Deleted',
        details: `Deleted permission overwrite in channel ${entry.target_id ? `<#${entry.target_id}>` : 'unknown'}.`,
        highSeverity: true,
        revertMeta: null,
      };
    case AUDIT_ACTION_ROLE_UPDATE: {
      const permCh = getChangeValue(entry, 'permissions');
      const nameCh = getChangeValue(entry, 'name');
      if (!permCh && !nameCh) return null;
      const parts: string[] = [];
      if (nameCh) parts.push(`Name: "${String(nameCh.old_value ?? '')}" → "${String(nameCh.new_value ?? '')}"`);
      if (permCh) parts.push(`Permissions changed (${String(permCh.old_value ?? '?')} → ${String(permCh.new_value ?? '?')})`);
      return {
        label: 'Role Modified',
        details: parts.join(' | '),
        highSeverity: Boolean(permCh),
        revertMeta: null,
      };
    }
    case AUDIT_ACTION_ROLE_DELETE: {
      const nameCh = getChangeValue(entry, 'name');
      return {
        label: 'Role Deleted',
        details: `Deleted role "${typeof nameCh?.old_value === 'string' ? nameCh.old_value : entry.target_id ?? 'role'}".`,
        highSeverity: true,
        revertMeta: null,
      };
    }
    case AUDIT_ACTION_WEBHOOK_CREATE: {
      const nameCh = getChangeValue(entry, 'name');
      return {
        label: 'Webhook Created',
        details: `Created webhook "${typeof nameCh?.new_value === 'string' ? nameCh.new_value : 'unnamed'}".`,
        highSeverity: true,
        revertMeta: null,
      };
    }
    case AUDIT_ACTION_AUTOMOD_RULE_UPDATE: {
      const enabledCh = getChangeValue(entry, 'enabled');
      const nameCh = getChangeValue(entry, 'name');
      if (enabledCh && enabledCh.new_value === false) {
        return {
          label: 'AutoMod Rule Disabled',
          details: `Disabled AutoMod rule "${typeof nameCh?.old_value === 'string' ? nameCh.old_value : entry.target_id ?? 'rule'}".`,
          highSeverity: true,
          revertMeta: null,
        };
      }
      if (!enabledCh && !getChangeValue(entry, 'actions') && !getChangeValue(entry, 'trigger_metadata')) {
        return null;
      }
      return {
        label: 'AutoMod Rule Modified',
        details: `Modified AutoMod rule ${entry.target_id ?? ''}.`.trim(),
        highSeverity: true,
        revertMeta: null,
      };
    }
    case AUDIT_ACTION_AUTOMOD_RULE_DELETE:
      return {
        label: 'AutoMod Rule Deleted',
        details: `Deleted AutoMod rule ${entry.target_id ?? ''}.`.trim(),
        highSeverity: true,
        revertMeta: null,
      };
    case AUDIT_ACTION_MEMBER_UPDATE: {
      const toCh = getChangeValue(entry, 'communication_disabled_until');
      if (toCh) {
        if (typeof toCh.new_value === 'string') {
          const untilMs = Date.parse(toCh.new_value);
          const mins = Number.isFinite(untilMs) ? Math.max(1, Math.round((untilMs - Date.now()) / 60_000)) : 0;
          return {
            label: mins > 0 ? `Timeout (${mins}m)` : 'Timeout Applied',
            details: `Timed out member until ${new Date(toCh.new_value).toUTCString()}.`,
            highSeverity: mins >= 1440,
            revertMeta: { kind: 'timeout' },
          };
        }
        if (toCh.old_value && !toCh.new_value) {
          return {
            label: 'Timeout Removed',
            details: 'Manually removed an active timeout.',
            highSeverity: false,
            revertMeta: null,
          };
        }
      }
      const muteCh = getChangeValue(entry, 'mute');
      if (muteCh && typeof muteCh.new_value === 'boolean') {
        return {
          label: muteCh.new_value ? 'Server Voice Mute' : 'Server Voice Unmute',
          details: muteCh.new_value ? 'Server-muted a member in voice.' : 'Removed server voice mute.',
          highSeverity: false,
          revertMeta: null,
        };
      }
      const deafCh = getChangeValue(entry, 'deaf');
      if (deafCh && typeof deafCh.new_value === 'boolean') {
        return {
          label: deafCh.new_value ? 'Server Voice Deafen' : 'Server Voice Undeafen',
          details: deafCh.new_value ? 'Server-deafened a member in voice.' : 'Removed server voice deafen.',
          highSeverity: false,
          revertMeta: null,
        };
      }
      const nickCh = getChangeValue(entry, 'nick');
      if (nickCh) {
        return {
          label: 'Nickname Changed',
          details: `Changed nickname: "${String(nickCh.old_value ?? '(none)')}" → "${String(nickCh.new_value ?? '(cleared)')}".`,
          highSeverity: false,
          revertMeta: null,
        };
      }
      return null;
    }
    case AUDIT_ACTION_MEMBER_ROLE_UPDATE: {
      const added = (entry.changes ?? [])
        .filter((c) => c.key === '$add' && Array.isArray(c.new_value))
        .flatMap((c) => c.new_value as Array<{ id: string; name?: string }>);
      const removed = (entry.changes ?? [])
        .filter((c) => c.key === '$remove' && Array.isArray(c.new_value))
        .flatMap((c) => c.new_value as Array<{ id: string; name?: string }>);
      const relevantAdd = added.filter((r) => monitoredRoleIds.has(r.id));
      const relevantRem = removed.filter((r) => monitoredRoleIds.has(r.id));
      if (!relevantAdd.length && !relevantRem.length) return null;
      const parts: string[] = [];
      if (relevantAdd.length) parts.push(`Added: ${relevantAdd.map((r) => r.name || r.id).join(', ')}`);
      if (relevantRem.length) parts.push(`Removed: ${relevantRem.map((r) => r.name || r.id).join(', ')}`);
      const jailedAdded = jailedRoleId && relevantAdd.some((r) => r.id === jailedRoleId);
      return {
        label: 'Mod / State Role Update',
        details: parts.join(' | '),
        highSeverity: true,
        revertMeta: jailedAdded && jailedRoleId ? { kind: 'jailed_role', roleId: jailedRoleId } : null,
      };
    }
    case AUDIT_ACTION_BULK_DELETE: {
      const count = entry.options?.count ? Number(entry.options.count) : 0;
      return {
        label: `Bulk Message Delete (${count || '?'})`,
        details: `Bulk deleted ${count || 'multiple'} messages${entry.options?.channel_id ? ` in <#${entry.options.channel_id}>` : ''}.`,
        highSeverity: count >= 5 || count === 0,
        revertMeta: null,
      };
    }
    default:
      return null;
  }
}

function countRecentActions(g: GuildOversightState, moderatorId: string): number {
  const cutoff = Date.now() - BURST_WINDOW_MS;
  let count = 1; // include the incoming action
  for (const c of g.cases) {
    if (c.moderatorId === moderatorId && Date.parse(c.createdAt) >= cutoff) {
      count += 1;
    }
  }
  return count;
}

export async function handleAuditLogEntry(
  deps: OversightDeps,
  token: string,
  entry: AuditLogEntryPayload
): Promise<void> {
  if (!entry.guild_id || !entry.user_id) return;
  const g = getGuildState(entry.guild_id);
  if (!g.config.enabled || !g.config.staffChatChannelId) return;

  const botId = deps.getBotId();
  if (botId && entry.user_id === botId) return;
  if (entry.user_id === ZEROX_USER_ID) return;

  const described = describeAuditAction(
    entry,
    new Set(g.config.monitoredRoleIds),
    g.config.jailedRoleId
  );
  if (!described) return;

  if (g.config.ignoreOwner) {
    const ownerId = await getGuildOwnerId(deps, token, entry.guild_id);
    if (ownerId && entry.user_id === ownerId) return;
  }

  const modUser = await resolveUserDisplay(deps, token, entry.user_id);
  if (modUser.isBot) return;

  // For nickname edits on self, ignore (user changing own nickname isn't mod abuse)
  if (
    entry.action_type === AUDIT_ACTION_MEMBER_UPDATE &&
    described.label === 'Nickname Changed' &&
    entry.target_id === entry.user_id
  ) {
    return;
  }

  const targetUser =
    entry.target_id && entry.action_type !== AUDIT_ACTION_CHANNEL_DELETE && entry.action_type !== AUDIT_ACTION_ROLE_DELETE && entry.action_type !== AUDIT_ACTION_ROLE_UPDATE && entry.action_type !== AUDIT_ACTION_WEBHOOK_CREATE && entry.action_type !== AUDIT_ACTION_AUTOMOD_RULE_UPDATE && entry.action_type !== AUDIT_ACTION_AUTOMOD_RULE_DELETE && entry.action_type !== AUDIT_ACTION_CHANNEL_OVERWRITE_DELETE
      ? await resolveUserDisplay(deps, token, entry.target_id)
      : null;

  const burstCount5m = countRecentActions(g, entry.user_id);
  const isBurst = burstCount5m >= BURST_THRESHOLD;

  const caseId = `M-${g.nextCaseNum++}`;
  const description = [
    `**Case:** \`${caseId}\``,
    `**Moderator:** <@${entry.user_id}> (${modUser.name})`,
    `**Action:** ${described.label}${described.highSeverity ? ' *(High Severity — Proof Required)*' : ''}`,
    `**Details:** ${described.details}`,
    targetUser ? `**Target:** <@${entry.target_id}> (${targetUser.name})` : '**Target:** Server / channel / multiple',
    `**Audit Reason:** ${entry.reason?.trim() || '*None provided*'}`,
    isBurst ? `⚠️ **Burst Alert:** ${burstCount5m} moderation actions in the last 5 minutes.` : '',
    '',
    `Please **reply directly to this message** (or include \`${caseId}\`) with the reason & evidence within **${g.config.responseDeadlineMinutes} minutes**.`,
    `*(Unanswered cases auto-escalate after the deadline.)*`,
  ]
    .filter((line) => line !== '')
    .join('\n');

  const promptMessageId = await deps.sendEmbed(token, g.config.staffChatChannelId, {
    content: `<@${entry.user_id}>`,
    title: isBurst
      ? `⚠️ Burst Moderation Review — ${caseId}`
      : `Moderation Review Required — ${caseId}`,
    description,
    color: isBurst || described.highSeverity ? 0xea580c : 0xd97706,
  });

  const newCase: ModCase = {
    id: caseId,
    guildId: entry.guild_id,
    createdAt: new Date().toISOString(),
    resolvedAt: null,
    status: 'awaiting_explanation',
    actionType: entry.action_type,
    actionLabel: described.label,
    actionDetails: described.details,
    auditReason: entry.reason?.trim() || null,
    moderatorId: entry.user_id,
    moderatorName: modUser.name,
    targetId: targetUser ? entry.target_id : null,
    targetName: targetUser?.name ?? null,
    promptMessageId,
    reminderMessageId: null,
    reminderSentAt: null,
    attempts: 0,
    explanations: [],
    highSeverityAction: described.highSeverity,
    burstCount5m,
    revertMeta: described.revertMeta,
    verdict: null,
  };

  g.cases.unshift(newCase);
  if (g.cases.length > MAX_CASES_STORED) g.cases.length = MAX_CASES_STORED;
  saveState();
}

async function tryRevertAbusiveAction(
  deps: OversightDeps,
  token: string,
  guildId: string,
  c: ModCase
): Promise<string | null> {
  if (!c.revertMeta || !c.targetId) return null;
  if (c.revertMeta.kind === 'timeout') {
    const res = await deps.discordApi(token, `/guilds/${guildId}/members/${c.targetId}`, {
      method: 'PATCH',
      body: JSON.stringify({ communication_disabled_until: null }),
    });
    return res.ok ? 'Auto-reverted abusive timeout on target' : 'Could not auto-revert target timeout (role hierarchy)';
  }
  if (c.revertMeta.kind === 'jailed_role' && c.revertMeta.roleId) {
    const mRes = await deps.discordApi(token, `/guilds/${guildId}/members/${c.targetId}`);
    const roles = mRes.ok && Array.isArray(mRes.data.roles) ? (mRes.data.roles as string[]) : [];
    if (!roles.includes(c.revertMeta.roleId)) return null;
    const nextRoles = roles.filter((r) => r !== c.revertMeta!.roleId);
    const rRes = await deps.discordApi(token, `/guilds/${guildId}/members/${c.targetId}`, {
      method: 'PATCH',
      body: JSON.stringify({ roles: nextRoles }),
    });
    return rRes.ok ? 'Removed abusive jailed role from target' : 'Could not remove jailed role from target';
  }
  return null;
}

async function enforceModAbuse(
  deps: OversightDeps,
  token: string,
  g: GuildOversightState,
  activeCase: ModCase,
  opts: {
    severity: 'low' | 'medium' | 'high';
    confidence: number;
    explanation: string;
    isUnanswered: boolean;
    replyToMessageId?: string;
  }
): Promise<void> {
  const modRecord = ensureModRecord(g, activeCase.moderatorId, activeCase.moderatorName);
  modRecord.abuseCount += 1;
  if (opts.isUnanswered) modRecord.unansweredCount += 1;
  modRecord.lastAt = new Date().toISOString();
  modRecord.lastReason = opts.explanation;

  // Progressive escalation ladder:
  // 3+ total abuse incidents -> always HIGH (long timeout + strip mod roles)
  // 2 abuse incidents OR 2+ unanswered deadlines -> minimum MEDIUM (60m timeout)
  let effectiveSeverity: 'low' | 'medium' | 'high' = opts.severity;
  if (modRecord.abuseCount >= 3) {
    effectiveSeverity = 'high';
  } else if (
    effectiveSeverity === 'low' &&
    (modRecord.abuseCount >= 2 || modRecord.unansweredCount >= 2)
  ) {
    effectiveSeverity = 'medium';
  }

  const actionsTaken: string[] = [];

  if (effectiveSeverity === 'low') {
    modRecord.warnings += 1;
    actionsTaken.push('Formal mod abuse warning recorded (next offense triggers timeout)');
  } else {
    const mins =
      effectiveSeverity === 'high' ? g.config.highTimeoutMinutes : g.config.mediumTimeoutMinutes;
    const until = new Date(Date.now() + mins * 60_000).toISOString();
    const tRes = await deps.discordApi(
      token,
      `/guilds/${activeCase.guildId}/members/${activeCase.moderatorId}`,
      { method: 'PATCH', body: JSON.stringify({ communication_disabled_until: until }) }
    );
    if (tRes.ok) {
      modRecord.timeouts += 1;
      actionsTaken.push(`Timed out for ${mins} minutes`);
    } else {
      actionsTaken.push('Timeout blocked by role hierarchy / admin perms (owner review needed)');
    }

    if (effectiveSeverity === 'high' && g.config.stripModRolesOnHigh && g.config.punishableRoleIds.length > 0) {
      const mRes = await deps.discordApi(
        token,
        `/guilds/${activeCase.guildId}/members/${activeCase.moderatorId}`
      );
      const currentRoles = mRes.ok && Array.isArray(mRes.data.roles) ? (mRes.data.roles as string[]) : [];
      const toRemove = g.config.punishableRoleIds.filter((rid) => currentRoles.includes(rid));
      if (toRemove.length > 0) {
        const nextRoles = currentRoles.filter((rid) => !toRemove.includes(rid));
        const rRes = await deps.discordApi(
          token,
          `/guilds/${activeCase.guildId}/members/${activeCase.moderatorId}`,
          { method: 'PATCH', body: JSON.stringify({ roles: nextRoles }) }
        );
        if (rRes.ok) {
          modRecord.rolesStripped = Array.from(new Set([...modRecord.rolesStripped, ...toRemove]));
          actionsTaken.push(`Removed ${toRemove.length} moderator role(s)`);
        } else {
          actionsTaken.push('Role removal blocked by role hierarchy / permissions');
        }
      }
    }
  }

  if (g.config.autoRevertOnAbuse && !opts.isUnanswered) {
    const revertNote = await tryRevertAbusiveAction(deps, token, activeCase.guildId, activeCase);
    if (revertNote) actionsTaken.push(revertNote);
  }

  const punishmentSummary = actionsTaken.join(' • ');
  activeCase.status = opts.isUnanswered ? 'unanswered' : 'mod_abuse';
  activeCase.resolvedAt = new Date().toISOString();
  activeCase.verdict = {
    verdict: 'mod_abuse',
    severity: effectiveSeverity,
    confidence: opts.confidence,
    explanation: opts.explanation,
    punishmentApplied: punishmentSummary,
  };
  saveState();

  const titlePrefix = opts.isUnanswered ? 'Deadline Missed — Auto-Escalated' : 'Mod Abuse Confirmed';
  if (g.config.staffChatChannelId) {
    await deps.sendEmbed(token, g.config.staffChatChannelId, {
      content: `<@${activeCase.moderatorId}>`,
      title: `${titlePrefix} — ${activeCase.id} (${effectiveSeverity.toUpperCase()})`,
      description: [
        `**Finding:** ${opts.explanation}`,
        opts.isUnanswered ? '' : `**Confidence:** ${Math.round(opts.confidence * 100)}%`,
        `**Action Taken:** ${punishmentSummary}`,
        `**Record:** ${modRecord.justifiedCount} justified • ${modRecord.abuseCount} abuse • ${modRecord.unansweredCount} ignored`,
      ]
        .filter(Boolean)
        .join('\n'),
      color: 0xb91c1c,
      replyToMessageId: opts.replyToMessageId ?? activeCase.reminderMessageId ?? activeCase.promptMessageId ?? undefined,
    });
  }

  if (g.config.logChannelId && g.config.logChannelId !== g.config.staffChatChannelId) {
    await deps.sendEmbed(token, g.config.logChannelId, {
      title: `${opts.isUnanswered ? 'Unanswered Case Escalated' : 'Mod Abuse Action'} — ${activeCase.id}`,
      description: [
        `**Moderator:** <@${activeCase.moderatorId}> (${activeCase.moderatorName})`,
        `**Original Action:** ${activeCase.actionLabel} (${activeCase.actionDetails})`,
        `**Target:** ${activeCase.targetId ? `<@${activeCase.targetId}>` : 'Server / channel / multiple'}`,
        `**Severity:** ${effectiveSeverity.toUpperCase()}`,
        `**Punishment:** ${punishmentSummary}`,
        `**Finding:** ${opts.explanation}`,
      ].join('\n'),
      color: 0xb91c1c,
    }).catch(() => {
      // Ignore log failures
    });
  }
}

export async function handleStaffChatMessage(
  deps: OversightDeps,
  token: string,
  msg: {
    id: string;
    guild_id?: string;
    channel_id: string;
    content?: string;
    author?: { id: string; username: string; global_name?: string | null; bot?: boolean };
    referenced_message?: { id: string } | null;
    attachments?: Array<{
      id?: string;
      filename?: string;
      url?: string;
      content_type?: string;
      size?: number;
    }>;
  }
): Promise<void> {
  if (!msg.guild_id || !msg.author || msg.author.bot) return;
  const content = (msg.content ?? '').trim();
  const attachments = Array.isArray(msg.attachments) ? msg.attachments : [];
  if (!content && attachments.length === 0) return;

  const g = getGuildState(msg.guild_id);
  if (!g.config.enabled || !g.config.staffChatChannelId) return;
  if (msg.channel_id !== g.config.staffChatChannelId) return;

  const replyToId = msg.referenced_message?.id ?? null;
  const caseMatch = /\bM-\d+\b/i.exec(content)?.[0]?.toUpperCase() ?? null;

  const openForMod = g.cases.filter(
    (c) =>
      (c.status === 'awaiting_explanation' || c.status === 'awaiting_followup') &&
      c.moderatorId === msg.author!.id
  );

  let activeCase = openForMod.find((c) => {
    if (replyToId && (c.promptMessageId === replyToId || c.reminderMessageId === replyToId)) return true;
    if (caseMatch && c.id.toUpperCase() === caseMatch) return true;
    return false;
  });

  // Convenience fallback: if the mod attaches image evidence and has exactly 1 open case, attach it to that case
  if (!activeCase && openForMod.length === 1 && attachments.length > 0 && !replyToId) {
    activeCase = openForMod[0];
  }

  if (!activeCase) return;

  const ai = deps.getAi();
  if (!ai) {
    await deps.sendEmbed(token, msg.channel_id, {
      title: `Review Unavailable — ${activeCase.id}`,
      description: 'AI review service is not configured, so automatic explanation review could not run.',
      color: 0xdc2626,
      replyToMessageId: msg.id,
    });
    return;
  }

  const evidenceImages: EvidenceImageBlock[] = [];
  const attachmentLabels: string[] = [];
  for (const att of attachments.slice(0, 4)) {
    const label = att.filename || 'attachment';
    attachmentLabels.push(label);
    const mime = (att.content_type || '').toLowerCase();
    const isImage = /^image\/(png|jpeg|webp|gif)$/.test(mime);
    const sizeOk = typeof att.size !== 'number' || att.size <= 2 * 1024 * 1024;
    if (isImage && sizeOk && att.url && evidenceImages.length < 2) {
      try {
        const res = await fetch(att.url, { signal: AbortSignal.timeout(8_000) });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.byteLength > 0 && buf.byteLength <= 2 * 1024 * 1024) {
            evidenceImages.push({ mime_type: mime, data: buf.toString('base64') });
          }
        }
      } catch {
        // Ignore single attachment fetch failure; still note filename
      }
    }
  }

  const combinedText = [
    content.slice(0, 1200),
    attachmentLabels.length ? `[Attachments: ${attachmentLabels.join(', ')}]` : '',
  ]
    .filter(Boolean)
    .join(' ');

  const modRecord = ensureModRecord(g, activeCase.moderatorId, activeCase.moderatorName);
  const nextAttempt = activeCase.attempts + 1;
  const candidateExplanations = [...activeCase.explanations, combinedText];

  let verdict: OversightVerdict;
  try {
    verdict = await evaluateModeratorExplanation(ai, {
      actionLabel: activeCase.actionLabel,
      actionDetails: activeCase.actionDetails,
      auditReason: activeCase.auditReason,
      moderatorName: activeCase.moderatorName,
      targetName: activeCase.targetName,
      explanations: candidateExplanations,
      attempt: nextAttempt,
      priorAbuseCount: modRecord.abuseCount,
      priorUnansweredCount: modRecord.unansweredCount,
      priorJustifiedCount: modRecord.justifiedCount,
      highSeverityAction: activeCase.highSeverityAction,
      burstCount5m: activeCase.burstCount5m,
      evidenceImages,
    });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.warn('[ModOversight] Gemini error:', errMsg);
    await deps.sendEmbed(token, msg.channel_id, {
      content: `<@${activeCase.moderatorId}>`,
      title: `Review Retry Needed — ${activeCase.id}`,
      description: `I couldn't complete the review right now. Your attempt wasn't counted — please reply again in a moment.`,
      color: 0xd97706,
      replyToMessageId: msg.id,
    }).catch(() => {
      // ignore
    });
    return;
  }

  activeCase.attempts = nextAttempt;
  activeCase.explanations = candidateExplanations;

  if (verdict.verdict === 'needs_more_info' && activeCase.attempts < 2) {
    activeCase.status = 'awaiting_followup';
    const followId = await deps.sendEmbed(token, msg.channel_id, {
      content: `<@${activeCase.moderatorId}>`,
      title: `More Detail Needed — ${activeCase.id}`,
      description: `${verdict.explanation}\n\nPlease **reply directly to this message** with the specific rule broken and concrete evidence (final chance before escalation).`,
      color: 0xeab308,
      replyToMessageId: msg.id,
    });
    if (followId) activeCase.promptMessageId = followId;
    saveState();
    return;
  }

  const confirmedAbuse =
    verdict.verdict === 'mod_abuse' && verdict.confidence >= g.config.confidenceThreshold;

  if (!confirmedAbuse) {
    activeCase.status = 'justified';
    activeCase.resolvedAt = new Date().toISOString();
    activeCase.verdict = {
      verdict: 'justified',
      severity: 'none',
      confidence: verdict.confidence,
      explanation: verdict.explanation,
      punishmentApplied: 'None — explanation justified',
    };
    modRecord.justifiedCount += 1;
    modRecord.lastAt = new Date().toISOString();
    saveState();

    await deps.sendEmbed(token, msg.channel_id, {
      content: `<@${activeCase.moderatorId}>`,
      title: `Explanation Justified — ${activeCase.id}`,
      description: [
        `Your explanation${attachmentLabels.length ? ' and evidence' : ''} for **${activeCase.actionLabel}** are **justified**. Case cleared — no further action needed.`,
        '',
        `**Verdict:** Justified (${Math.round(verdict.confidence * 100)}%)`,
        `**Notes:** ${verdict.explanation}`,
      ].join('\n'),
      color: 0x16a34a,
      replyToMessageId: msg.id,
    });

    if (g.config.logChannelId && g.config.logChannelId !== msg.channel_id) {
      await deps.sendEmbed(token, g.config.logChannelId, {
        title: `Case Cleared (Justified) — ${activeCase.id}`,
        description: [
          `**Moderator:** <@${activeCase.moderatorId}> (${activeCase.moderatorName})`,
          `**Original Action:** ${activeCase.actionLabel}`,
          `**Target:** ${activeCase.targetId ? `<@${activeCase.targetId}>` : 'Server / channel / multiple'}`,
          `**Notes:** ${verdict.explanation}`,
        ].join('\n'),
        color: 0x16a34a,
      }).catch(() => {
        // Ignore log failures
      });
    }
    return;
  }

  const baseSeverity: 'low' | 'medium' | 'high' =
    verdict.severity === 'none' ? 'low' : verdict.severity;

  await enforceModAbuse(deps, token, g, activeCase, {
    severity: baseSeverity,
    confidence: verdict.confidence,
    explanation: verdict.explanation,
    isUnanswered: false,
    replyToMessageId: msg.id,
  });
}

let sweepTimer: NodeJS.Timeout | null = null;
let sweepRunning = false;

export async function runOverdueOversightSweep(
  deps: OversightDeps,
  token: string
): Promise<void> {
  if (sweepRunning) return;
  sweepRunning = true;
  try {
    const now = Date.now();
    for (const [guildId, g] of Object.entries(persisted.guilds)) {
      if (!g.config.enabled || !g.config.staffChatChannelId) continue;
      const reminderMs = g.config.reminderMinutes * 60_000;
      const deadlineMs = g.config.responseDeadlineMinutes * 60_000;

      for (const c of [...g.cases]) {
        if (c.guildId !== guildId) continue;
        if (c.status !== 'awaiting_explanation' && c.status !== 'awaiting_followup') continue;
        const createdMs = Date.parse(c.createdAt);
        if (!Number.isFinite(createdMs)) continue;
        const ageMs = now - createdMs;

        if (ageMs >= deadlineMs) {
          const baseSev: 'low' | 'medium' | 'high' = c.highSeverityAction ? 'medium' : 'low';
          await enforceModAbuse(deps, token, g, c, {
            severity: baseSev,
            confidence: 1,
            explanation: `Failed to explain ${c.actionLabel} within the ${g.config.responseDeadlineMinutes}-minute deadline.`,
            isUnanswered: true,
          });
          continue;
        }

        if (ageMs >= reminderMs && !c.reminderSentAt) {
          const minsLeft = Math.max(1, Math.ceil((deadlineMs - ageMs) / 60_000));
          const rId = await deps.sendEmbed(token, g.config.staffChatChannelId, {
            content: `<@${c.moderatorId}>`,
            title: `Reminder: Explanation Overdue — ${c.id}`,
            description: `You still haven't explained **${c.actionLabel}**.\nReply directly to this message (or include \`${c.id}\`) within **${minsLeft} minute(s)** to avoid automatic escalation.`,
            color: 0xeab308,
            replyToMessageId: c.promptMessageId ?? undefined,
          });
          c.reminderSentAt = new Date(now).toISOString();
          if (rId) c.reminderMessageId = rId;
          saveState();
        }
      }
    }
  } catch (err) {
    console.warn('[ModOversight] Sweep error:', err instanceof Error ? err.message : err);
  } finally {
    sweepRunning = false;
  }
}

export function startOversightSweep(deps: OversightDeps, token: string): void {
  stopOversightSweep();
  sweepTimer = setInterval(() => {
    void runOverdueOversightSweep(deps, token);
  }, SWEEP_INTERVAL_MS);
}

export function stopOversightSweep(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}
