import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Plus,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { initializeDiscordActivity, type ActivityProfile } from '../lib/discordActivity';
import { playChargeIssued, playTick, playVerdict } from '../lib/tribunalAudio';
import { StrongBotVisor } from './StrongBotVisor';

const TOTAL_ROUNDS = 3;
const DEFENSE_SECONDS = 30;
const MAX_PLAYERS = 6;

type Phase = 'LOBBY' | 'CHARGING' | 'DEFENSE' | 'JUDGING' | 'VERDICT' | 'REPORT';
type VerdictType = 'PARDONED' | 'TIMEOUT (10M)' | 'PERMANENT BAN';

interface ChargeData {
  charge: string;
  code: string;
  channel: string;
  severity: 'MINOR' | 'MODERATE' | 'CRITICAL';
  timestamp: string;
}

interface JudgeData {
  verdict: VerdictType;
  complianceScore: number;
  statement: string;
}

interface RoundRecord {
  round: number;
  playerId: string;
  playerName: string;
  charge: ChargeData;
  defense: string;
  timedOut: boolean;
  verdict: JudgeData;
}

interface Player {
  id: string;
  name: string;
  username?: string;
  avatarUrl?: string | null;
}

function PlayerAvatar({ name, avatarUrl, size = 'sm' }: { name: string; avatarUrl?: string | null; size?: 'sm' | 'xs' }) {
  const [failed, setFailed] = useState(false);
  const cls = size === 'xs' ? 'h-5 w-5 text-[9px]' : 'h-7 w-7 text-[11px]';
  if (avatarUrl && !failed) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${cls} shrink-0 border border-[#2A303C] object-cover`}
      />
    );
  }
  return (
    <span
      className={`${cls} inline-flex shrink-0 items-center justify-center border border-[#2A303C] bg-[#0B0D10] font-mono font-semibold uppercase text-[#94A3B8]`}
      aria-hidden="true"
    >
      {(name || '?').slice(0, 1)}
    </span>
  );
}

interface TribunalAppProps {
  onOpenAdmin?: () => void;
}

function verdictPalette(verdict: VerdictType) {
  if (verdict === 'PARDONED') {
    return {
      tone: 'emerald' as const,
      text: 'text-[#10B981]',
      border: 'border-[#10B981]',
      bg: 'bg-[#10B981]/10',
      label: 'PARDONED',
    };
  }
  if (verdict === 'TIMEOUT (10M)') {
    return {
      tone: 'amber' as const,
      text: 'text-[#F59E0B]',
      border: 'border-[#F59E0B]',
      bg: 'bg-[#F59E0B]/10',
      label: 'TIMEOUT (10M)',
    };
  }
  return {
    tone: 'crimson' as const,
    text: 'text-[#EF4444]',
    border: 'border-[#EF4444]',
    bg: 'bg-[#EF4444]/10',
    label: 'PERMANENT BAN',
  };
}

function severityColor(severity: ChargeData['severity']) {
  if (severity === 'CRITICAL') return 'text-[#EF4444]';
  if (severity === 'MODERATE') return 'text-[#F59E0B]';
  return 'text-[#94A3B8]';
}

