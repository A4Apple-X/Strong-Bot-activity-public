import { GoogleGenAI } from '@google/genai';

const TRIBUNAL_MODEL = 'gemini-3.5-flash-lite';

let cachedAi: GoogleGenAI | null = null;
let cachedKey = '';

function getTribunalAi(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY?.trim() ?? '';
  if (!key) return null;
  if (!cachedAi || cachedKey !== key) {
    cachedAi = new GoogleGenAI({
      apiKey: key,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedKey = key;
  }
  return cachedAi;
}

export interface ChargeResponse {
  charge: string;
  code: string;
  channel: string;
  severity: 'MINOR' | 'MODERATE' | 'CRITICAL';
  timestamp: string;
}

export type TribunalVerdictType = 'PARDONED' | 'TIMEOUT (10M)' | 'PERMANENT BAN';

export interface JudgeResponse {
  verdict: TribunalVerdictType;
  complianceScore: number;
  statement: string;
}

const CHARGE_SCHEMA = {
  type: 'object',
  properties: {
    charge: {
      type: 'string',
      description:
        'A single strict, funny, hyper-specific Discord server rule violation accusation directed at the player (under 180 chars). Example: "Accused of posting unformatted code in #general at 03:14 AM."',
    },
    code: {
      type: 'string',
      description: 'Short bureaucratic statute code like "SEC-402" or "ORD-119".',
    },
    channel: {
      type: 'string',
      description: 'Discord channel where the alleged violation occurred, e.g. "#general", "#memes", "#voice-lobby".',
    },
    severity: {
      type: 'string',
      enum: ['MINOR', 'MODERATE', 'CRITICAL'],
    },
  },
  required: ['charge', 'code', 'channel', 'severity'],
} as const;

const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    verdict: {
      type: 'string',
      enum: ['PARDONED', 'TIMEOUT (10M)', 'PERMANENT BAN'],
    },
    complianceScore: {
      type: 'integer',
      description: 'Integer from 0 to 100 grading how convincing, respectful, or hilariously compliant the excuse is.',
    },
    statement: {
      type: 'string',
      description:
        'EXACTLY 2 crisp, stern, deadpan bureaucratic sentences from Strong Bot addressing the excuse directly. No markdown, no emojis.',
    },
  },
  required: ['verdict', 'complianceScore', 'statement'],
} as const;

function sanitizeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function randomClockStamp(): string {
  const hh = String(Math.floor(Math.random() * 24)).padStart(2, '0');
  const mm = String(Math.floor(Math.random() * 60)).padStart(2, '0');
  return `${hh}:${mm} UTC`;
}

export async function generateTribunalCharge(params: {
  playerName: string;
  round: number;
  previousCharges?: string[];
}): Promise<ChargeResponse> {
  const ai = getTribunalAi();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const playerName = sanitizeText(params.playerName, 40) || 'Defendant';
  const round = Math.min(Math.max(Number(params.round) || 1, 1), 3);
  const avoidList = Array.isArray(params.previousCharges)
    ? params.previousCharges.slice(-8).map((c) => sanitizeText(c, 120)).filter(Boolean)
    : [];

  const prompt = [
    `Defendant: ${playerName}`,
    `Tribunal Round: ${round} of 3`,
    avoidList.length ? `Do not repeat these prior charges: ${avoidList.join(' | ')}` : '',
    'Issue one fresh, darkly comedic, hyper-specific Discord server infraction citation against the defendant.',
  ]
    .filter(Boolean)
    .join('\n');

  const interaction = await ai.interactions.create({
    model: TRIBUNAL_MODEL,
    input: prompt,
    system_instruction: [
      'You are Strong Bot, an ultra-strict, cold, authoritative AI Discord server moderator.',
      'You speak in clipped, formal, intimidating bureaucratic language.',
      'Generate absurdly specific, funny Discord server rule violations (e.g., unformatted code at 03:14 AM, unauthorized skull emoji deployment, replying "k" to a 4-paragraph announcement, hot-miking a mechanical keyboard, posting a blurry meme in #art).',
      'Keep the charge to one sharp sentence under 180 characters. Vary the channel, time, and violation type every time.',
      'Never reference real-world violence, hate speech, or self-harm.',
    ].join(' '),
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: CHARGE_SCHEMA,
    },
    store: false,
  });

  const rawText = (interaction.output_text ?? '').trim();
  const parsed = JSON.parse(rawText) as Partial<ChargeResponse>;

  const severity: ChargeResponse['severity'] =
    parsed.severity === 'CRITICAL' || parsed.severity === 'MODERATE' ? parsed.severity : 'MINOR';

  return {
    charge:
      sanitizeText(parsed.charge, 220) ||
      `Accused of unauthorized silence in #general at ${randomClockStamp()}.`,
    code: sanitizeText(parsed.code, 16).toUpperCase() || `SEC-${100 + round * 73}`,
    channel: sanitizeText(parsed.channel, 32) || '#general',
    severity,
    timestamp: randomClockStamp(),
  };
}

