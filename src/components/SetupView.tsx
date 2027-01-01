import { useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { ConnectionStatus } from '../types';

interface SetupViewProps {
  status: ConnectionStatus | null;
  checking: boolean;
  onRetry: () => void;
}

const DISCORD_JS_AUDIT = `// Run in your Railway bot to list all emojis & flag issues
const guild = await client.guilds.fetch(process.env.GUILD_ID);
const emojis = await guild.emojis.fetch();
const seen = new Map();

for (const e of emojis.values()) {
  const stem = e.name.toLowerCase().replace(/_+/g, '').replace(/\\d+$/g, '');
  seen.set(stem, [...(seen.get(stem) ?? []), e.name]);
}

const report = [...emojis.values()].map(e => ({
  name: e.name,
  id: e.id,
  animated: e.animated,
  available: e.available,
  roles: e.roles.cache.map(r => r.name),
  tag: e.animated ? \`<a:\${e.name}:\${e.id}>\` : \`<:\${e.name}:\${e.id}>\`,
}));

console.table(report);
console.log('Duplicate stems:', [...seen.entries()].filter(([, v]) => v.length > 1));`;

const DISCORD_PY_AUDIT = `# Run in your Railway discord.py bot to audit all server emojis
guild = bot.get_guild(int(os.environ["GUILD_ID"]))
emojis = await guild.fetch_emojis()
by_stem = {}

for e in emojis:
    stem = re.sub(r"\\d+$", "", re.sub(r"_+", "", e.name.lower()))
    by_stem.setdefault(stem, []).append(e.name)
    print(f"{e.name:<24} id={e.id} animated={e.animated} available={e.available} roles={len(e.roles)}")

dupes = {k: v for k, v in by_stem.items() if len(v) > 1}
print("Duplicate stems:", dupes)`;

export function SetupView({ status, checking, onRetry }: SetupViewProps) {
  const [clientId, setClientId] = useState('');
  const [snippetTab, setSnippetTab] = useState<'js' | 'py'>('js');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const validClientId = /^\d{17,20}$/.test(clientId.trim());
  // Permissions bitfield: Manage Channels (16) + Manage Roles (268435456) + Send Messages (2048)
  // + Embed Links (16384) + Read Message History (65536) + Manage Expressions (1073741824)
  const inviteUrl = validClientId
    ? `https://discord.com/oauth2/authorize?client_id=${clientId.trim()}&permissions=1342261264&scope=bot`
    : '';

  const copyText = (key: string, value: string) => {
    navigator.clipboard.writeText(value).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
  };

  return (
    <div className="mx-auto max-w-4xl space-y-8 py-4">
      <div className="flex flex-col gap-4 border-b border-line pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div className="max-w-2xl">
          <p className="text-xs font-medium text-ink-subtle">Connection Setup</p>
          <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">
            Connect your Discord bot to review this server
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">
            GuildDesk reads your bot token strictly on the server via environment secrets. No tokens
            are stored in the browser or logged anywhere.
          </p>
        </div>
        <button
          type="button"
          onClick={onRetry}
          disabled={checking}
          className="inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${checking ? 'animate-spin' : ''}`} />
          {checking ? 'Checking...' : 'Check Connection'}
        </button>
      </div>

      {/* Live server env check */}
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-line bg-surface p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-xs font-medium text-ink">DISCORD_BOT_TOKEN</span>
            {status?.tokenConfigured ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4ADE80]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Detected
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#FBBF24]">
                <XCircle className="h-3.5 w-3.5" />
                Missing
              </span>
            )}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-ink-muted">
            Add this in AI Studio Secrets (left sidebar → Secrets). After saving a secret, reload
            or restart the app preview so the server picks it up.
          </p>
        </div>

        <div className="rounded-xl border border-line bg-surface p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-xs font-medium text-ink">GUILD_ID</span>
            {status?.defaultGuildIdConfigured ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#4ADE80]">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Detected
              </span>
            ) : (
              <span className="text-xs font-medium text-ink-subtle">Optional (auto-detect)</span>
            )}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-ink-muted">
            If omitted, GuildDesk automatically lists every server your bot has joined so you can
            switch between them.
          </p>
        </div>
      </div>

      {status?.error && (
        <div className="flex items-start gap-3 rounded-xl border border-[#D97706]/30 bg-[#D97706]/10 p-4">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#FBBF24]" />
          <div className="min-w-0">
            <p className="text-sm font-medium text-ink">Connection message</p>
            <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{status.error}</p>
          </div>
        </div>
      )}

      {/* Checklist */}
      <div className="rounded-xl border border-line bg-surface p-6">
        <div className="flex items-center gap-2.5">
          <KeyRound className="h-4 w-4 text-ink-muted" />
          <h2 className="text-sm font-semibold text-ink">Setup checklist</h2>
        </div>
        <ol className="mt-4 space-y-3 text-sm text-ink-muted">
          <li className="flex gap-3">
            <span className="font-mono text-xs font-medium text-ink-subtle tabular-nums">01</span>
            <span>
              In <strong className="font-medium text-ink">AI Studio Secrets</strong>, add{' '}
              <code className="rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-xs text-ink">
                DISCORD_BOT_TOKEN
              </code>{' '}
              with the exact token used by your Railway bot.
            </span>
          </li>
          <li className="flex gap-3">
            <span className="font-mono text-xs font-medium text-ink-subtle tabular-nums">02</span>
            <span>
              Optionally add{' '}
              <code className="rounded bg-surface-elevated px-1.5 py-0.5 font-mono text-xs text-ink">
                GUILD_ID
              </code>{' '}
              (enable Developer Mode in Discord, right-click your server → Copy Server ID).
            </span>
          </li>
          <li className="flex gap-3">
            <span className="font-mono text-xs font-medium text-ink-subtle tabular-nums">03</span>
            <span>
              Verify your bot has{' '}
              <strong className="font-medium text-ink">Manage Expressions</strong> (for emojis),
              plus <strong className="font-medium text-ink">Manage Channels</strong>,{' '}
              <strong className="font-medium text-ink">Manage Roles</strong>, and{' '}
              <strong className="font-medium text-ink">Send Messages</strong>.
            </span>
          </li>
          <li className="flex gap-3">
            <span className="font-mono text-xs font-medium text-ink-subtle tabular-nums">04</span>
            <span>
              Restart the preview after saving secrets, then click{' '}
              <strong className="font-medium text-ink">Check Connection</strong> above.
            </span>
          </li>
        </ol>
      </div>

      {/* Invite URL builder + Railway audit snippet */}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-line bg-surface p-6">
          <h3 className="text-sm font-semibold text-ink">Generate bot invite link</h3>
          <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">
            Paste your bot&apos;s Application (Client) ID to generate an invite URL with the exact
            permissions GuildDesk uses.
          </p>
          <div className="mt-4 space-y-3">
            <input
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="e.g. 123456789012345678"
              className="w-full rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-xs text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
            />
            {inviteUrl && (
              <div className="flex items-center gap-2 rounded-lg border border-line bg-canvas p-2.5">
                <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink-muted">
                  {inviteUrl}
                </span>
                <button
                  type="button"
                  onClick={() => copyText('invite', inviteUrl)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-md bg-surface-elevated px-2.5 py-1 text-xs font-medium text-ink hover:bg-surface-hover"
                >
                  {copiedKey === 'invite' ? <Check className="h-3 w-3 text-[#4ADE80]" /> : <Copy className="h-3 w-3" />}
                  {copiedKey === 'invite' ? 'Copied' : 'Copy'}
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-ink-muted" />
              <h3 className="text-sm font-semibold text-ink">Run emoji audit on Railway</h3>
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-canvas p-1">
              <button
                type="button"
                onClick={() => setSnippetTab('js')}
                className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  snippetTab === 'js' ? 'bg-surface-elevated text-ink' : 'text-ink-muted hover:text-ink'
                }`}
              >
                discord.js
              </button>
              <button
                type="button"
                onClick={() => setSnippetTab('py')}
                className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  snippetTab === 'py' ? 'bg-surface-elevated text-ink' : 'text-ink-muted hover:text-ink'
                }`}
              >
                discord.py
              </button>
            </div>
          </div>

          <div className="relative mt-3">
            <pre className="max-h-48 overflow-auto rounded-lg border border-line bg-canvas p-3 font-mono text-[11px] leading-relaxed text-ink-muted">
              <code>{snippetTab === 'js' ? DISCORD_JS_AUDIT : DISCORD_PY_AUDIT}</code>
            </pre>
            <button
              type="button"
              onClick={() =>
                copyText('snippet', snippetTab === 'js' ? DISCORD_JS_AUDIT : DISCORD_PY_AUDIT)
              }
              className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[11px] font-medium text-ink hover:bg-surface-hover"
            >
              {copiedKey === 'snippet' ? <Check className="h-3 w-3 text-[#4ADE80]" /> : <Copy className="h-3 w-3" />}
              {copiedKey === 'snippet' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
