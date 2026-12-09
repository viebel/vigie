# Vigie

A *vigie* is a lookout: the sailor in the crow’s nest who keeps watch over everything.
Vigie is a small local web app that keeps watch over the projects on your machine:

- **Dev servers**: see which ones are running, start, stop and restart them, and follow their output live.
- **Git**: branch, changes and ahead/behind for every repository; browse diffs and history; commit the files you pick; fetch, pull and push.
- **Vercel**: for every project deployed on Vercel, whether the pushed code is in production, still deploying, or failed. Vigie uses the account of the Vercel CLI (`vercel login`); nothing to configure.

It looks and behaves like a desktop app (sidebar, toolbar, segmented tabs, light and dark mode), and Chrome can install it as one, with its own window and Dock icon.

No dependencies: Node.js and one HTML page, nothing to install or build.

## Requirements

- macOS (it relies on `lsof`, `ps` and `zsh`).
- Node.js 26 or later.
- Optional: [Caddy](https://caddyserver.com), to reach each project, and Vigie itself, at a `https://<name>.localhost` address.

## Setup

```bash
git clone https://github.com/viebel/vigie.git
cd vigie
cp projects.example.json projects.json   # then edit it
node server.mjs                           # http://localhost:3999
```

`projects.json` lists your projects. It stays out of the repository and is re-read on every request, so changes apply without a restart.

```json
{
  "root": "~/projects",
  "projects": [
    { "name": "my-next-app", "servers": [{ "port": 3000, "host": "my-next-app.localhost", "cmd": "npm run dev" }] },
    { "name": "a-library" }
  ]
}
```

- `root` is the folder holding the projects. A project lives in `root/<name>`, unless it sets `dir`.
- Each server has a fixed `port`, the `host` it is served at, and the `cmd` that starts it. A project with several servers gives each one a `name`.
- A project without `servers` only gets the git part.

Give every project its own fixed port in its `dev` script (for example `next dev -p 3000`), so that it always lands where Vigie expects it.

### Names in `.localhost` with Caddy

Browsers send every `*.localhost` name to your own machine, so no `/etc/hosts` editing is needed. Caddy maps each name to its port and serves it over HTTPS with a local certificate:

```
vigie.localhost {
	reverse_proxy localhost:3999
}

my-next-app.localhost {
	reverse_proxy localhost:3000
}
```

```bash
brew install caddy
caddy trust                 # trust Caddy's local certificate authority (asks for your password)
brew services start caddy
```

### Keep it running

To start Vigie at login and restart it if it stops, save this as `~/Library/LaunchAgents/local.vigie.plist`, with your own paths:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>local.vigie</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>/path/to/vigie/server.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>/path/to/vigie</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/path/to/vigie/logs/vigie.log</string>
  <key>StandardErrorPath</key><string>/path/to/vigie/logs/vigie.log</string>
</dict>
</plist>
```

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.vigie.plist
launchctl kickstart -k gui/$(id -u)/local.vigie   # restart after changing server.mjs or lib/
```

Then open `https://vigie.localhost` in Chrome and choose **Install Vigie** from the menu.

## How it behaves

- **One dev server per folder.** Two dev servers on the same folder corrupt each other’s build. Vigie refuses to start a server when another process from the same folder is already listening on a different port, and flags it with a button to stop it.
- **Stopping is precise.** From the listening process, Vigie walks up the parents that work in the project folder, then stops that branch and everything below it. It never touches the terminal shell a server was started from, a process from another folder, or itself.
- **Servers it starts run detached** through a login shell (`zsh -lc`), so they survive a restart of Vigie. Their output goes to `logs/`.
- **A commit contains only the files you tick**, and the server accepts only paths that appear in the current `git status`.

## Security

Vigie starts processes and writes to your repositories, so:

- it listens on `127.0.0.1` only;
- it rejects any `Host` header other than `localhost`, `127.0.0.1` or `vigie.localhost`, which blocks DNS rebinding;
- every action (`POST`) requires an `X-Vigie: 1` header, which another site cannot send without a CORS permission Vigie never grants;
- it runs only the commands written in `projects.json`, never one sent by the page.

## License

MIT, see [LICENSE](LICENSE).
