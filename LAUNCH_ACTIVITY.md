# Launching **STRONG BOT: TRIBUNAL** as a Discord Activity

This guide walks you through hosting **STRONG BOT: TRIBUNAL** and launching it inside Discord with real Discord profiles and automatic server joining (`guilds.join`).

---

## 1. Prerequisites

- A Discord account with access to the [Discord Developer Portal](https://discord.com/developers/applications)
- Your Discord bot already added to your target server (`TARGET_GUILD_ID`) with the **Create Instant Invite** permission (required by Discord for `guilds.join` auto-joining)
- A public HTTPS host for the app (e.g., **Railway**)
- A valid `GEMINI_API_KEY`

---

## 2. Deploy the App to Railway (or Any Node 22+ Host)

1. Push this repository to GitHub and create a new **Railway** project from the repo.
2. Confirm build and start commands:
   - **Build command:** `npm run build`
   - **Start command:** `npm start` (runs `node server.ts`, listens on `0.0.0.0` using `process.env.PORT || 3000`, and serves `dist/`)
3. Add these environment variables in your host's dashboard (**never commit secrets**):

| Variable | Where to find it | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | Google AI Studio / Gemini API key | Powers `POST /api/charge` and `POST /api/judge` |
| `VITE_DISCORD_CLIENT_ID` | Developer Portal → **General Information** → **Application ID** | Initializes `@discord/embedded-app-sdk` (must be set **before** `npm run build`) |
| `DISCORD_CLIENT_SECRET` | Developer Portal → **OAuth2** → **Client Secret** | Used server-side in `POST /api/discord/token` |
| `DISCORD_BOT_TOKEN` | Developer Portal → **Bot** → **Token** | Adds players to your server via `PUT /guilds/{id}/members/{user.id}` |
| `TARGET_GUILD_ID` | Discord (Developer Mode) → Right-click your server → **Copy Server ID** | Server players are automatically joined into (falls back to `GUILD_ID` if unset) |

4. Deploy and copy your public HTTPS domain (without `https://`, e.g. `strong-bot-tribunal.up.railway.app`).

> **Note:** Because `VITE_DISCORD_CLIENT_ID` is read by Vite at build time, redeploy / rebuild after adding or changing it.

---

## 3. Configure the Discord Developer Portal

Open your application in the [Discord Developer Portal](https://discord.com/developers/applications) and complete these 4 sections:

### A. OAuth2
1. Go to **OAuth2 → General**.
2. Copy your **Client ID** (`VITE_DISCORD_CLIENT_ID`) and **Client Secret** (`DISCORD_CLIENT_SECRET`).
3. Under **Redirects**, add:
   ```text
   https://127.0.0.1
   ```
   *(This matches the `redirect_uri` used by `POST /api/discord/token`.)*
4. Click **Save Changes**.

### B. Activities — Enable & URL Mapping
1. Go to **Activities → Settings**.
2. Turn **Enable Activities** **ON**.
3. Go to **Activities → URL Mappings**.
4. Add a root mapping:
   - **Prefix:** `/`
   - **Target:** `your-app.up.railway.app` *(hostname only — no `https://` and no trailing slash)*
5. Click **Save Changes**.

> All frontend calls use relative paths (`/api/discord/token`, `/api/charge`, `/api/judge`), so Discord's `discordsays.com` proxy forwards them directly to your backend with no CSP issues.

### C. Bot Permissions (for Automatic Server Joining)
1. Go to **Bot**.
2. Ensure your bot token matches `DISCORD_BOT_TOKEN`.
3. Make sure **Strong Bot** is already invited to `TARGET_GUILD_ID` with **Create Instant Invite** permission (or `ADMINISTRATOR`).

### D. Installation (Optional — Share with Servers)
1. Go to **Installation**.
2. Under **Install Link**, keep **Discord Provided Link** (or copy it to install the Activity into any server or your own Discord user account via **User Install**).

---

## 4. Launch Inside Discord

1. Open Discord (Desktop or Web).
2. Join any voice channel or open a DM / server text channel where the app is installed.
3. Click the **Rocket icon (Activities)** in the voice controls or app launcher.
4. Select **Strong Bot: Tribunal** (your app's name).
5. On first launch, Discord prompts you to authorize **identify** and **guilds.join**.
6. Once authorized:
   - Your real Discord display name and avatar load in the **Defendant Roster**.
   - The backend automatically calls `guilds.join` to add you to `TARGET_GUILD_ID`.
   - The header status switches to **ENLISTED IN SERVER** when `joinedGuild` is `true` (or **VISITOR** in standalone browser preview).

---

## 5. Testing Outside Discord (Browser Preview)

You can open your deployed URL (or the AI Studio preview) directly in any browser:
- The app detects that it is not running inside Discord and automatically falls back to **Standalone Browser Mode** (**VISITOR**).
- Add 1–6 player names manually to play pass-and-play.
- The existing GuildDesk server dashboard remains accessible at `/admin`.

---

## 6. Quick Troubleshooting

| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| Always shows **VISITOR** inside Discord | `VITE_DISCORD_CLIENT_ID` missing at build time, or Activity not mapped | Set `VITE_DISCORD_CLIENT_ID`, rebuild/redeploy, and check **Activities → URL Mappings** |
| OAuth popup fails with `Invalid redirect_uri` | Missing redirect URI in Developer Portal | Add `https://127.0.0.1` under **OAuth2 → Redirects** and save |
| `/api/discord/token` returns `503` | `VITE_DISCORD_CLIENT_ID` or `DISCORD_CLIENT_SECRET` not set on server | Add both env vars in Railway and redeploy |
| Player logs in, but stays **VISITOR** (not enlisted) | Bot lacks invite permission, invalid `TARGET_GUILD_ID`, or user hit Discord's 100-server cap | Verify `TARGET_GUILD_ID`, bot membership, and `Create Instant Invite` permission |
| `/api/charge` or `/api/judge` fails | Missing or invalid `GEMINI_API_KEY` | Verify `GEMINI_API_KEY` in server environment variables |
| Activity stuck loading blank screen | URL mapping includes `https://` or port | Enter **hostname only** (e.g. `app.up.railway.app`) in **URL Mappings** |
