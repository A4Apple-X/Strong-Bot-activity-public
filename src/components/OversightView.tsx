import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FlaskConical, Scale, ShieldCheck, X } from 'lucide-react';
import { api } from '../lib/api';
import type { GuildChannel, OversightConfig, OversightSnapshot, OversightVerdict } from '../types';

interface OversightViewProps {
  guildId: string;
  channels: GuildChannel[];
  onNotify: (message: string, tone?: 'success' | 'error') => void;
}

export function OversightView({ guildId, channels, onNotify }: OversightViewProps) {
  const [snapshot, setSnapshot] = useState<OversightSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [testAction, setTestAction] = useState('Member Timeout (60m)');
  const [testExplanation, setTestExplanation] = useState('');
  const [testAttempt, setTestAttempt] = useState(1);
  const [testing, setTesting] = useState(false);
  const [testVerdict, setTestVerdict] = useState<OversightVerdict | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getOversight(guildId);
      setSnapshot(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Mod Oversight.');
    } finally {
      setLoading(false);
    }
  }, [guildId]);

  useEffect(() => {
    void load();
  }, [load]);

  const handlePatch = async (patch: Partial<OversightConfig>) => {
    if (!snapshot) return;
    setSaving(true);
    try {
      const res = await api.updateOversight(guildId, patch);
      setSnapshot({ ...snapshot, config: res.config });
      onNotify('Mod Oversight updated');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update Mod Oversight.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDismiss = async (caseId: string) => {
    try {
      await api.dismissOversightCase(guildId, caseId);
      onNotify(`Dismissed case ${caseId}`);
      await load();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to dismiss case.', 'error');
    }
  };

  const handleTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!testExplanation.trim()) return;
    setTesting(true);
    setTestError(null);
    setTestVerdict(null);
    try {
      const res = await api.testOversight(guildId, {
        actionLabel: testAction.trim() || 'Member Timeout (60m)',
        explanation: testExplanation.trim(),
        attempt: testAttempt,
      });
      setTestVerdict(res.verdict);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Test review failed.');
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
        {error ?? 'Mod Oversight is unavailable.'}
      </div>
    );
  }

  const { config, cases, modRecords } = snapshot;

  return (
    <div className="space-y-6">
      {/* Header & Toggle */}
      <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-surface-elevated text-accent">
            <Scale className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-ink">Moderation Accountability</h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              Tracks kicks, bans, unbans, timeouts, jail/staff role edits, bulk deletes, channel/role/AutoMod
              changes, webhooks, voice mutes/kicks, and forced nicknames. Enforces reply deadlines with reminders,
              detects burst abuse, auto-reverts abusive timeouts/jails, and escalates repeat offenders.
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

      {/* Config Grid */}
      <div className="grid grid-cols-1 gap-4 rounded-xl border border-line bg-surface p-5 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label htmlFor="ov-staff-ch" className="block text-xs font-medium text-ink-muted">
            Staff chat channel
          </label>
          <select
            id="ov-staff-ch"
            value={config.staffChatChannelId ?? ''}
            onChange={(e) => void handlePatch({ staffChatChannelId: e.target.value || null })}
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
          <label htmlFor="ov-log-ch" className="block text-xs font-medium text-ink-muted">
            Mod log channel
          </label>
          <select
            id="ov-log-ch"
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
          <label htmlFor="ov-med-to" className="block text-xs font-medium text-ink-muted">
            Medium abuse timeout (min)
          </label>
          <input
            id="ov-med-to"
            type="number"
            min={1}
            max={10080}
            value={config.mediumTimeoutMinutes}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isInteger(v)) void handlePatch({ mediumTimeoutMinutes: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="ov-high-to" className="block text-xs font-medium text-ink-muted">
            High abuse timeout (min)
          </label>
          <input
            id="ov-high-to"
            type="number"
            min={5}
            max={40320}
            value={config.highTimeoutMinutes}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isInteger(v)) void handlePatch({ highTimeoutMinutes: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="ov-reminder" className="block text-xs font-medium text-ink-muted">
            Reminder after (min)
          </label>
          <input
            id="ov-reminder"
            type="number"
            min={2}
            max={720}
            value={config.reminderMinutes}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isInteger(v)) void handlePatch({ reminderMinutes: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div>
          <label htmlFor="ov-deadline" className="block text-xs font-medium text-ink-muted">
            Auto-escalate deadline (min)
          </label>
          <input
            id="ov-deadline"
            type="number"
            min={5}
            max={1440}
            value={config.responseDeadlineMinutes}
            onChange={(e) => {
              const v = parseInt(e.target.value, 10);
              if (Number.isInteger(v)) void handlePatch({ responseDeadlineMinutes: v });
            }}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
        </div>

        <div className="sm:col-span-2 lg:col-span-2">
          <label htmlFor="ov-threshold" className="block text-xs font-medium text-ink-muted">
            Abuse confidence threshold ({Math.round(config.confidenceThreshold * 100)}%)
          </label>
          <input
            id="ov-threshold"
            type="range"
            min={0.5}
            max={0.95}
            step={0.05}
            value={config.confidenceThreshold}
            onChange={(e) => void handlePatch({ confidenceThreshold: parseFloat(e.target.value) })}
            className="mt-3 w-full accent-accent"
          />
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 sm:col-span-2 lg:col-span-4">
          <label className="inline-flex items-center gap-2 text-xs text-ink-muted">
            <input
              type="checkbox"
              checked={config.stripModRolesOnHigh}
              onChange={(e) => void handlePatch({ stripModRolesOnHigh: e.target.checked })}
              className="rounded border-line accent-accent"
            />
            Strip mod roles on high abuse
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-ink-muted">
            <input
              type="checkbox"
              checked={config.autoRevertOnAbuse}
              onChange={(e) => void handlePatch({ autoRevertOnAbuse: e.target.checked })}
              className="rounded border-line accent-accent"
            />
            Auto-revert abusive timeouts &amp; jails
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-ink-muted">
            <input
              type="checkbox"
              checked={config.ignoreOwner}
              onChange={(e) => void handlePatch({ ignoreOwner: e.target.checked })}
              className="rounded border-line accent-accent"
            />
            Ignore server owner
          </label>
        </div>
      </div>

      {/* Tester */}
      <form onSubmit={(e) => void handleTest(e)} className="space-y-4 rounded-xl border border-line bg-surface p-5">
        <div className="flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-accent" />
          <h3 className="text-sm font-semibold text-ink">Test Explanation Reviewer</h3>
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div>
            <label htmlFor="ov-test-action" className="block text-xs font-medium text-ink-muted">
              Moderation action
            </label>
            <input
              id="ov-test-action"
              type="text"
              value={testAction}
              onChange={(e) => setTestAction(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
            />
            <label htmlFor="ov-test-attempt" className="mt-3 block text-xs font-medium text-ink-muted">
              Attempt #
            </label>
            <select
              id="ov-test-attempt"
              value={testAttempt}
              onChange={(e) => setTestAttempt(Number(e.target.value))}
              className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink focus:border-accent focus:outline-none"
            >
              <option value={1}>1 (initial explanation)</option>
              <option value={2}>2 (final follow-up)</option>
            </select>
          </div>
          <div className="lg:col-span-2">
            <label htmlFor="ov-test-exp" className="block text-xs font-medium text-ink-muted">
              Moderator&apos;s explanation
            </label>
            <textarea
              id="ov-test-exp"
              rows={4}
              value={testExplanation}
              onChange={(e) => setTestExplanation(e.target.value)}
              placeholder="They disagreed with me in main chat so I muted them for fun."
              className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
            />
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="submit"
            disabled={testing || !testExplanation.trim()}
            className="rounded-lg bg-accent px-4 py-1.5 text-xs font-semibold text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {testing ? 'Reviewing...' : 'Review Explanation'}
          </button>
          {testError && <span className="text-xs text-[#FCA5A5]">{testError}</span>}
        </div>
        {testVerdict && (
          <div
            className={`rounded-lg border p-3.5 text-xs ${
              testVerdict.verdict === 'mod_abuse'
                ? 'border-[#DC2626]/40 bg-[#1B1316] text-[#FCA5A5]'
                : testVerdict.verdict === 'needs_more_info'
                  ? 'border-[#D97706]/40 bg-[#1F180E] text-[#FCD34D]'
                  : 'border-[#16A34A]/40 bg-[#111C15] text-[#86EFAC]'
            }`}
          >
            <div className="flex items-center gap-2 font-semibold">
              {testVerdict.verdict === 'mod_abuse' ? (
                <>
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>Mod Abuse ({testVerdict.severity.toUpperCase()})</span>
                </>
              ) : testVerdict.verdict === 'needs_more_info' ? (
                <>
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>Needs More Detail (follow-up requested)</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Justified — Cleared</span>
                </>
              )}
            </div>
            <p className="mt-1.5 opacity-90">
              {testVerdict.explanation} ({Math.round(testVerdict.confidence * 100)}% confidence • action:{' '}
              {testVerdict.punishmentRecommendation})
            </p>
          </div>
        )}
      </form>

      {/* Mod Records */}
      <div className="rounded-xl border border-line bg-surface">
        <div className="border-b border-line px-5 py-3.5">
          <h3 className="text-sm font-semibold text-ink">Moderator Abuse Records ({modRecords.length})</h3>
        </div>
        {modRecords.length === 0 ? (
          <p className="px-5 py-8 text-center text-xs text-ink-subtle">No abuse incidents recorded.</p>
        ) : (
          <div className="divide-y divide-line">
            {modRecords.map((m) => (
              <div key={m.moderatorId} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-xs">
                <div>
                  <p className="text-sm font-medium text-ink">{m.username}</p>
                  <p className="text-ink-muted">{m.lastReason}</p>
                </div>
                <div className="flex flex-wrap items-center gap-4 text-ink-muted tabular-nums">
                  <span>
                    Justified: <strong className="text-[#86EFAC]">{m.justifiedCount ?? 0}</strong>
                  </span>
                  <span>
                    Abuse: <strong className="text-ink">{m.abuseCount}</strong>
                  </span>
                  <span>
                    Ignored: <strong className="text-[#FCD34D]">{m.unansweredCount ?? 0}</strong>
                  </span>
                  <span>
                    Warnings: <strong className="text-ink">{m.warnings}</strong>
                  </span>
                  <span>
                    Timeouts: <strong className="text-ink">{m.timeouts}</strong>
                  </span>
                  {m.rolesStripped.length > 0 && (
                    <span>
                      Roles stripped: <strong className="text-ink">{m.rolesStripped.length}</strong>
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Cases */}
      <div className="rounded-xl border border-line bg-surface">
        <div className="border-b border-line px-5 py-3.5">
          <h3 className="text-sm font-semibold text-ink">Review Cases ({cases.length})</h3>
        </div>
        {cases.length === 0 ? (
          <p className="px-5 py-8 text-center text-xs text-ink-subtle">
            No moderation cases logged yet. Actions performed by moderators will appear here automatically.
          </p>
        ) : (
          <div className="divide-y divide-line">
            {cases.map((c) => {
              const open = c.status === 'awaiting_explanation' || c.status === 'awaiting_followup';
              return (
                <div key={c.id} className="space-y-1.5 px-5 py-3.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {c.status === 'justified' ? (
                        <ShieldCheck className="h-4 w-4 text-[#86EFAC]" />
                      ) : c.status === 'mod_abuse' || c.status === 'unanswered' ? (
                        <AlertTriangle className="h-4 w-4 text-[#FCA5A5]" />
                      ) : null}
                      <span className="font-semibold text-ink">
                        {c.id} — {c.actionLabel}
                      </span>
                      {(c.burstCount5m ?? 0) >= 3 && (
                        <span className="rounded bg-[#DC2626]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[#FCA5A5]">
                          Burst ({c.burstCount5m})
                        </span>
                      )}
                      <span className="text-ink-subtle">by {c.moderatorName}</span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span className="text-ink-subtle">
                        {c.status.replace(/_/g, ' ')} • {new Date(c.createdAt).toLocaleString()}
                      </span>
                      {open && (
                        <button
                          type="button"
                          onClick={() => void handleDismiss(c.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-line bg-canvas px-2 py-0.5 text-ink-muted hover:text-ink"
                        >
                          <X className="h-3 w-3" />
                          Dismiss
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-ink-muted">
                    {c.actionDetails}
                    {c.targetName ? ` • Target: ${c.targetName}` : ''}
                  </p>
                  {c.verdict && (
                    <p className="text-ink-subtle">
                      Ruling: {c.verdict.explanation} ({c.verdict.punishmentApplied})
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
