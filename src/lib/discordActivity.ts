import { DiscordSDK } from '@discord/embedded-app-sdk';

export interface ActivityProfile {
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
  avatarUrl: string | null;
}

export interface ActivityBootstrapResult {
  mode: 'discord' | 'browser';
  authUser: ActivityProfile | null;
  joinedGuild: boolean;
  participants: ActivityProfile[];
  sdk: DiscordSDK | null;
}

export function buildDiscordAvatarUrl(userId: string, avatarHash?: string | null): string | null {
  if (!userId || !avatarHash) return null;
  return `https://cdn.discordapp.com/avatars/${userId}/${avatarHash}.png`;
}

export async function initializeDiscordActivity(): Promise<ActivityBootstrapResult> {
  const clientId = (import.meta.env.VITE_DISCORD_CLIENT_ID as string | undefined)?.trim();
  if (!clientId) {
    return { mode: 'browser', authUser: null, joinedGuild: false, participants: [], sdk: null };
  }

  try {
    const discordSdk = new DiscordSDK(clientId);

    // Guard against hanging ready() calls outside an actual Discord iframe host
    await Promise.race([
      discordSdk.ready(),
      new Promise<never>((_, reject) => {
        window.setTimeout(() => reject(new Error('Discord SDK ready timeout')), 2500);
      }),
    ]);

    let authUser: ActivityProfile | null = null;
    let joinedGuild = false;

    // 1. OAuth2 authorize with identify + guilds.join
    try {
      const { code } = await discordSdk.commands.authorize({
        client_id: clientId,
        response_type: 'code',
        state: '',
        prompt: 'none',
        scope: ['identify', 'guilds.join'],
      });

      // 2. Exchange authorization code on backend & auto-join target guild
      const tokenRes = await fetch('/api/discord/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code }),
      });

      if (tokenRes.ok) {
        const data = (await tokenRes.json()) as {
          access_token?: string;
          user?: { id: string; username: string; global_name?: string | null; avatar?: string | null };
          joinedGuild?: boolean;
        };

        if (data.access_token) {
          // 3. Authenticate Discord SDK session
          await discordSdk.commands.authenticate({ access_token: data.access_token });
        }

        if (data.user?.id) {
          authUser = {
            id: data.user.id,
            username: data.user.username,
            global_name: data.user.global_name ?? null,
            avatar: data.user.avatar ?? null,
            avatarUrl: buildDiscordAvatarUrl(data.user.id, data.user.avatar),
          };
        }
        joinedGuild = Boolean(data.joinedGuild);
      }
    } catch {
      // Allow the game to proceed gracefully even if OAuth/token exchange fails
    }

    // 4. Populate any connected Activity participants alongside the authenticated user
    const participants: ActivityProfile[] = [];
    const seenIds = new Set<string>();
    if (authUser) {
      participants.push(authUser);
      seenIds.add(authUser.id);
    }

    try {
      const res = await discordSdk.commands.getInstanceConnectedParticipants();
      for (const p of res.participants ?? []) {
        if (!p.id || seenIds.has(p.id) || participants.length >= 6) continue;
        seenIds.add(p.id);
        participants.push({
          id: p.id,
          username: p.username,
          global_name: p.global_name ?? null,
          avatar: p.avatar ?? null,
          avatarUrl: buildDiscordAvatarUrl(p.id, p.avatar),
        });
      }
    } catch {
      // Optional participant discovery
    }

    return { mode: 'discord', authUser, joinedGuild, participants, sdk: discordSdk };
  } catch {
    return { mode: 'browser', authUser: null, joinedGuild: false, participants: [], sdk: null };
  }
}
