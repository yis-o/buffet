# Buffet client

Works today: one local web page with a home screen, a chat session view, a sessions panel behind the hamburger, Send and Stop, and a status pill (signed in / waiting for a free slot / working / signed out). The Bun server streams engine text and tool events as they arrive and claims the free session with the same shared code as `tools/probe.ts`.

Works today: the token comes from the normal Freebuff sign-in through the `cli/` helpers (keychain, then saved credentials), and from the `FREEBUFF_TOKEN` environment variable when those are not usable.

Sessions are saved on this PC as one JSON file per session in `.data/sessions` inside this `client` folder, next to `server.ts`. The folder is created on demand and is listed in `client/.gitignore`. Each session keeps its project folder, title, messages, tool events, the model it last ran on, and the engine conversation state. The chosen model is saved per session, so a saved session reopens on the model it used. A refresh or a server restart keeps the chat. "New session" starts a fresh engine conversation. A running job keeps going when another session is opened, and Stop stops only that session's job. If an old session has no saved engine state (for example a chat that was signed out), the reply says so before it starts a new conversation.

Works today: the composer model chip opens a menu of models from `/api/models`. The menu marks free models, has a tick on the chosen one, and saves the choice in localStorage. When signed in, the list comes from the Freebuff account model catalog; when signed out or the catalog is unavailable, the page shows a small fixed free list. The chosen model goes to `/api/chat`; a missing model uses DeepSeek V4.1 Flash, and a model the account may not use gives a 400 error without starting a run. A pick saved before the account catalog still resolves through its compiled id. If the saved pick is gone from the list, the reply falls back to the default model and says so.

Not done yet: there is no sign-in page inside the app, so a missing token only shows a dim signed-out line; there is no file browser; no live prompt has been sent from this workspace.

## Run on Windows

In PowerShell, from your repo folder (`D:\FreeBuff\freebuff-fork`):

```powershell
git fetch origin
git switch -c buffet-client origin/buffet-client   # first time only
# if the branch already exists on your PC: git switch buffet-client ; git pull
bun install
bun tools/probe.ts          # once, to sign in to Freebuff (or set FREEBUFF_TOKEN)
bun buffet/client/server.ts
```

Then open `http://127.0.0.1:4321` in Chrome for the full-size page.
For your phone, open the URL printed as `On your Wi-Fi (phone): http://<PC-IP>:4321` on the same Wi-Fi. Both devices must be on the same network.

- Host and port: the server listens on all network interfaces by default (`BUFFET_CLIENT_HOST`, default `0.0.0.0`) on port 4321 (`BUFFET_CLIENT_PORT`). To keep it on the PC only, set `BUFFET_CLIENT_HOST=127.0.0.1`.
- Windows Firewall may ask to allow Bun on the network the first time. Allow it on Private networks, or your phone cannot connect.
- Optional password lock (off by default): set `BUFFET_PASSWORD` before starting, for example in PowerShell `$env:BUFFET_PASSWORD="your password"; bun buffet/client/server.ts`. The page then asks for that password at `/login` once, and every route needs the sign-in cookie. Leave it unset to skip the login step.
- Saved sessions live in the `client` folder under `.data\sessions` (one `.json` file per session). Delete that folder to clear all saved history.
