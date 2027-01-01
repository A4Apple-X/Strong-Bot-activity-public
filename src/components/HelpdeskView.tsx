import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, FlaskConical, Gauge, ShieldAlert, Wrench } from 'lucide-react';
import { api } from '../lib/api';
import type { GuildChannel, HelpdeskConfig, HelpdeskPlan, HelpdeskSnapshot } from '../types';

interface HelpdeskViewProps {
  guildId: string;
  channels: GuildChannel[];
  onNotify: (message: string, tone?: 'success' | 'error') => void;
}

export function HelpdeskView({ guildId, channels, onNotify }: HelpdeskViewProps) {
  const [snapshot, setSnapshot] = useState<HelpdeskSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [testQuery, setTestQuery] = useState('');
  const [testing, setTesting] = useState(false);
  const [testPlan, setTestPlan] = useState<HelpdeskPlan | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setSnapshot(await api.getHelpdesk(guildId));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Staff Desk.');
    } finally {
      setLoading(false);
    }
  }, [guildId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handlePatch = async (patch: Partial<HelpdeskConfig>) => {
    if (!snapshot) return;
    setSaving(true);
    try {
      const res = await api.updateHelpdesk(guildId, patch);
      setSnapshot({
        ...snapshot,
        config: res.config,
        usage: {
          ...snapshot.usage,
          dailyLimit: res.config.dailyLimit,
          remainingToday: Math.max(0, res.config.dailyLimit - snapshot.usage.queriesToday),
        },
      });
      onNotify('Staff Desk updated');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update Staff Desk.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testQuery.trim()) return;
    setTesting(true);
    setTestError(null);
    setTestPlan(null);
    try {
      const res = await api.testHelpdesk(guildId, testQuery.trim());
      setTestPlan(res.plan);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Dry-run failed.');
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
        {error ?? 'Staff Desk is unavailable.'}
      </div>
    );
  }

  const { config, usage, logs } = snapshot;
  const pct = usage.dailyLimit > 0 ? Math.min(100, Math.round((usage.queriesToday / usage.dailyLimit) * 100)) : 0;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-elevated text-accent">
            <Wrench className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-ink">Staff Desk (Live Fixes)</h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              Staff post requests in the private queries channel and safe server fixes apply live.
              Token usage is strictly capped with daily, hourly, cooldown, and length limits.
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handlePatch({ enabled: !config.enabled })}
          className={`shrink-0 rounded-lg px-4 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
            config.enabled
              ? 'bg-accent text-white hover:bg-accent-hover'
              : 'border border-line-strong bg-canvas text-ink-muted hover:text-ink'
          }`}
        >
          {config.enabled ? 'Enabled' : 'Disabled'}
        </button>
      </div>

      {/* Daily Budget Card */}
      <div className="rounded-xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 font-semibold text-ink">
            <Gauge className="h-4 w-4 text-accent" />
            <span>Daily Token Budget ({usage.date} UTC)</span>
          </div>
          <span className="tabular-nums text-ink-muted">
            <strong className="text-ink">{usage.queriesToday}</strong> / {usage.dailyLimit} used •{' '}
            {usage.remainingToday} remaining
          </span>
        </div>
        <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-canvas">
          <div
            className="h-full rounded-full bg-accent transition-all"
            style={{ width: `${pct}%` }}
          />
        </div>
        <p className="mt-2 text-[11px] text-ink-subtle">
          Built-in commands (<code>!quota</code>, <code>!help</code>) use 0 tokens. Destructive actions
          (deleting channels/roles, banning, granting admin/mod roles) are blocked.
        </p>
      </div>

      {/* Settings */}
      <div className="grid grid-cols-1 gap-4 rounded-xl border border-line bg-surface p-5 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <label htmlFor="hd-ch" className="block text-xs font-medium text-ink-muted">
            Staff queries channel
          </label>
          <select
            id="hd-ch"
            value={config.channelId ?? ''}
            onChange={(e) => void handlePatch({ channelId: e.target.value || null })}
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

        <div>
          <label htmlFor="hd-log-ch" className="block text-xs font-medium text-ink-muted">
            Mod log channel
          </label>
          <select
            id="hd-log-ch"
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

        <div>
          <label htmlFor="hd-daily" className="block text-xs font-medium text-ink-muted">
            Daily query cap
          </label>
          <input
            id="hd-daily"
            type="number"
            min={1}
            max={500}
            value={config.dailyLimit}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isInteger(v)) void handlePatch({ dailyLimit: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="hd-hourly" className="block text-xs font-medium text-ink-muted">
            Per-staff hourly cap
          </label>
          <input
            id="hd-hourly"
            type="number"
            min={1}
            max={60}
            value={config.perUserHourlyLimit}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isInteger(v)) void handlePatch({ perUserHourlyLimit: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="hd-cd" className="block text-xs font-medium text-ink-muted">
            Per-staff cooldown (sec)
          </label>
          <input
            id="hd-cd"
            type="number"
            min={5}
            max={300}
            value={config.perUserCooldownSeconds}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isInteger(v)) void handlePatch({ perUserCooldownSeconds: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="hd-chars" className="block text-xs font-medium text-ink-muted">
            Max query length (chars)
          </label>
          <input
            id="hd-chars"
            type="number"
            min={100}
            max={1500}
            value={config.maxQueryChars}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isInteger(v)) void handlePatch({ maxQueryChars: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </div>
      </div>

      {/* Dry-run tester */}
      <form onSubmit={(e) => void handleTest(e)} className="space-y-4 rounded-xl border border-line bg-surface p-5">
        <div className="flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-accent" />
          <h3 className="text-sm font-semibold text-ink">Dry-Run Query Planner (no changes made)</h3>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            type="text"
            value={testQuery}
            onChange={(e) => setTestQuery(e.target.value)}
            placeholder="Set slowmode in main-chat to 10 seconds"
            className="min-w-0 flex-1 rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
          />
          <button
            type="submit"
            disabled={testing || !testQuery.trim()}
            className="shrink-0 rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {testing ? 'Planning...' : 'Test Query'}
          </button>
        </div>
        {testError && <p className="text-xs text-[#FCA5A5]">{testError}</p>}
        {testPlan && (
          <div className="space-y-2 rounded-lg border border-line-strong bg-canvas p-4 text-xs">
            <div className="flex items-center gap-2 font-semibold text-ink">
              {testPlan.actions.every((a) => a.type === 'answer_only') ? (
                <ShieldAlert className="h-4 w-4 text-[#FCD34D]" />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-[#86EFAC]" />
              )}
              <span>
                {testPlan.summary} ({Math.round(testPlan.confidence * 100)}%)
              </span>
            </div>
            <p className="text-ink-muted">{testPlan.reply}</p>
            <pre className="overflow-x-auto rounded bg-surface p-2.5 text-[11px] text-ink-subtle">
              {JSON.stringify(testPlan.actions, null, 2)}
            </pre>
          </div>
        )}
      </form>

      {/* Logs */}
      <div className="rounded-xl border border-line bg-surface">
        <div className="border-b border-line px-5 py-3.5">
          <h3 className="text-sm font-semibold text-ink">Recent Staff Requests ({logs.length})</h3>
        </div>
        {logs.length === 0 ? (
          <p className="px-5 py-8 text-center text-xs text-ink-subtle">No staff queries yet.</p>
        ) : (
          <div className="divide-y divide-line">
            {logs.map((l) => (
              <div key={l.id} className="space-y-1 px-5 py-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">
                    {l.username} — {l.summary}
                  </span>
                  <span className="text-ink-subtle">
                    {l.status} • {new Date(l.at).toLocaleString()}
                  </span>
                </div>
                <p className="truncate text-ink-muted">“{l.query}”</p>
                <p className="text-ink-subtle">{l.results.join(' • ')}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
