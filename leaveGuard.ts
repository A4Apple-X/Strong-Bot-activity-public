import type { OversightDeps } from './modOversight';

// Verified HTTP 200 image/gif ("Embed fail! Laugh at this Loser User")
export const LAUGH_AT_USER_GIF_URL =
  'https://gifdb.com/images/high/a-cartoon-character-with-the-words-embed-fail-laugh-at-this-loser-user-on-it-sfnq6wi6q38zzu9n.gif';

const CONFIRM_TTL_MS = 2 * 60_000; // 2 minutes to reply yes/no
const PROMPT_COOLDOWN_MS = 30_000; // 30s cooldown per user before re-prompting
const MAX_REPLY_LENGTH = 60;

interface PendingLeaveConfirmation {
  guildId: string;
  channelId: string;
  userId: string;
  promptMessageId: string | null;
  createdAt: number;
  expiresAt: number;
}

const pendingConfirmations = new Map<string, PendingLeaveConfirmation>();
const promptCooldowns = new Map<string, number>();

function normalizeText(raw: string): string {
  return raw
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[’‘`]/g, "'")
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function collapseRepeats(text: string): string {
  return text.replace(/([a-z])\1{2,}/g, '$1$1').replace(/([a-z])\1+$/g, '$1');
}

const EXTERNAL_CONTEXT_RE =
  /\b(minecraft|mc\s*server|roblox|terraria|gta|valorant|val\s*server|rust\s*server|fortnite|game\s*server|voice|vc|call|party|lobby|match|game|team|clan|group\s*chat|gc|stage)\b/i;

const NEGATION_OR_NON_SELF_RE =
  /\b(don'?t|do\s+not|not\s+(?:gonna|going\s+to|leaving|want(?:ing)?\s+to|gonna\s+quit|quitting)|never\s+(?:leaving|gonna\s+leave|going\s+to\s+leave|want\s+to\s+leave)|won'?t|wouldn'?t|would\s+not|jk|joking|kidding|if\s+i|why\s+would\s+i|imagine\s+leaving|(?:he|she|they|bro|dude)\s+wants?\s+to\s+leave|you\s+should\s+leave|tell\s+(?:him|her|them)\s+to\s+leave)\b/i;

const LEAVE_INTENT_PATTERNS: RegExp[] = [
  // First-person explicit intent to leave the server / guild / Yampire / this place
  /\b(?:i\s*'?m|im|i\s+am|imma|ima|i\s*'?ll|ill|i\s+will|i\s*'?d|id|i)\s+(?:actually\s+|really\s+|fr\s+|probably\s+|deadass\s+|just\s+|about\s+to\s+|bout(?:ta|\s+to)\s+|going\s+to\s+|gonna\s+|finna\s+|want(?:ing)?\s+to\s+|wanna\s+|might\s+|gotta\s+|have\s+to\s+)?(?:leave|leaving|quit|quitting)\s+(?:this|the|ur|your|yampire|yapocalypse)\s*(?:discord\s*)?(?:server|srv|srvr|guild|place|community)?\b/i,
  // Direct "i'm leaving yampire" / "wanna leave yampire" / "leave this server"
  /\b(?:i\s*'?m|im|i\s+am|imma|ima|i\s*'?ll|ill|i\s+will|i|gonna|wanna|want\s+to|going\s+to|about\s+to|boutta|finna|time\s+to)\s+(?:leave|leaving|quit|quitting)\s+(?:yampire|yapocalypse|here)\b/i,
  // Standalone "time to leave this server" / "gonna leave the server" / "wanna leave this server"
  /\b(?:gonna|wanna|want\s+to|going\s+to|about\s+to|boutta|finna|time\s+to|might|gotta|have\s+to)\s+(?:leave|quit)\s+(?:this|the)\s+(?:discord\s*)?(?:server|srv|srvr|guild|place)\b/i,
  // Explicit "i'm leaving" only when paired with "this server" / "the server" / "yampire" or exact "im leaving fr/bye"
  /\b(?:i\s*'?m|im|i\s+am)\s+leaving\b.*\b(?:server|guild|yampire|yapocalypse|this\s+place)\b/i,
];

export function detectLeaveIntent(rawText: string): boolean {
  const norm = normalizeText(rawText);
  if (norm.length < 6 || norm.length > 400) return false;
  if (norm.includes('?')) return false;
  if (EXTERNAL_CONTEXT_RE.test(norm)) return false;
  if (NEGATION_OR_NON_SELF_RE.test(norm)) return false;

  return LEAVE_INTENT_PATTERNS.some((re) => re.test(norm));
}

const NO_PATTERNS: RegExp[] = [
  /^(?:no|nah|naw|naur|nope|nop|n|neg|negative|nahh*|noo*|nopee*|wait|hold\s+on)$/i,
  /^(?:no|nah|naw|naur|nope|nop|neg|negative|nahh*|noo*|nopee*)\b/i,
  /\b(?:no|nah|naw|naur|nope|not\s+really|not\s+actually|don'?t|dont|do\s+not|never\s*mind|nvm|cancel|stop|hold\s+on|jk|joking|kidding|stay|staying|changed\s+my\s+mind|false\s+alarm|hell\s+no|fuck\s+no|absolutely\s+not|definitely\s+not|of\s+course\s+not|i'?m\s+good|im\s+good|maybe|idk|not\s+sure)\b/i,
];

const YES_PHRASES = new Set([
  'yes',
  'yeah',
  'yea',
  'yah',
  'ya',
  'ye',
  'y',
  'yep',
  'yup',
  'yuh',
  'yessir',
  'yessirski',
  'yes please',
  'yeah please',
  'yea please',
  'yep please',
  'yup please',
  'yes i am',
  'yeah i am',
  'yep i am',
  'yup i am',
  'yes im serious',
  'yeah im serious',
  'yes fr',
  'yeah fr',
  'yep fr',
  'yes deadass',
  'yeah deadass',
  'yes do it',
  'yeah do it',
  'yes kick me',
  'yeah kick me',
  'yep kick me',
  'yes leave',
  'yes really',
  'really yes',
  'sure',
  'sure do it',
  'ok',
  'okay',
  'k',
  'kk',
  'definitely',
  'absolutely',
  'totally',
  'certainly',
  'indeed',
  'affirmative',
  'confirmed',
  'confirm',
  '100%',
  '100',
  'fr',
  'frfr',
  'for real',
  'deadass',
  'seriously',
  'serious',
  'im serious',
  'i am serious',
  'do it',
  'kick me',
  'kick me now',
  'please kick me',
  'please do',
  'go ahead',
  'go for it',
  'bet',
  'mhm',
  'mhmm',
  'uh huh',
  'uhhuh',
  'please',
  'true',
  'i am',
  'im',
  'yeh',
  'yos',
  'yesh',
  'ys',
]);

export function classifyLeaveReply(rawText: string): 'yes' | 'no' | 'other' {
  const norm = normalizeText(rawText);
  if (!norm || norm.length > MAX_REPLY_LENGTH) return 'other';
  // Ignore questions like "yes?" or "really?"
  if (norm.includes('?')) return 'other';

  const stripped = norm
    .replace(/[!.,;:'"~*_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!stripped) return 'other';

  // Always check negation / cancel / hesitation first for safety
  if (NO_PATTERNS.some((re) => re.test(stripped))) {
    return 'no';
  }

  // Collapse exaggerated trailing/repeated letters ("yesssss" -> "yes", "yeahhhh" -> "yeah")
  const tokens = stripped.split(' ').map((t) => collapseRepeats(t));
  const collapsed = tokens.join(' ');

  if (YES_PHRASES.has(stripped) || YES_PHRASES.has(collapsed)) {
    return 'yes';
  }

  // Handle simple repeated single affirmative word + mild modifier (e.g. "yessss bro", "yeah tbh")
  if (
    /^(?:yes|yeah|yea|yah|yep|yup|yuh|yessir|sure|fr|frfr|deadass|definitely|absolutely|confirm(?:ed)?)\b(?:\s+(?:bro|bruh|man|dude|tbh|fr|frfr|ngl|please|pls|plz|now|rn|right\s+now|do\s+it|kick\s+me|go\s+ahead))?$/i.test(
      collapsed
    )
  ) {
    return 'yes';
  }

  return 'other';
}

async function sendTextReply(
  deps: OversightDeps,
  token: string,
  channelId: string,
  replyToMessageId: string,
  content: string
): Promise<string | null> {
  const res = await deps
    .discordApi(token, `/channels/${channelId}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        content,
        message_reference: { message_id: replyToMessageId, fail_if_not_exists: false },
        allowed_mentions: { replied_user: true, parse: [] },
      }),
    })
    .catch(() => null);
  return res?.ok && typeof res.data.id === 'string' ? res.data.id : null;
}

