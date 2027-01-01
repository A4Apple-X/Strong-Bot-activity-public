import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { api } from '../lib/api';
import type { GuardConfig, GuardSnapshot, GuardVerdict, GuildChannel } from '../types';

interface GuardViewProps {
  guildId: string;
  channels: GuildChannel[];
  onNotify: (message: string, tone?: 'success' | 'error') => void;
}

export function GuardView({ guildId, channels, onNotify }: GuardViewProps) {
  const [snapshot, setSnapshot] = useState<GuardSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [contextInput, setContextInput] = useState('');
  const [testMessage, setTestMessage] = useState('');
  const [testing, setTesting] = useState(false);
  const [testVerdict, setTestVerdict] = useState<GuardVerdict | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getGuard(guildId);
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Bot Guard settings.');
    } finally {
      setLoading(false);
    }
  }, [guildId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handlePatch = async (patch: Partial<GuardConfig>) => {
    if (!snapshot) return;
    setSaving(true);
    try {
      const res = await api.updateGuard(guildId, patch);
      setSnapshot({ ...snapshot, config: res.config });
      onNotify('Bot Guard updated');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update Bot Guard.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleReconnect = async () => {
    try {
      await api.reconnectGuard(guildId);
      onNotify('Reconnecting listener...');
      window.setTimeout(() => void load(), 1800);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Reconnect failed.', 'error');
    }
  };

  const handleClearUser = async (userId: string, username: string) => {
    try {
      await api.clearGuardWarnings(guildId, userId);
      onNotify(`Cleared warnings for ${username}`);
      await load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to clear warnings.', 'error');
    }
  };

  const handleTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testMessage.trim()) return;
    setTesting(true);
    setTestError(null);
    setTestVerdict(null);
    try {
      const contextMessages = contextInput
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const idx = line.indexOf(':');
          if (idx > 0 && idx < 32) {
            return { author: line.slice(0, idx).trim(), content: line.slice(idx + 1).trim() };
          }
          return { author: 'member', content: line };
        });
      const res = await api.testGuard(guildId, {
        message: testMessage.trim(),
        authorName: 'test_member',
        contextMessages,
      });
      setTestVerdict(res.verdict);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Test scan failed.');
    } finally {
      setTesting(false);
    }
  };

  const textChannels = channels.filter((c) => c.type === 0 || c.type === 5);

  if (loading && !snapshot) {
    return (
      <div className="space-y-4">
        <div className="h-24 animate-pulse rounded-xl border border-line bg-surface" />
        <div className="h-64 animate-pulse rounded-xl border border-line bg-surface" />
      </div>
    );
  }

  if (error || !snapshot) {
    return (
      <div className="rounded-xl border border-[#DC2626]/40 bg-[#1B1316] p-6 text-sm text-[#FCA5A5]">
        {error ?? 'Bot Guard is unavailable.'}
      </div>
    );
  }

  const { status, config, warnings, events } = snapshot;

  return (
    <div className="space-y-6">
      {/* Header & Enable Toggle */}
      <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-elevated text-accent">
            {config.enabled ? <ShieldCheck className="h-5 w-5" /> : <ShieldAlert className="h-5 w-5" />}
          </div>
          <div>
            <h2 className="text-base font-semibold text-ink">Bot, Server &amp; Developer Protection</h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              Contextually scans chat for hostile remarks against {status.botName}, Yampire (the server), or
              ZeroX (the bot developer). {config.maxWarnings} warnings trigger a {config.timeoutMinutes}-minute timeout
              {config.escalateTimeouts
                ? ` (scales ×${config.escalationMultiplier} on each repeat, capped at ${Math.round(config.maxTimeoutMinutes / 60)}h).`
                : '.'}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => void handleReconnect()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-canvas px-3 py-1.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Reconnect
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handlePatch({ enabled: !config.enabled })}
            className={`rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
              config.enabled
                ? 'bg-accent text-white hover:bg-accent-hover'
                : 'border border-line-strong bg-canvas text-ink-muted hover:text-ink'
            }`}
          >
            {config.enabled ? 'Enabled' : 'Disabled'}
          </button>
        </div>
      </div>

      {/* Intent / Error Callout */}
      {status.gatewayState === 'intent_disabled' && (
        <div className="flex items-start gap-3 rounded-xl border border-[#D97706]/40 bg-[#1F180E] p-4 text-xs text-[#FCD34D]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Message Content Intent is turned off in Discord</p>
            <p className="mt-1 text-[#FDE68A]/85">
              Open the Discord Developer Portal → your bot → <strong>Bot → Privileged Gateway Intents</strong>,
              enable <strong>Message Content Intent</strong>, save, and click <strong>Reconnect</strong>.
            </p>
          </div>
        </div>
      )}

      {status.gatewayState === 'error' && status.lastError && (
        <div className="flex items-start gap-3 rounded-xl border border-[#DC2626]/40 bg-[#1B1316] p-4 text-xs text-[#FCA5A5]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{status.lastError}</span>
        </div>
      )}

      {/* Rules Config */}
      <div className="grid grid-cols-1 gap-4 rounded-xl border border-line bg-surface p-5 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label htmlFor="guard-max-warnings" className="block text-xs font-medium text-ink-muted">
            Warnings before timeout
          </label>
          <input
            id="guard-max-warnings"
            type="number"
            min={1}
            max={10}
            value={config.maxWarnings}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isInteger(v)) void handlePatch({ maxWarnings: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="guard-timeout-mins" className="block text-xs font-medium text-ink-muted">
            Timeout duration (minutes)
          </label>
          <input
            id="guard-timeout-mins"
            type="number"
            min={1}
            max={1440}
            value={config.timeoutMinutes}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isInteger(v)) void handlePatch({ timeoutMinutes: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="guard-threshold" className="block text-xs font-medium text-ink-muted">
            Confidence threshold ({Math.round(config.confidenceThreshold * 100)}%)
          </label>
          <input
            id="guard-threshold"
            type="range"
            min={0.5}
            max={0.95}
            step={0.05}
            value={config.confidenceThreshold}
            onChange={(e) => void handlePatch({ confidenceThreshold: parseFloat(e.target.value) })}
            className="mt-3 w-full accent-accent"
          />
        </div>

        <div>
          <label htmlFor="guard-log-channel" className="block text-xs font-medium text-ink-muted">
            Mod log channel
          </label>
          <select
            id="guard-log-channel"
            value={config.logChannelId ?? ''}
            onChange={(e) => void handlePatch({ logChannelId: e.target.value || null })}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          >
            <option value="">None</option>
            {textChannels.map((c) => (
              <option key={c.id} value={c.id}>
                #{c.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center sm:col-span-2 lg:col-span-2">
          <label className="inline-flex items-center gap-2 text-xs text-ink-muted">
            <input
              type="checkbox"
              checked={config.escalateTimeouts}
              onChange={(e) => void handlePatch({ escalateTimeouts: e.target.checked })}
              className="rounded border-line accent-accent"
            />
            Escalate timeout duration on repeat offenses
          </label>
        </div>

        <div>
          <label htmlFor="guard-multiplier" className="block text-xs font-medium text-ink-muted">
            Repeat multiplier (×)
          </label>
          <input
            id="guard-multiplier"
            type="number"
            min={1.5}
            max={10}
            step={0.5}
            disabled={!config.escalateTimeouts}
            value={config.escalationMultiplier}
            onChange={(e) => {
              const v = parseFloat(e.target.value);
              if (Number.isFinite(v)) void handlePatch({ escalationMultiplier: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-50"
          />
        </div>

        <div>
          <label htmlFor="guard-max-timeout" className="block text-xs font-medium text-ink-muted">
            Max timeout cap (min)
          </label>
          <input
            id="guard-max-timeout"
            type="number"
            min={10}
            max={40320}
            disabled={!config.escalateTimeouts}
            value={config.maxTimeoutMinutes}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isInteger(v)) void handlePatch({ maxTimeoutMinutes: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none disabled:opacity-50"
          />
        </div>
      </div>

      {/* Contextual Tester */}
      <form onSubmit={(e) => void handleTest(e)} className="rounded-xl border border-line bg-surface p-5 space-y-4">
        <div className="flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-accent" />
          <h3 className="text-sm font-semibold text-ink">Test Context Filter</h3>
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div>
            <label htmlFor="guard-test-context" className="block text-xs font-medium text-ink-muted">
              Prior chat context (optional, one message per line)
            </label>
            <textarea
              id="guard-test-context"
              rows={3}
              value={contextInput}
              onChange={(e) => setContextInput(e.target.value)}
              placeholder={'alice: strong bot keeps pinging\nbob: fr what is it doing'}
              className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="guard-test-message" className="block text-xs font-medium text-ink-muted">
              Message to evaluate
            </label>
            <textarea
              id="guard-test-message"
              rows={3}
              value={testMessage}
              onChange={(e) => setTestMessage(e.target.value)}
              placeholder="yeah we should remove it"
              className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="submit"
            disabled={testing || !testMessage.trim()}
            className="rounded-lg bg-accent px-4 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {testing ? 'Scanning...' : 'Scan Message'}
          </button>
          {testError && <span className="text-xs text-[#FCA5A5]">{testError}</span>}
        </div>
        {testVerdict && (
          <div
            className={`rounded-lg border p-3.5 text-xs ${
              testVerdict.triggered
                ? 'border-[#DC2626]/40 bg-[#1B1316] text-[#FCA5A5]'
                : 'border-[#16A34A]/40 bg-[#111C15] text-[#86EFAC]'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {testVerdict.triggered ? (
                <>
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>Flagged — would issue a warning</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Safe — no warning triggered</span>
                </>
              )}
            </div>
            <p className="mt-1.5 opacity-90">
              {testVerdict.reason} ({Math.round(testVerdict.confidence * 100)}% confidence • target:{' '}
              {testVerdict.target ?? (testVerdict.targetsStrongBot ? 'strong_bot' : 'none')} • negative:{' '}
              {testVerdict.isHostileOrNegative ? 'yes' : 'no'})
            </p>
          </div>
        )}
      </form>

      {/* Active Warnings Table */}
      <div className="rounded-xl border border-line bg-surface">
        <div className="border-b border-line px-5 py-3.5">
          <h3 className="text-sm font-semibold text-ink">Member Warnings ({warnings.length})</h3>
        </div>
        {warnings.length === 0 ? (
          <p className="px-5 py-8 text-center text-xs text-ink-subtle">No warnings recorded yet.</p>
        ) : (
          <div className="divide-y divide-line">
            {warnings.map((u) => (
              <div key={u.userId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">{u.username}</p>
                  <p className="truncate text-xs text-ink-muted">{u.lastReason}</p>
                </div>
                <div className="flex items-center gap-4 text-xs">
                  <span className="text-ink-muted tabular-nums">
                    Active: <strong className="text-ink">{u.activeWarnings}/{config.maxWarnings}</strong>
                  </span>
                  <span className="text-ink-muted tabular-nums">
                    Timeouts: <strong className="text-ink">{u.timeouts}</strong>
                  </span>
                  {u.activeWarnings > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleClearUser(u.userId, u.username)}
                      className="inline-flex items-center gap-1 rounded-lg border border-line bg-canvas px-2.5 py-1 text-xs text-ink-muted hover:bg-surface-hover hover:text-ink"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Clear
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Recent Actions */}
      <div className="rounded-xl border border-line bg-surface">
        <div className="border-b border-line px-5 py-3.5">
          <h3 className="text-sm font-semibold text-ink">Recent Actions ({events.length})</h3>
        </div>
        {events.length === 0 ? (
          <p className="px-5 py-8 text-center text-xs text-ink-subtle">No moderation actions yet.</p>
        ) : (
          <div className="divide-y divide-line">
            {events.map((ev) => (
              <div key={ev.id} className="space-y-1 px-5 py-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">
                    {ev.username} —{' '}
                    {ev.action === 'timeout'
                      ? `Timed out (${ev.timeoutMinutes}m)`
                      : ev.action === 'timeout_denied'
                        ? `Strike ${ev.strike}/${ev.maxWarnings} (timeout denied)`
                        : `Warning ${ev.strike}/${ev.maxWarnings}`}
                  </span>
                  <span className="text-ink-subtle">
                    {new Date(ev.at).toLocaleString()}
                  </span>
                </div>
                <p className="text-ink-muted">{ev.reason}</p>
                <p className="truncate text-ink-subtle">“{ev.excerpt}”</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