export function TribunalApp({ onOpenAdmin }: TribunalAppProps) {
  const [activityMode, setActivityMode] = useState<'initializing' | 'discord' | 'browser'>(
    'initializing'
  );
  const [authUser, setAuthUser] = useState<ActivityProfile | null>(null);
  const [joinedGuild, setJoinedGuild] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [players, setPlayers] = useState<Player[]>([
    { id: 'p-1', name: 'Defendant 1' },
  ]);
  const [newPlayerName, setNewPlayerName] = useState('');

  const [phase, setPhase] = useState<Phase>('LOBBY');
  const [currentRound, setCurrentRound] = useState(1);
  const [currentPlayerIdx, setCurrentPlayerIdx] = useState(0);

  const [activeCharge, setActiveCharge] = useState<ChargeData | null>(null);
  const [defenseInput, setDefenseInput] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(DEFENSE_SECONDS);
  const [activeVerdict, setActiveVerdict] = useState<JudgeData | null>(null);
  const [activeTimedOut, setActiveTimedOut] = useState(false);

  const [history, setHistory] = useState<RoundRecord[]>([]);
  const [apiError, setApiError] = useState<string | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);

  const defenseRef = useRef(defenseInput);
  defenseRef.current = defenseInput;
  const submittingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Initialize Discord Activity SDK + OAuth2 authorize/authenticate safely
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await initializeDiscordActivity();
      if (cancelled) return;
      setActivityMode(result.mode);
      setAuthUser(result.authUser);
      setJoinedGuild(result.joinedGuild);
      if (result.participants.length > 0) {
        setPlayers(
          result.participants.slice(0, MAX_PLAYERS).map((p) => ({
            id: p.id,
            name: p.global_name || p.username,
            username: p.username,
            avatarUrl: p.avatarUrl,
          }))
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const activePlayer = players[currentPlayerIdx] ?? players[0] ?? null;

  const standings = useMemo(() => {
    const map = new Map<
      string,
      {
        player: Player;
        totalScore: number;
        roundsPlayed: number;
        pardons: number;
        timeouts: number;
        bans: number;
        records: RoundRecord[];
      }
    >();
    for (const p of players) {
      map.set(p.id, {
        player: p,
        totalScore: 0,
        roundsPlayed: 0,
        pardons: 0,
        timeouts: 0,
        bans: 0,
        records: [],
      });
    }
    for (const rec of history) {
      const entry = map.get(rec.playerId);
      if (!entry) continue;
      entry.totalScore += rec.verdict.complianceScore;
      entry.roundsPlayed += 1;
      entry.records.push(rec);
      if (rec.verdict.verdict === 'PARDONED') entry.pardons += 1;
      else if (rec.verdict.verdict === 'TIMEOUT (10M)') entry.timeouts += 1;
      else entry.bans += 1;
    }
    return [...map.values()].sort((a, b) => {
      if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
      return b.pardons - a.pardons;
    });
  }, [players, history]);

  const fetchCharge = useCallback(
    async (player: Player, round: number, pastRecords: RoundRecord[]) => {
      setPhase('CHARGING');
      setApiError(null);
      setActiveCharge(null);
      setActiveVerdict(null);
      setDefenseInput('');
      setActiveTimedOut(false);
      submittingRef.current = false;

      try {
        const res = await fetch('/api/charge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            playerName: player.name,
            round,
            previousCharges: pastRecords.map((r) => r.charge.charge),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as Partial<ChargeData> & { error?: string };
        if (!res.ok || !data.charge) {
          throw new Error(data.error || `Citation request failed (HTTP ${res.status})`);
        }
        setActiveCharge({
          charge: data.charge,
          code: data.code || `SEC-${100 + round * 37}`,
          channel: data.channel || '#general',
          severity:
            data.severity === 'CRITICAL' || data.severity === 'MODERATE' ? data.severity : 'MINOR',
          timestamp: data.timestamp || '00:00 UTC',
        });
        setSecondsLeft(DEFENSE_SECONDS);
        setPhase('DEFENSE');
        if (soundEnabled) playChargeIssued();
      } catch (err) {
        setApiError(err instanceof Error ? err.message : 'Unable to issue citation.');
      }
    },
    [soundEnabled]
  );

  const submitDefense = useCallback(
    async (timedOut = false) => {
      if (submittingRef.current || !activePlayer || !activeCharge) return;
      submittingRef.current = true;
      const submittedText = defenseRef.current.trim();
      setActiveTimedOut(timedOut);
      setPhase('JUDGING');
      setApiError(null);

      try {
        const res = await fetch('/api/judge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            playerName: activePlayer.name,
            charge: activeCharge.charge,
            defense: submittedText,
            round: currentRound,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as Partial<JudgeData> & { error?: string };
        if (!res.ok || !data.verdict) {
          throw new Error(data.error || `Verdict request failed (HTTP ${res.status})`);
        }
        const judged: JudgeData = {
          verdict: data.verdict,
          complianceScore:
            typeof data.complianceScore === 'number'
              ? Math.min(Math.max(Math.round(data.complianceScore), 0), 100)
              : 0,
          statement:
            data.statement ||
            'INSUFFICIENT JUSTIFICATION. Your appeal has been entered into permanent record.',
        };
        const record: RoundRecord = {
          round: currentRound,
          playerId: activePlayer.id,
          playerName: activePlayer.name,
          charge: activeCharge,
          defense: submittedText,
          timedOut,
          verdict: judged,
        };
        setActiveVerdict(judged);
        setHistory((prev) => [...prev, record]);
        setPhase('VERDICT');
        if (soundEnabled) playVerdict(judged.verdict);
      } catch (err) {
        submittingRef.current = false;
        setApiError(err instanceof Error ? err.message : 'Unable to render verdict.');
        setPhase('DEFENSE');
      }
    },
    [activeCharge, activePlayer, currentRound, soundEnabled]
  );

  // Auto-focus textarea when defense phase begins
  useEffect(() => {
    if (phase === 'DEFENSE') {
      const t = window.setTimeout(() => textareaRef.current?.focus(), 60);
      return () => window.clearTimeout(t);
    }
  }, [phase]);

  // 30-second defense countdown timer
  useEffect(() => {
    if (phase !== 'DEFENSE') return;
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => {
        const next = prev - 1;
        if (next <= 0) {
          window.clearInterval(id);
          void submitDefense(true);
          return 0;
        }
        if (next <= 10 && soundEnabled) playTick(next <= 5);
        return next;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [phase, submitDefense, soundEnabled]);

  const handleAddPlayer = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newPlayerName.trim().slice(0, 28);
    if (!clean || players.length >= MAX_PLAYERS) return;
    setPlayers((prev) => [
      ...prev,
      { id: `p-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: clean },
    ]);
    setNewPlayerName('');
  };

  const handleRemovePlayer = (id: string) => {
    setPlayers((prev) => (prev.length <= 1 ? prev : prev.filter((p) => p.id !== id)));
  };

  const handleStartTribunal = () => {
    if (players.length === 0) return;
    setHistory([]);
    setCurrentRound(1);
    setCurrentPlayerIdx(0);
    setCopiedSummary(false);
    void fetchCharge(players[0], 1, []);
  };

  const handleAdvance = () => {
    const isLastPlayer = currentPlayerIdx >= players.length - 1;
    const isLastRound = currentRound >= TOTAL_ROUNDS;

    if (isLastPlayer && isLastRound) {
      setPhase('REPORT');
      return;
    }

    const nextRound = isLastPlayer ? currentRound + 1 : currentRound;
    const nextIdx = isLastPlayer ? 0 : currentPlayerIdx + 1;
    setCurrentRound(nextRound);
    setCurrentPlayerIdx(nextIdx);
    void fetchCharge(players[nextIdx], nextRound, history);
  };

  const matchSummaryText = useMemo(() => {
    const lines = [
      'STRONG BOT: TRIBUNAL — SERVER AUDIT REPORT',
      `Rounds: ${TOTAL_ROUNDS} | Defendants: ${players.length}`,
      '----------------------------------------',
    ];
    standings.forEach((s, idx) => {
      const avg = s.roundsPlayed > 0 ? Math.round(s.totalScore / s.roundsPlayed) : 0;
      lines.push(
        `#${idx + 1} ${s.player.name} — Total: ${s.totalScore} (Avg ${avg}/100) | P:${s.pardons} T:${s.timeouts} B:${s.bans}`
      );
    });
    if (history.length > 0) {
      lines.push('', 'CASE DOCKET:');
      for (const r of history) {
        lines.push(
          `[R${r.round}] ${r.playerName} (${r.charge.code}): ${r.verdict.verdict} (${r.verdict.complianceScore}/100) — ${r.charge.charge}`
        );
      }
    }
    return lines.join('\n');
  }, [history, players.length, standings]);

  const handleCopySummary = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(matchSummaryText);
      } else {
        throw new Error('Clipboard unavailable');
      }
    } catch {
      const ta = document.createElement('textarea');
      ta.value = matchSummaryText;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedSummary(true);
    window.setTimeout(() => setCopiedSummary(false), 2400);
  };

  const isLastTurn = currentPlayerIdx >= players.length - 1 && currentRound >= TOTAL_ROUNDS;
  const activePalette = activeVerdict ? verdictPalette(activeVerdict.verdict) : null;
  const timerTone =
    secondsLeft <= 5 ? 'text-[#EF4444]' : secondsLeft <= 10 ? 'text-[#F59E0B]' : 'text-[#F1F3F7]';
  const timerBarColor =
    secondsLeft <= 5 ? 'bg-[#EF4444]' : secondsLeft <= 10 ? 'bg-[#F59E0B]' : 'bg-[#10B981]';
  const timerPct = Math.max(0, Math.min(100, (secondsLeft / DEFENSE_SECONDS) * 100));

  const visorTone =
    phase === 'VERDICT' && activePalette ? activePalette.tone : 'crimson';
  const visorPulsing = phase === 'CHARGING' || phase === 'JUDGING';

  return (
    <div className="min-h-screen bg-[#0B0D10] text-[#F1F3F7]">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b border-[#2A303C] bg-[#0B0D10]/95 px-4 backdrop-blur-sm sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-3">
          <span className="font-display text-xl font-bold tracking-wider text-[#F1F3F7] whitespace-nowrap shrink-0">
            STRONG BOT: TRIBUNAL
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {authUser && (
            <div className="hidden md:flex items-center gap-2 pr-2 border-r border-[#2A303C]">
              <PlayerAvatar
                name={authUser.global_name || authUser.username}
                avatarUrl={authUser.avatarUrl}
                size="xs"
              />
              <span className="max-w-[130px] truncate font-mono text-[11px] text-[#CBD5E1]">
                {authUser.global_name || authUser.username}
              </span>
            </div>
          )}

          <span
            className={`hidden sm:inline-block font-mono text-[11px] font-medium tracking-wider uppercase whitespace-nowrap ${
              joinedGuild ? 'text-[#10B981]' : 'text-[#94A3B8]'
            }`}
            title={
              joinedGuild
                ? 'Authorized and enlisted in target Discord server'
                : activityMode === 'discord'
                  ? 'Connected via Discord Activity'
                  : 'Standalone Browser Mode'
            }
          >
            {joinedGuild
              ? 'ENLISTED IN SERVER'
              : activityMode === 'initializing'
                ? 'INITIALIZING'
                : 'VISITOR'}
          </span>

          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            aria-label={soundEnabled ? 'Mute sound effects' : 'Enable sound effects'}
            className="flex h-8 w-8 items-center justify-center border border-[#2A303C] bg-[#161A20] text-[#94A3B8] transition-colors hover:border-[#475569] hover:text-[#F1F3F7]"
          >
            {soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </button>

          {onOpenAdmin && (
            <button
              type="button"
              onClick={onOpenAdmin}
              className="border border-[#2A303C] bg-[#161A20] px-3 py-1.5 font-mono text-[11px] font-medium uppercase tracking-wider text-[#94A3B8] transition-colors hover:border-[#475569] hover:text-[#F1F3F7] whitespace-nowrap shrink-0"
            >
              Admin
            </button>
          )}
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-[1220px] px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        {/* Mobile runtime mode line */}
        <p
          className={`mb-4 font-mono text-[11px] uppercase tracking-wider sm:hidden ${
            joinedGuild ? 'text-[#10B981]' : 'text-[#94A3B8]'
          }`}
        >
          {joinedGuild ? 'ENLISTED IN SERVER' : 'VISITOR'}
        </p>

        {/* LOBBY */}
        {phase === 'LOBBY' && (
          <div className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr] lg:items-stretch">
            {/* Hero Panel */}
            <section className="flex flex-col justify-between border border-[#2A303C] bg-[#161A20] p-6 sm:p-8">
              <div>
                <div className="flex items-center gap-5">
                  <StrongBotVisor tone="crimson" size="lg" />
                  <div>
                    <p className="font-mono text-xs uppercase tracking-[0.2em] text-[#EF4444]">
                      Order in the Channel
                    </p>
                    <h1 className="mt-1 font-display text-4xl font-bold leading-none tracking-wide text-[#F1F3F7] sm:text-5xl">
                      The Tribunal
                    </h1>
                  </div>
                </div>

                <p className="mt-6 max-w-xl text-sm leading-relaxed text-[#CBD5E1]">
                  Strong Bot has audited the server logs and identified infractions requiring
                  immediate testimony. Each defendant faces{' '}
                  <strong className="font-semibold text-[#F1F3F7]">3 rounds</strong> of hyper-specific
                  charges with <strong className="font-semibold text-[#F1F3F7]">30 seconds</strong>{' '}
                  to submit a formal appeal.
                </p>

                <div className="mt-6 grid gap-3 border-t border-[#2A303C] pt-5 sm:grid-cols-3">
                  <div>
                    <p className="font-mono text-[11px] uppercase tracking-wider text-[#10B981]">
                      Pardoned
                    </p>
                    <p className="mt-1 text-xs text-[#94A3B8]">
                      Score 65–100 · Respectful or convincing defense
                    </p>
                  </div>
                  <div>
                    <p className="font-mono text-[11px] uppercase tracking-wider text-[#F59E0B]">
                      Timeout (10M)
                    </p>
                    <p className="mt-1 text-xs text-[#94A3B8]">
                      Score 30–64 · Weak or evasive justification
                    </p>
                  </div>
                  <div>
                    <p className="font-mono text-[11px] uppercase tracking-wider text-[#EF4444]">
                      Permanent Ban
                    </p>
                    <p className="mt-1 text-xs text-[#94A3B8]">
                      Score 0–35 · Silence, defiance, or expired timer
                    </p>
                  </div>
                </div>
              </div>

              <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-[#2A303C] pt-5">
                <p className="font-mono text-xs text-[#94A3B8] tabular-nums">
                  {players.length} / {MAX_PLAYERS} defendants · {TOTAL_ROUNDS} rounds
                </p>
                <button
                  type="button"
                  onClick={handleStartTribunal}
                  disabled={players.length === 0}
                  className="border border-[#EF4444] bg-[#EF4444] px-6 py-2.5 font-mono text-xs font-semibold uppercase tracking-[0.14em] text-white transition-colors hover:bg-[#DC2626] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  Start Tribunal
                </button>
              </div>
            </section>

            {/* Roster Panel */}
            <section className="flex flex-col border border-[#2A303C] bg-[#161A20] p-6">
              <div className="flex items-center justify-between border-b border-[#2A303C] pb-3">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-[#94A3B8]" />
                  <h2 className="font-display text-xl font-semibold tracking-wide text-[#F1F3F7]">
                    Defendant Roster
                  </h2>
                </div>
                <span className="font-mono text-xs text-[#94A3B8] tabular-nums">
                  {players.length}/{MAX_PLAYERS}
                </span>
              </div>

              <form onSubmit={handleAddPlayer} className="mt-4 flex gap-2">
                <input
                  type="text"
                  value={newPlayerName}
                  onChange={(e) => setNewPlayerName(e.target.value)}
                  maxLength={28}
                  placeholder="Enter player name"
                  disabled={players.length >= MAX_PLAYERS}
                  className="min-w-0 flex-1 border border-[#2A303C] bg-[#0B0D10] px-3 py-2 text-sm text-[#F1F3F7] placeholder-[#64748B] focus:border-[#EF4444] focus:outline-none disabled:opacity-50"
                />
                <button
                  type="submit"
                  disabled={!newPlayerName.trim() || players.length >= MAX_PLAYERS}
                  className="inline-flex items-center gap-1.5 border border-[#2A303C] bg-[#0B0D10] px-3.5 py-2 font-mono text-xs uppercase tracking-wider text-[#F1F3F7] transition-colors hover:border-[#EF4444] hover:text-[#EF4444] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </button>
              </form>

              <ul className="mt-4 flex-1 divide-y divide-[#2A303C] border-t border-b border-[#2A303C]">
                {players.map((p, idx) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className="font-mono text-xs text-[#64748B] tabular-nums">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <PlayerAvatar name={p.name} avatarUrl={p.avatarUrl} size="sm" />
                      <div className="min-w-0 flex-1">
                        <input
                          type="text"
                          value={p.name}
                          maxLength={28}
                          aria-label={`Player ${idx + 1} name`}
                          onChange={(e) => {
                            const val = e.target.value;
                            setPlayers((prev) =>
                              prev.map((item) => (item.id === p.id ? { ...item, name: val } : item))
                            );
                          }}
                          className="w-full min-w-0 bg-transparent text-sm font-medium text-[#F1F3F7] focus:outline-none focus:underline"
                        />
                        {p.username && (
                          <p className="truncate font-mono text-[10px] text-[#64748B]">
                            @{p.username}
                          </p>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemovePlayer(p.id)}
                      disabled={players.length <= 1}
                      aria-label={`Remove ${p.name}`}
                      className="p-1 text-[#64748B] transition-colors hover:text-[#EF4444] disabled:opacity-25"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>

              <p className="mt-3 text-xs text-[#64748B]">
                Pass-and-play or Discord Activity ready. Click any name above to rename.
              </p>
            </section>
          </div>
        )}

        {/* ACTIVE GAMEPLAY (CHARGING / DEFENSE / JUDGING / VERDICT) */}
        {phase !== 'LOBBY' && phase !== 'REPORT' && activePlayer && (
          <div className="grid gap-6 lg:grid-cols-[1fr_290px]">
            {/* Primary Courtroom Console */}
            <section className="flex flex-col border border-[#2A303C] bg-[#161A20]">
              {/* Status Strip */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2A303C] bg-[#0F1217] px-5 py-3">
                <div className="flex items-center gap-3 font-mono text-xs uppercase tracking-wider">
                  <span className="text-[#EF4444] tabular-nums">
                    Round {currentRound}/{TOTAL_ROUNDS}
                  </span>
                  <span className="text-[#334155]">·</span>
                  <span className="text-[#F1F3F7] truncate max-w-[240px]">
                    Defendant: {activePlayer.name}
                  </span>
                </div>
                <span className="font-mono text-[11px] uppercase tracking-wider text-[#94A3B8] tabular-nums">
                  Turn {currentPlayerIdx + 1}/{players.length}
                </span>
              </div>

              {/* Visor Banner */}
              <div className="flex flex-col items-center gap-3 border-b border-[#2A303C] px-6 py-5 text-center sm:flex-row sm:text-left">
                <StrongBotVisor tone={visorTone} pulsing={visorPulsing} size="md" />
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#94A3B8]">
                    {phase === 'CHARGING' && 'Scanning Server Logs'}
                    {phase === 'DEFENSE' && 'Citation Issued — Testimony Required'}
                    {phase === 'JUDGING' && 'Evaluating Defense Compliance'}
                    {phase === 'VERDICT' && 'Verdict Entered Into Permanent Record'}
                  </p>
                  <p className="mt-1 font-display text-2xl font-bold tracking-wide text-[#F1F3F7]">
                    {phase === 'CHARGING' && `Preparing charges for ${activePlayer.name}`}
                    {phase === 'DEFENSE' && `${activePlayer.name}, state your appeal`}
                    {phase === 'JUDGING' && 'Strong Bot is deliberating'}
                    {phase === 'VERDICT' && activeVerdict && (
                      <span className={activePalette?.text}>{activeVerdict.verdict}</span>
                    )}
                  </p>
                </div>

                {phase === 'DEFENSE' && (
                  <div className="shrink-0 text-center sm:text-right">
                    <p className="font-mono text-[10px] uppercase tracking-widest text-[#94A3B8]">
                      Time Remaining
                    </p>
                    <p className={`font-mono text-4xl font-bold tabular-nums leading-none ${timerTone}`}>
                      {String(secondsLeft).padStart(2, '0')}s
                    </p>
                  </div>
                )}

                {phase === 'VERDICT' && activeVerdict && (
                  <div className="shrink-0 text-center sm:text-right">
                    <p className="font-mono text-[10px] uppercase tracking-widest text-[#94A3B8]">
                      Compliance
                    </p>
                    <p className={`font-mono text-4xl font-bold tabular-nums leading-none ${activePalette?.text}`}>
                      {activeVerdict.complianceScore}
                    </p>
                  </div>
                )}
              </div>

              {/* Countdown Bar */}
              {phase === 'DEFENSE' && (
                <div className="h-1 w-full bg-[#0B0D10]">
                  <div
                    className={`h-full transition-[width] duration-1000 linear ${timerBarColor}`}
                    style={{ width: `${timerPct}%` }}
                  />
                </div>
              )}

              {/* Body */}
              <div className="flex-1 p-6">
                {apiError && (
                  <div className="mb-5 flex flex-wrap items-center justify-between gap-3 border border-[#EF4444]/60 bg-[#EF4444]/10 p-4 text-xs text-[#FCA5A5]">
                    <div className="flex items-center gap-2">
                      <ShieldAlert className="h-4 w-4 shrink-0" />
                      <span>{apiError}</span>
                    </div>
                    {phase === 'CHARGING' && (
                      <button
                        type="button"
                        onClick={() => void fetchCharge(activePlayer, currentRound, history)}
                        className="border border-[#EF4444] px-3 py-1 font-mono text-[11px] uppercase tracking-wider text-[#F1F3F7] hover:bg-[#EF4444]/20"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                )}

                {phase === 'CHARGING' && !apiError && (
                  <div className="space-y-3 py-8 text-center">
                    <p className="font-mono text-xs uppercase tracking-[0.18em] text-[#EF4444]">
                      Pulling Audit Evidence
                    </p>
                    <div className="mx-auto h-px w-48 bg-[#2A303C]" />
                    <p className="text-sm text-[#94A3B8]">
                      Compiling official infraction report for {activePlayer.name}.
                    </p>
                  </div>
                )}

                {(phase === 'DEFENSE' || phase === 'JUDGING' || phase === 'VERDICT') && activeCharge && (
                  <div className="space-y-5">
                    {/* The Charge */}
                    <div className="border border-[#2A303C] bg-[#0B0D10] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] uppercase tracking-wider text-[#94A3B8]">
                        <span>
                          {activeCharge.code} · {activeCharge.channel} · {activeCharge.timestamp}
                        </span>
                        <span className={severityColor(activeCharge.severity)}>
                          {activeCharge.severity}
                        </span>
                      </div>
                      <p className="mt-2.5 text-base font-medium leading-snug text-[#F1F3F7]">
                        {activeCharge.charge}
                      </p>
                    </div>

                    {/* Defense Input */}
                    {phase === 'DEFENSE' && (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between">
                          <label
                            htmlFor="defense-input"
                            className="font-mono text-[11px] uppercase tracking-wider text-[#94A3B8]"
                          >
                            Formal Defense Statement
                          </label>
                          <span className="font-mono text-[11px] text-[#64748B] tabular-nums">
                            {defenseInput.length}/500
                          </span>
                        </div>
                        <textarea
                          ref={textareaRef}
                          id="defense-input"
                          rows={4}
                          maxLength={500}
                          value={defenseInput}
                          onChange={(e) => setDefenseInput(e.target.value)}
                          onKeyDown={(e) => {
                            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                              e.preventDefault();
                              void submitDefense(false);
                            }
                          }}
                          placeholder="State your justification immediately. Silence will be interpreted as guilt."
                          className="w-full resize-none border border-[#2A303C] bg-[#0B0D10] p-3.5 text-sm leading-relaxed text-[#F1F3F7] placeholder-[#64748B] focus:border-[#EF4444] focus:outline-none"
                        />
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <span className="font-mono text-[11px] text-[#64748B]">
                            Ctrl+Enter to submit · Auto-submits at 00s
                          </span>
                          <button
                            type="button"
                            onClick={() => void submitDefense(false)}
                            className="border border-[#EF4444] bg-[#EF4444] px-5 py-2 font-mono text-xs font-semibold uppercase tracking-[0.14em] text-white transition-colors hover:bg-[#DC2626] whitespace-nowrap shrink-0"
                          >
                            Submit Defense
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Judging State */}
                    {phase === 'JUDGING' && (
                      <div className="space-y-3 border border-[#2A303C] bg-[#0F1217] p-4">
                        <p className="font-mono text-[11px] uppercase tracking-wider text-[#94A3B8]">
                          Submitted Testimony {activeTimedOut ? '(Timer Expired)' : ''}
                        </p>
                        <p className="text-sm italic text-[#CBD5E1]">
                          {defenseInput.trim()
                            ? `"${defenseInput.trim()}"`
                            : '[No testimony submitted]'}
                        </p>
                        <p className="pt-2 font-mono text-xs uppercase tracking-[0.18em] text-[#EF4444]">
                          Cross-referencing excuse against server bylaws...
                        </p>
                      </div>
                    )}

                    {/* Verdict Display */}
                    {phase === 'VERDICT' && activeVerdict && activePalette && (
                      <div className="space-y-4">
                        <div className="border border-[#2A303C] bg-[#0F1217] p-4">
                          <p className="font-mono text-[11px] uppercase tracking-wider text-[#64748B]">
                            Testimony on Record {activeTimedOut ? '(Timer Expired)' : ''}
                          </p>
                          <p className="mt-1.5 text-sm text-[#CBD5E1]">
                            {defenseInput.trim()
                              ? `"${defenseInput.trim()}"`
                              : '[No statement submitted before deadline]'}
                          </p>
                        </div>

                        <div className={`border ${activePalette.border} ${activePalette.bg} p-5`}>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span
                              className={`font-display text-3xl font-bold tracking-wider ${activePalette.text}`}
                            >
                              {activePalette.label}
                            </span>
                            <span className="font-mono text-xs uppercase tracking-wider text-[#CBD5E1] tabular-nums">
                              Compliance Score: {activeVerdict.complianceScore} / 100
                            </span>
                          </div>
                          <p className="mt-3 text-sm leading-relaxed text-[#F1F3F7]">
                            {activeVerdict.statement}
                          </p>
                        </div>

                        <div className="flex justify-end pt-1">
                          <button
                            type="button"
                            onClick={handleAdvance}
                            className="border border-[#F1F3F7] bg-[#F1F3F7] px-6 py-2.5 font-mono text-xs font-semibold uppercase tracking-[0.14em] text-[#0B0D10] transition-colors hover:bg-[#CBD5E1] whitespace-nowrap shrink-0"
                          >
                            {isLastTurn
                              ? 'View Audit Report'
                              : currentPlayerIdx >= players.length - 1
                                ? `Start Round ${currentRound + 1}`
                                : 'Next Defendant'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>

            {/* Live Standings Sidebar */}
            <aside className="flex flex-col border border-[#2A303C] bg-[#161A20] p-5">
              <h2 className="border-b border-[#2A303C] pb-3 font-display text-lg font-semibold tracking-wider text-[#F1F3F7]">
                Compliance Ledger
              </h2>
              <ul className="mt-3 divide-y divide-[#2A303C]">
                {standings.map((s, idx) => {
                  const isCurrent = s.player.id === activePlayer.id;
                  return (
                    <li
                      key={s.player.id}
                      className={`flex items-center justify-between gap-2 py-2.5 text-xs ${
                        isCurrent ? 'text-[#F1F3F7]' : 'text-[#94A3B8]'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <PlayerAvatar name={s.player.name} avatarUrl={s.player.avatarUrl} size="xs" />
                        <div className="min-w-0">
                          <p className={`truncate font-medium ${isCurrent ? 'text-[#EF4444]' : ''}`}>
                            #{idx + 1} {s.player.name}
                          </p>
                          <p className="font-mono text-[10px] text-[#64748B] tabular-nums">
                            P:{s.pardons} · T:{s.timeouts} · B:{s.bans}
                          </p>
                        </div>
                      </div>
                      <span className="font-mono text-sm font-semibold tabular-nums text-[#F1F3F7]">
                        {s.totalScore}
                      </span>
                    </li>
                  );
                })}
              </ul>
              <button
                type="button"
                onClick={() => setPhase('LOBBY')}
                className="mt-auto border border-[#2A303C] bg-[#0B0D10] px-3 py-2 font-mono text-[11px] uppercase tracking-wider text-[#94A3B8] transition-colors hover:border-[#475569] hover:text-[#F1F3F7]"
              >
                Abort Session
              </button>
            </aside>
          </div>
        )}

        {/* FINAL REPORT */}
        {phase === 'REPORT' && (
          <div className="space-y-6">
            <section className="border border-[#2A303C] bg-[#161A20] p-6 sm:p-8">
              <div className="flex flex-col gap-5 border-b border-[#2A303C] pb-6 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-4">
                  <StrongBotVisor
                    tone={standings[0] && standings[0].bans === 0 ? 'emerald' : 'crimson'}
                    size="md"
                  />
                  <div>
                    <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[#EF4444]">
                      Tribunal Concluded · {TOTAL_ROUNDS} Rounds
                    </p>
                    <h1 className="mt-1 font-display text-3xl font-bold tracking-wide text-[#F1F3F7] sm:text-4xl">
                      Server Audit Report
                    </h1>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopySummary()}
                    className="inline-flex items-center gap-1.5 border border-[#2A303C] bg-[#0B0D10] px-4 py-2 font-mono text-xs uppercase tracking-wider text-[#F1F3F7] transition-colors hover:border-[#10B981] hover:text-[#10B981] whitespace-nowrap shrink-0"
                  >
                    {copiedSummary ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedSummary ? 'Copied' : 'Copy Match Summary'}
                  </button>
                  <button
                    type="button"
                    onClick={handleStartTribunal}
                    className="inline-flex items-center gap-1.5 border border-[#EF4444] bg-[#EF4444] px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-white transition-colors hover:bg-[#DC2626] whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Play Again
                  </button>
                  <button
                    type="button"
                    onClick={() => setPhase('LOBBY')}
                    className="border border-[#2A303C] bg-[#0B0D10] px-4 py-2 font-mono text-xs uppercase tracking-wider text-[#94A3B8] transition-colors hover:text-[#F1F3F7] whitespace-nowrap shrink-0"
                  >
                    Edit Roster
                  </button>
                </div>
              </div>

              {/* Ranked Leaderboard */}
              <div className="mt-6 overflow-x-auto">
                <table className="w-full min-w-[560px] border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#2A303C] font-mono text-[11px] uppercase tracking-wider text-[#94A3B8]">
                      <th className="py-2.5 pr-4">Rank</th>
                      <th className="py-2.5 pr-4">Defendant</th>
                      <th className="py-2.5 pr-4 text-right">Total Score</th>
                      <th className="py-2.5 pr-4 text-right">Average</th>
                      <th className="py-2.5 pr-4 text-right text-[#10B981]">Pardoned</th>
                      <th className="py-2.5 pr-4 text-right text-[#F59E0B]">Timeout</th>
                      <th className="py-2.5 text-right text-[#EF4444]">Banned</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#2A303C]">
                    {standings.map((s, idx) => {
                      const avg =
                        s.roundsPlayed > 0 ? Math.round(s.totalScore / s.roundsPlayed) : 0;
                      return (
                        <tr key={s.player.id} className="text-sm">
                          <td className="py-3 pr-4 font-mono text-[#94A3B8] tabular-nums">
                            #{idx + 1}
                          </td>
                          <td className="py-3 pr-4 font-semibold text-[#F1F3F7]">
                            {s.player.name}
                          </td>
                          <td className="py-3 pr-4 text-right font-mono font-bold text-[#F1F3F7] tabular-nums">
                            {s.totalScore}
                          </td>
                          <td className="py-3 pr-4 text-right font-mono text-[#CBD5E1] tabular-nums">
                            {avg}/100
                          </td>
                          <td className="py-3 pr-4 text-right font-mono text-[#10B981] tabular-nums">
                            {s.pardons}
                          </td>
                          <td className="py-3 pr-4 text-right font-mono text-[#F59E0B] tabular-nums">
                            {s.timeouts}
                          </td>
                          <td className="py-3 text-right font-mono text-[#EF4444] tabular-nums">
                            {s.bans}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Full Case Docket */}
            <section className="border border-[#2A303C] bg-[#161A20] p-6">
              <h2 className="border-b border-[#2A303C] pb-3 font-display text-xl font-semibold tracking-wider text-[#F1F3F7]">
                Official Case Docket
              </h2>
              <div className="mt-4 divide-y divide-[#2A303C]">
                {history.map((rec, i) => {
                  const pal = verdictPalette(rec.verdict.verdict);
                  return (
                    <div key={`${rec.playerId}-${rec.round}-${i}`} className="py-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] uppercase tracking-wider">
                        <span className="text-[#94A3B8]">
                          Round {rec.round} · {rec.playerName} · {rec.charge.code} ·{' '}
                          {rec.charge.channel}
                        </span>
                        <span className={`${pal.text} tabular-nums`}>
                          {pal.label} · {rec.verdict.complianceScore}/100
                        </span>
                      </div>
                      <p className="mt-2 text-sm font-medium text-[#F1F3F7]">{rec.charge.charge}</p>
                      <p className="mt-1 text-xs text-[#94A3B8]">
                        Appeal:{' '}
                        {rec.defense
                          ? `"${rec.defense}"`
                          : '[No statement submitted — timer expired]'}
                      </p>
                      <p className="mt-1.5 text-xs text-[#CBD5E1]">
                        Strong Bot: {rec.verdict.statement}
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
