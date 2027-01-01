export type AppSection =
  | 'server'
  | 'emojis'
  | 'channels'
  | 'roles'
  | 'announcements'
  | 'guard'
  | 'oversight'
  | 'helpdesk';

export interface DiscordBotInfo {
  id: string;
  username: string;
  discriminator: string;
  avatarUrl: string | null;
}

export interface GuildSummary {
  id: string;
  name: string;
  iconUrl: string | null;
  owner?: boolean;
  permissions?: string;
}

export interface ConnectionStatus {
  tokenConfigured: boolean;
  defaultGuildIdConfigured: boolean;
  defaultGuildId: string | null;
  connected: boolean;
  error: string | null;
  errorCode: string | null;
  bot: DiscordBotInfo | null;
  guilds: GuildSummary[];
}

export interface GuildDetail {
  id: string;
  name: string;
  description: string | null;
  iconUrl: string | null;
  bannerUrl: string | null;
  premiumTier: number;
  premiumSubscriptionCount: number;
  approximateMemberCount: number | null;
  approximatePresenceCount: number | null;
  emojiLimitPerType: number;
  features: string[];
}

export type EmojiIssueSeverity = 'error' | 'warning' | 'info';

export type EmojiIssueCode =
  | 'unavailable'
  | 'duplicate_stem'
  | 'role_restricted'
  | 'short_name'
  | 'numeric_suffix'
  | 'mixed_case'
  | 'long_name'
  | 'underscore_noise';

export interface EmojiIssue {
  code: EmojiIssueCode;
  severity: EmojiIssueSeverity;
  label: string;
  detail: string;
}

export interface GuildEmoji {
  id: string;
  name: string;
  animated: boolean;
  available: boolean;
  managed: boolean;
  requireColons: boolean;
  roleIds: string[];
  roleNames: string[];
  creator: {
    id: string;
    username: string;
    globalName: string | null;
    avatarUrl: string | null;
  } | null;
  createdAt: string;
  markdownTag: string;
  cdnUrl: string;
  cdnPngUrl: string;
  issues: EmojiIssue[];
  normalizedStem: string;
}

export interface EmojiAuditSummary {
  total: number;
  staticCount: number;
  animatedCount: number;
  limitPerType: number;
  flaggedCount: number;
  unavailableCount: number;
  roleRestrictedCount: number;
  duplicateStemCount: number;
  namingIssueCount: number;
  managedCount: number;
  issueBreakdown: Record<EmojiIssueCode, number>;
  duplicateGroups: Array<{ stem: string; emojiIds: string[]; names: string[] }>;
}

export interface GuildEmojisResponse {
  guild: GuildDetail;
  emojis: GuildEmoji[];
  summary: EmojiAuditSummary;
  roles: Array<{ id: string; name: string; colorHex: string; managed: boolean }>;
  canManageExpressions: boolean | null;
}

export type DiscordChannelType =
  | 0 // GUILD_TEXT
  | 2 // GUILD_VOICE
  | 4 // GUILD_CATEGORY
  | 5 // GUILD_ANNOUNCEMENT
  | 13 // GUILD_STAGE_VOICE
  | 15; // GUILD_FORUM

export interface GuildChannel {
  id: string;
  name: string;
  type: number;
  typeLabel: string;
  parentId: string | null;
  position: number;
  topic: string | null;
  nsfw: boolean;
  rateLimitPerUser: number;
}

export interface GuildRole {
  id: string;
  name: string;
  color: number;
  colorHex: string;
  position: number;
  hoist: boolean;
  mentionable: boolean;
  managed: boolean;
  permissions: string;
  isEveryone: boolean;
}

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

export interface GuardSnapshot {
  status: GuardStatus;
  config: GuardConfig;
  warnings: GuardUserRecord[];
  events: GuardEvent[];
}

export interface GuardVerdict {
  targetsStrongBot: boolean;
  target?: 'strong_bot' | 'server' | 'developer' | 'none';
  isHostileOrNegative: boolean;
  confidence: number;
  reason: string;
  triggered: boolean;
}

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

export interface OversightSnapshot {
  config: OversightConfig;
  cases: ModCase[];
  modRecords: ModAbuseRecord[];
}

export interface OversightVerdict {
  verdict: 'justified' | 'needs_more_info' | 'mod_abuse';
  severity: 'none' | 'low' | 'medium' | 'high';
  confidence: number;
  explanation: string;
  punishmentRecommendation: 'none' | 'warn' | 'timeout_medium' | 'timeout_high_strip';
}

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

export interface HelpdeskSnapshot {
  model: string;
  config: HelpdeskConfig;
  usage: {
    date: string;
    queriesToday: number;
    dailyLimit: number;
    remainingToday: number;
    totalQueries: number;
  };
  logs: HelpdeskLogEntry[];
}

export interface HelpdeskPlan {
  confidence: number;
  summary: string;
  reply: string;
  actions: Array<{
    type: string;
    targetId?: string;
    secondaryId?: string;
    name?: string;
    text?: string;
    numberValue?: number;
    channelKind?: 'text' | 'voice';
    reason?: string;
  }>;
}

export interface DiscordAttachment {
  id: string;
  filename: string;
  url: string;
  contentType: string | null;
  size: number;
  width: number | null;
  height: number | null;
}

export interface DiscordEmbed {
  title: string | null;
  description: string | null;
  url: string | null;
  colorHex: string | null;
  type: string | null;
  thumbnailUrl: string | null;
  imageUrl: string | null;
  videoUrl: string | null;
  footerText: string | null;
  authorName: string | null;
}

export interface DiscordReaction {
  count: number;
  me: boolean;
  emojiId: string | null;
  emojiName: string;
  animated: boolean;
}

export interface DiscordMessage {
  id: string;
  channelId: string;
  content: string;
  timestamp: string;
  editedTimestamp: string | null;
  pinned: boolean;
  type: number;
  author: {
    id: string;
    username: string;
    globalName: string | null;
    avatarUrl: string | null;
    bot: boolean;
  };
  attachments: DiscordAttachment[];
  embeds: DiscordEmbed[];
  reactions: DiscordReaction[];
  referencedMessage: {
    id: string;
    content: string;
    authorName: string;
  } | null;
  mentions: Array<{ id: string; username: string; globalName: string | null }>;
}

export interface MemberSearchResult {
  id: string;
  username: string;
  globalName: string | null;
  nick: string | null;
  bot: boolean;
}

export interface GuildMemberDetail {
  id: string;
  username: string;
  globalName: string | null;
  nick: string | null;
  avatarUrl: string | null;
  bot: boolean;
  roles: string[];
  joinedAt: string | null;
  timeoutUntil: string | null;
  voiceMute: boolean;
  voiceDeaf: boolean;
}

export interface GuildBanEntry {
  reason: string | null;
  userId: string;
  username: string;
  globalName: string | null;
  avatarUrl: string | null;
  bot: boolean;
}

export interface ChannelOverwrite {
  id: string;
  type: 'role' | 'member';
  allow: string;
  deny: string;
}

export interface SendMessagePayload {
  content?: string;
  embedTitle?: string;
  embedDescription?: string;
  embedColor?: number;
  embedImageUrl?: string;
  replyToMessageId?: string;
  allowEveryone?: boolean;
  reactions?: string[];
  attachment?: {
    filename: string;
    contentType: string;
    dataBase64: string;
  };
}