async function sendLaughGifEmbedReply(
  deps: OversightDeps,
  token: string,
  channelId: string,
  replyToMessageId: string,
  options: {
    content?: string;
    title: string;
    description: string;
    color: number;
  }
): Promise<string | null> {
  const body: Record<string, unknown> = {
    message_reference: { message_id: replyToMessageId, fail_if_not_exists: false },
    allowed_mentions: { replied_user: true, parse: [] },
    embeds: [
      {
        title: options.title,
        description: options.description,
        color: options.color,
        image: { url: LAUGH_AT_USER_GIF_URL },
        timestamp: new Date().toISOString(),
      },
    ],
  };
  if (options.content) body.content = options.content;

  const res = await deps
    .discordApi(token, `/channels/${channelId}/messages`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    .catch(() => null);
  return res?.ok && typeof res.data.id === 'string' ? res.data.id : null;
}

function cleanupExpired(now: number): void {
  for (const [key, entry] of pendingConfirmations.entries()) {
    if (now > entry.expiresAt) pendingConfirmations.delete(key);
  }
}

export async function handleLeaveMessage(
  deps: OversightDeps,
  token: string,
  msg: {
    id: string;
    guild_id?: string;
    channel_id: string;
    content?: string;
    author?: { id: string; username: string; global_name?: string | null; bot?: boolean };
  }
): Promise<boolean> {
  if (!msg.guild_id || !msg.author || msg.author.bot) return false;
  const content = (msg.content ?? '').trim();
  if (!content) return false;

  const now = Date.now();
  cleanupExpired(now);

  const key = `${msg.guild_id}:${msg.author.id}`;
  const pending = pendingConfirmations.get(key);
  const displayName = msg.author.global_name || msg.author.username;

  // Step 1: Check response to an active leave confirmation in the same channel
  if (pending && pending.channelId === msg.channel_id && now <= pending.expiresAt) {
    const verdict = classifyLeaveReply(content);

    if (verdict === 'yes') {
      pendingConfirmations.delete(key);

      const kickRes = await deps
        .discordApi(token, `/guilds/${msg.guild_id}/members/${msg.author.id}`, {
          method: 'DELETE',
          headers: {
            'X-Audit-Log-Reason': encodeURIComponent(
              'User confirmed they wanted to leave the server'
            ),
          },
        })
        .catch(() => ({ ok: false, status: 500, data: {} }));

      if (kickRes.ok) {
        await sendLaughGifEmbedReply(deps, token, msg.channel_id, msg.id, {
          title: 'Embed fail! Laugh at this user',
          description: `**${displayName}** confirmed they wanted to leave and got kicked from the server.`,
          color: 0xb91c1c,
        });
      } else {
        await sendLaughGifEmbedReply(deps, token, msg.channel_id, msg.id, {
          title: 'Embed fail! Laugh at this user',
          description: `Tried to kick you, **${displayName}**, but couldn't (higher role, server owner, or missing Kick Members permission). Guess you're stuck here.`,
          color: 0xd97706,
        });
      }
      return true;
    }

    if (verdict === 'no') {
      pendingConfirmations.delete(key);
      await sendLaughGifEmbedReply(deps, token, msg.channel_id, msg.id, {
        title: 'Embed fail! Laugh at this user',
        description: `All talk, no walk — **${displayName}** is staying right here after all.`,
        color: 0xd97706,
      });
      return true;
    }
  }

  // Step 2: Detect fresh mention of wanting to leave the server (zero AI)
  if (!detectLeaveIntent(content)) return false;

  const lastPromptAt = promptCooldowns.get(key) ?? 0;
  if (now - lastPromptAt < PROMPT_COOLDOWN_MS) return true;
  promptCooldowns.set(key, now);

  const promptMessageId = await sendTextReply(
    deps,
    token,
    msg.channel_id,
    msg.id,
    `Are you serious? Do you want to leave the server right now?\nReply **yes** and I'll kick you — or **no** to stay.`
  );

  pendingConfirmations.set(key, {
    guildId: msg.guild_id,
    channelId: msg.channel_id,
    userId: msg.author.id,
    promptMessageId,
    createdAt: now,
    expiresAt: now + CONFIRM_TTL_MS,
  });

  return true;
}

export function clearPendingLeaveForTest(guildId: string, userId: string): void {
  pendingConfirmations.delete(`${guildId}:${userId}`);
  promptCooldowns.delete(`${guildId}:${userId}`);
}
