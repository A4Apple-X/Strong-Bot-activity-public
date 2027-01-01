import { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import type { DiscordBotInfo, GuildChannel } from '../types';

interface AnnouncementsViewProps {
  bot: DiscordBotInfo | null;
  channels: GuildChannel[];
  onSend: (
    channelId: string,
    payload: { content?: string; embedTitle?: string; embedDescription?: string; embedColor?: number }
  ) => Promise<void>;
}

function hexToInt(hex: string): number {
  const parsed = Number.parseInt(hex.replace('#', ''), 16);
  return Number.isFinite(parsed) ? parsed : 0x5865f2;
}

export function AnnouncementsView({ bot, channels, onSend }: AnnouncementsViewProps) {
  const textChannels = channels.filter((c) => c.type === 0 || c.type === 5);
  const [channelId, setChannelId] = useState(textChannels[0]?.id ?? '');
  const [content, setContent] = useState('');
  const [embedTitle, setEmbedTitle] = useState('');
  const [embedDescription, setEmbedDescription] = useState('');
  const [embedColor, setEmbedColor] = useState('#5865f2');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!channelId && textChannels[0]?.id) {
      setChannelId(textChannels[0].id);
    }
  }, [channelId, textChannels]);

  const canSend = Boolean(channelId && (content.trim() || embedTitle.trim() || embedDescription.trim()));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSend) return;
    setSending(true);
    setError(null);
    try {
      await onSend(channelId, {
        content: content.trim() || undefined,
        embedTitle: embedTitle.trim() || undefined,
        embedDescription: embedDescription.trim() || undefined,
        embedColor: hexToInt(embedColor),
      });
      setContent('');
      setEmbedTitle('');
      setEmbedDescription('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send message.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-line bg-surface p-6">
        <h2 className="text-sm font-semibold text-ink">Send announcement</h2>

        <div>
          <label className="block text-xs font-medium text-ink-muted">Target channel</label>
          <select
            value={channelId}
            onChange={(e) => setChannelId(e.target.value)}
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          >
            {textChannels.length === 0 ? (
              <option value="">No text channels available</option>
            ) : (
              textChannels.map((ch) => (
                <option key={ch.id} value={ch.id}>
                  #{ch.name} ({ch.typeLabel})
                </option>
              ))
            )}
          </select>
        </div>

        <div>
          <label className="block text-xs font-medium text-ink-muted">Message text</label>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={3}
            maxLength={2000}
            placeholder="Optional message above the embed..."
            className="mt-1.5 w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
          />
          <p className="mt-1 text-right font-mono text-[11px] text-ink-subtle tabular-nums">
            {content.length}/2000
          </p>
        </div>

        <div className="border-t border-line pt-4 space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-ink-muted">Embed (optional)</span>
            <input
              type="color"
              value={embedColor}
              onChange={(e) => setEmbedColor(e.target.value)}
              aria-label="Embed color"
              className="h-7 w-10 cursor-pointer rounded border border-line bg-transparent"
            />
          </div>
          <input
            type="text"
            value={embedTitle}
            onChange={(e) => setEmbedTitle(e.target.value)}
            maxLength={256}
            placeholder="Embed title"
            className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
          />
          <textarea
            value={embedDescription}
            onChange={(e) => setEmbedDescription(e.target.value)}
            rows={4}
            maxLength={4096}
            placeholder="Embed description..."
            className="w-full rounded-lg border border-line bg-canvas px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus:border-accent focus:outline-none"
          />
        </div>

        {error && (
          <p className="rounded-lg border border-[#DC2626]/40 bg-[#DC2626]/10 px-3 py-2 text-xs text-[#FCA5A5]">
            {error}
          </p>
        )}

        <div className="flex justify-end pt-1">
          <button
            type="submit"
            disabled={!canSend || sending}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 py-2 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-45"
          >
            <Send className="h-3.5 w-3.5" />
            {sending ? 'Sending...' : 'Send Message'}
          </button>
        </div>
      </form>

      {/* Discord Live Preview */}
      <div className="rounded-xl border border-line bg-surface p-6">
        <h2 className="text-sm font-semibold text-ink">Discord preview</h2>
        <div className="mt-4 rounded-xl discord-dark-bg p-5">
          <div className="flex items-start gap-3">
            {bot?.avatarUrl ? (
              <img
                src={bot.avatarUrl}
                alt={bot.username}
                referrerPolicy="no-referrer"
                className="h-10 w-10 shrink-0 rounded-full object-cover"
              />
            ) : (
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-white">
                {(bot?.username ?? 'B').slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-2">
                <span className="text-sm font-semibold text-white">{bot?.username ?? 'Bot'}</span>
                <span className="text-[11px] text-[#949BA4]">Today</span>
              </div>
              {content.trim() ? (
                <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-[#DBDEE1]">
                  {content}
                </p>
              ) : !embedTitle.trim() && !embedDescription.trim() ? (
                <p className="mt-1 text-sm text-[#949BA4]">
                  Compose a message or embed on the left to preview it here.
                </p>
              ) : null}

              {(embedTitle.trim() || embedDescription.trim()) && (
                <div className="mt-2.5 flex max-w-md overflow-hidden rounded-md bg-[#2B2D31]">
                  <div className="w-1 shrink-0" style={{ backgroundColor: embedColor }} />
                  <div className="min-w-0 flex-1 space-y-1.5 px-3.5 py-3">
                    {embedTitle.trim() && (
                      <p className="break-words text-sm font-semibold text-white">{embedTitle}</p>
                    )}
                    {embedDescription.trim() && (
                      <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-[#DBDEE1]">
                        {embedDescription}
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