export async function judgeTribunalDefense(params: {
  playerName: string;
  charge: string;
  defense: string;
  round: number;
}): Promise<JudgeResponse> {
  const ai = getTribunalAi();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const playerName = sanitizeText(params.playerName, 40) || 'Defendant';
  const charge = sanitizeText(params.charge, 260);
  const defense = sanitizeText(params.defense, 600);
  const round = Math.min(Math.max(Number(params.round) || 1, 1), 3);

  const submittedDefense = defense.length > 0 ? defense : '[NO STATEMENT SUBMITTED — TIMER EXPIRED]';

  const prompt = [
    `Defendant: ${playerName}`,
    `Round: ${round} of 3`,
    `Charge: ${charge}`,
    `Defendant Appeal: "${submittedDefense}"`,
    'Render your verdict, integer complianceScore (0-100), and exactly 2 stern deadpan sentences directly addressing their excuse.',
  ].join('\n');

  const interaction = await ai.interactions.create({
    model: TRIBUNAL_MODEL,
    input: prompt,
    system_instruction: [
      'You are Strong Bot, an ultra-strict, cold, authoritative AI Discord server moderator presiding over The Tribunal.',
      'Speak in clipped, formal, intimidating bureaucratic language (e.g., "CITATION ISSUED.", "INSUFFICIENT JUSTIFICATION.", "ORDER IN THE CHANNEL.").',
      'Judge the player\'s excuse honestly and hilariously:',
      '- Empty/expired timer or lazy excuses ("idk", "lol") score 0-25 and get PERMANENT BAN.',
      '- Weak, deflective, or sarcastic excuses score 26-64 and usually get TIMEOUT (10M) (or PERMANENT BAN if brazenly defiant).',
      '- Clever, formal, remorseful, or hilariously bureaucratic excuses score 65-100 and earn PARDONED.',
      'Make statement EXACTLY 2 crisp, deadpan sentences referencing concrete details from the defendant\'s excuse. No emojis, no markdown.',
      'Keep complianceScore consistent with verdict: PARDONED (65-100), TIMEOUT (10M) (30-64), PERMANENT BAN (0-35).',
    ].join(' '),
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: JUDGE_SCHEMA,
    },
    store: false,
  });

  const rawText = (interaction.output_text ?? '').trim();
  const parsed = JSON.parse(rawText) as Partial<JudgeResponse>;

  const rawScore = Number(parsed.complianceScore);
  const complianceScore = Number.isFinite(rawScore)
    ? Math.min(Math.max(Math.round(rawScore), 0), 100)
    : defense.length === 0
      ? 0
      : 42;

  let verdict: TribunalVerdictType = 'TIMEOUT (10M)';
  if (
    parsed.verdict === 'PARDONED' ||
    parsed.verdict === 'TIMEOUT (10M)' ||
    parsed.verdict === 'PERMANENT BAN'
  ) {
    verdict = parsed.verdict;
  } else if (complianceScore >= 65) {
    verdict = 'PARDONED';
  } else if (complianceScore <= 30) {
    verdict = 'PERMANENT BAN';
  }

  const statement =
    sanitizeText(parsed.statement, 480) ||
    'INSUFFICIENT JUSTIFICATION. Your appeal has been logged and disregarded.';

  return {
    verdict,
    complianceScore,
    statement,
  };
}
