<p align="center">
  <img src="assets/icon.svg" width="72" height="72" alt="">
</p>

<h1 align="center">qBittorrent & aria2-web Downloads</h1>

<p align="center">
  Click a magnet link on WatchSoMuch, choose a qBittorrent client and folder, and send it.
  Finished downloads can move to a separate folder automatically.
</p>

## Direct downloads

Open **Servers → aria2-web**. Enter your [aria2-web](https://github.com/noobs1100/aria2-web) address and a key from **API & keys**. Choose a default subfolder or leave it blank for the server default. Add other destinations one per line, such as `Archives` or `Media/Shows`. Select **Save aria2-web**. Use HTTPS to protect the key.

- Right-click an HTTP or HTTPS file link and choose **Download with aria2-web** to start immediately.
- Choose **Download to…** to send it to another saved folder.
- On mobile or browsers without link menus, open **Direct download · aria2-web** in the popup and paste the link. Changing the folder there applies to that download only.

Saving tests the connection first. Use **+ Add server** for more servers and select one default. **Send to server…** routes to another server. Under **Automatic folders**, enter one rule per line such as `zip, rar = Archives`. Explicit folder choices take priority. Right-click submissions show a notification, or a recent status in the popup if notifications fail.

## Downloads and backups

The popup and **Downloads** show active and queued transfers, progress and speed. Use **Pause**, **Resume** or **Cancel**. Cancelling a torrent keeps existing files. The extension checks the selected server for matching torrent hashes or exact active and waiting file URLs. Different signed URLs for the same file can still create duplicates.

Under **Settings → Backups**, choose a password of at least ten characters and export your saved configuration. The AES-GCM encrypted file includes credentials and folder rules. Keep the password separately. Importing replaces saved settings after confirmation. Queues and move history are not part of the backup.

---

## What it does

- Intercepts clicks on every magnet link on WatchSoMuch, including links added later by the AJAX download panel, as well as the **Direct download** / **Torrent** buttons (optional).
- Optionally does the same for magnet links on any other website.
- Supports **multiple qBittorrent servers** in one browser profile. When more than one client is configured, clicking a magnet first asks which client to use.
- Opens a small dialog before adding, showing the release name and asking for:
  - the qBittorrent client,
  - movie or TV show (detected from the page, but changeable),
  - storage location,
  - save folder on the qBittorrent server,
  - category,
  - paused or started immediately.
- Adds the magnet through the qBittorrent WebUI API.
- Supports several WebUI addresses per client and automatically falls back when one cannot be reached.
- Lets each client map a **category or tag** to its own download and finished folders, so anime, 4K, or a specific category can download somewhere else.
- Optionally watches each torrent and calls qBittorrent's **Set location** when it reaches 100%, moving it to that client's finished folder.
- Stores credentials in the browser profile. The add dialog displays server names and paths on the page.

## Requirements

- qBittorrent with **WebUI enabled** and reachable from the browser.
- qBittorrent **5.2+** for API-key authentication (recommended). Older versions can use a username and password.
- Chrome, Edge, Brave, Vivaldi, or another Chromium browser on desktop.
- On iPhone/iPad: **Orion Browser by Kagi**, which can install WebExtensions. Safari cannot install arbitrary extensions.

> The extension talks directly to your qBittorrent servers. It does not use a cloud service and sends no telemetry.

## Install on desktop (Chrome / Edge / Brave)

1. Open `chrome://extensions` (or `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder from this repository.
4. Pin the extension so the toolbar icon is easy to reach.
5. Open the extension's **Settings** page and follow [Configure](#configure) below.

There is no build step. The `extension/` folder is the unpacked extension.

## Install on iPhone / iPad (Orion)

1. Install **Orion Browser** by Kagi from the App Store.
2. Tap **⋯ → Settings**, scroll to the **Extensions** group, and turn on **Chrome extensions** (Firefox extensions can stay off).
3. Download [`dist/watchsomuch-magnet-qbittorrent-1.7.0.zip`](dist/watchsomuch-magnet-qbittorrent-1.7.0.zip) to the device (AirDrop, Files, iCloud Drive, or the GitHub file page).
4. Tap **⋯ → Extensions → +**, choose the file-based extension option, and pick the zip file.

If Orion refuses the zip, unzip it first:

1. In the **Files** app, long-press the zip and choose **Uncompress**.
2. Move the resulting folder into **On My iPhone / iPad → Orion → Extensions**.
3. Open Orion → **⋯ → Extensions → +** and choose that folder (the folder itself, not a file inside it). On some versions you can pick `manifest.json` instead.

Orion on iOS is beta and aggressively suspends background work. The one-minute alarm may not fire while Orion is suspended, so reopen WatchSoMuch or use **Downloads → Check now** to check for finished downloads. Allow Orion to access the local network when iOS asks; otherwise it cannot reach a LAN qBittorrent server.

## Update without losing settings

**Keep the existing extension installed.** The browser stores qBittorrent settings and the aria2-web connection separately from the extension files, under the extension ID in your browser profile.

On desktop, replace the contents of the original unpacked extension folder with the new release. Keep `manifest.json` at the same path. Open the browser's extensions page and click **Reload** on the existing extension. If you loaded this repository's `extension/` folder, pull the update and click **Reload**.

On iPhone or iPad, use an in-place update if Orion offers one. Removing the extension, clearing its data, or installing a separate copy can leave you without your settings. Keep a separate record of your server addresses, credentials and folder rules before reinstalling.

### Building the zip yourself

```bash
npm run package
# or
python3 scripts/package.py
```

The zip is written to `dist/`. Its contents are the files inside `extension/`, with `manifest.json` at the zip root.

## Configure

Open the extension's settings page (toolbar icon → **Settings**).

### 1. qBittorrent clients

In **Servers → qBittorrent**, enter your WebUI address and sign-in details. Select **Test connection**, then **Save settings**. You can start using magnet links with the default folders immediately.

Use **+ Add server** for another qBittorrent instance. Switch servers with the menu at the top of **Servers → qBittorrent** or **Folders**. **Save settings** applies qBittorrent edits across servers. **Settings → Preferences** controls magnet clicks for all servers. **Downloads** shows pending moves and recent results.

Existing settings from older versions are migrated automatically into a single qBittorrent client.

#### Name

A label shown in the client picker, the success screen and the finished-download queue. Use something recognisable, for example `Home server`, `Seedbox`, or `Laptop qBittorrent`.

#### WebUI addresses

Enter one or more full WebUI addresses for **this** client, one per line, including the port:

```text
http://192.168.1.10:8080
http://100.64.0.5:8080
```

- Addresses are tried in order. If the first one cannot be reached, the extension automatically tries the next one. The address that worked is remembered for that client, so later requests skip a dead LAN or VPN endpoint.
- All addresses inside one client should point to the **same** qBittorrent server. This is a failover list. To use several servers, add several clients instead.
- **Test connection** tries the addresses in order and reports which one worked; skipped addresses appear in the result.
- Use addresses the browser can actually reach. Typical combinations are a LAN IP first and a Tailscale/VPN address second, or a local hostname and an IP.
- If qBittorrent runs on the same machine as the browser, `http://127.0.0.1:8080` works.

#### Authentication

**API key (recommended)**

In qBittorrent open **Options → WebUI → API keys**, create a key, and paste it into the extension. This works on qBittorrent 5.2 and newer and avoids the CSRF/session-cookie problems that password logins can hit in background contexts.

**Username and password**

Works with older versions. Some browsers restrict qBittorrent's session cookie for background requests. If login keeps failing, use an API key, or add the browser's IP to qBittorrent's **Bypass authentication for clients** list and choose **No authentication**.

**No authentication**

Only use this when qBittorrent is already configured to bypass authentication for your device.

Click **Test connection** to check the client. A successful test shows the qBittorrent version, WebAPI version, default save path, and categories for that specific client.

#### Storage locations

Open **Folders** for the selected server. Expand **Category and tag folders** to add rules.

Each client has its own locations. Each location has:

| Field | Meaning |
| --- | --- |
| **Name** | Label shown in the add dialog. |
| **Category** | qBittorrent category. Created automatically if missing. Leave blank for none. |
| **Save files to** | Absolute download folder on the qBittorrent machine. Leave blank for qBittorrent's default. |
| **Move finished to** | Absolute folder to move the torrent to after it finishes. Leave blank to keep it where it downloaded. |

Example locations:

- Movies: category `movies`, save `/mnt/media/downloads/movies`, move `/mnt/media/Movies`
- TV: category `tv`, save `/mnt/media/downloads/tv`, move `/mnt/media/TV Shows`

Paths are on the **server**, not the browser device. qBittorrent must be able to create and write those folders. Moving across filesystems makes qBittorrent copy the data, which can be slow.

#### Category and tag folders

Storage locations are the normal way to choose a folder, but sometimes a category or tag needs its own folder. Each client can have any number of folder rules:

| Field | Meaning |
| --- | --- |
| **Match** | `Category` or `Tag`. |
| **Name** | The category or tag value to match, for example `anime`, `4k`, or `tv`. |
| **Save files to** | Download folder used when the rule matches. Leave blank to keep the storage location's folder. |
| **Move finished to** | Finished folder used when the rule matches. Leave blank to keep the storage location's finished folder. |

- In the add dialog, changing the **Category** or **Tags** field applies a matching rule immediately. A matching category wins over a matching tag.
- For example: category `anime` → save `/downloads/anime`, move `/media/Anime`; tag `4k` → save `/downloads/4k`, move `/media/4K`.
- Tags can be edited per torrent in the add dialog. The client's **Tags** value is only the starting value.
- Rules only change the folders; qBittorrent's category is still the value typed in the dialog (and is created if missing).

#### Defaults and per-client behaviour

- Pick the default movie and TV storage locations for the client.
- **Move finished downloads** enables the one-minute completion check for that client.
- **Tags** are applied to every torrent added through that client, default `watchsomuch`.

### 2. Global behaviour

- **Ask before adding** is on by default. When more than one client is configured, the client picker always appears first. With **Ask before adding** on, the folder dialog follows. Turn it off to add immediately with the chosen client's defaults after the client picker.
- **Also catch “Direct download”** uses the magnet link when you click Direct Download or Torrent.
- **Also catch magnet links on other websites** extends the same dialog to magnet links outside WatchSoMuch. It is off by default; turn it on if you want one extension for every magnet link.
- **Add paused** sets the default state in the dialog.

## Using it

1. Open a movie or TV episode on WatchSoMuch and load its download panel.
2. Click **Download Magnet** — or any other magnet link on the page. The extension also understands the download panel loaded through AJAX.
3. If you configured more than one qBittorrent client, choose one in the first step.
4. Review the type and folder. Expand **Category and tags** to edit them. A manually entered save folder takes priority over rules until you switch type or location.
5. Click **Add torrent**.
6. After the success screen, use **Open qBittorrent** to inspect the selected server.

The last server you used receives keyboard focus in the picker. With **Ask before adding** off, the picker still appears when more than one client is configured, then the torrent is added immediately with that client's defaults.

With **Also catch magnet links on other websites** enabled, steps 1–6 work the same on any site with ordinary magnet links.

The dialog also appears when the extension is not configured yet, with a shortcut to settings.

## How the finished-download mover works

- On add, if a **Move finished to** path is available (from the storage location or a matching category/tag rule) and moving is enabled for that client, the extension records the torrent's infohash, client and target folder in `chrome.storage.local`.
- An alarm wakes the service worker about once a minute while the browser is open.
- It asks each client for its own pending torrents. Once one is complete (`amount_left` is 0), it calls `POST /api/v2/torrents/setLocation` on that client.
- Successful moves appear under **Downloads → Recent moves**, with the client name.
- If a move fails (bad path, permissions, torrent removed), it is retried a few times, then recorded as failed.

This is intentionally lightweight: it does not need a separate daemon, but it does depend on the browser being open. For a server-side always-on setup, Sonarr/Radarr or qBittorrent's own category paths are a better fit.

## Troubleshooting

**“Could not reach …”**

- Check the WebUI port and that **WebUI → Web User Interface** is enabled for the client you picked.
- Bind the WebUI to `0.0.0.0` (or the LAN interface), not only `127.0.0.1`, if the browser is on another device.
- Check the firewall on the qBittorrent machine and that the device is on the same LAN/VPN.
- If **Host header validation** is enabled in qBittorrent, add the address you use to the allowed list or disable validation.

**“No configured address worked for …”**

- The error names the client and lists every address that was tried. Open Settings and use that client's **Test connection**; it reports which address worked and which were skipped.
- Put the address that normally works first, and make sure each fallback address reaches the same qBittorrent server.
- If a LAN address is only available at home, leave it first and add a Tailscale/VPN address second. When the LAN address stops responding, the extension tries the next one after about 10 seconds.
- If two clients are easy to confuse, rename them in Settings.

**HTTP 401 / “rejected the API key”**

- Create a fresh key under **Options → WebUI → API keys** for that client and paste it without extra spaces.
- Older qBittorrent versions do not support API keys; switch to username and password or no authentication.

**HTTP 403 / login succeeds but the next request fails**

- This is usually the session cookie or CSRF check. Prefer an API key.
- As a fallback, enable qBittorrent's bypass list for the device and use **No authentication**.

**qBittorrent says “Fails” when adding**

- The save path probably does not exist or is not writable by qBittorrent.
- The category may be invalid on older versions. Leave the category blank and try again.
- Check the qBittorrent log (**View → Log**) for the exact reason.

**Auto-move never happens**

- Confirm **Move finished downloads** is on for that client and the storage location or matching category/tag rule has a **Move finished to** path.
- Keep the browser open long enough for the alarm to run.
- Check **Downloads**: pending items show the client and target path, failures appear inline.
- The path must exist on the qBittorrent server and be writable.

**The client picker does not appear**

- It only appears when more than one client is configured. With one client, the folder dialog opens directly (or the torrent is added immediately if **Ask before adding** is off).
- Open Settings and check the **Configured** pill. A client needs an address plus either an API key, both username and password, or **No authentication**.

**The dialog does not appear on WatchSoMuch**

- Reload the page after installing the extension.
- The site occasionally changes domains. Add the current domain to `content_scripts[].matches` in `extension/manifest.json` and reload the extension.
- If a different userscript or extension also intercepts magnet clicks, disable it temporarily.

## Security notes

- API keys and usernames/passwords are stored in the browser's extension-local storage (`chrome.storage.local`), not synced to a cloud account. They are still plaintext on disk, like most browser credentials.
- The extension requests broad host permissions so it can reach qBittorrent servers at arbitrary LAN/VPN addresses. It only contacts the configured server addresses, plus the pages it is injected into.
- The content script is present on all sites so the “other websites” option can work, but it ignores magnet links everywhere except WatchSoMuch until you enable that option.
- The content script never receives credentials. Client names, addresses, storage folders and defaults are exposed to it so it can render the picker and the dialog.
- Prefer an API key over a password, and prefer a VPN/Tailscale address over exposing the qBittorrent WebUI to the public internet.
- Do not expose the WebUI publicly without HTTPS and qBittorrent's own authentication.

## Project layout

```text
extension/
  manifest.json      MV3 manifest
  background.js      qBittorrent clients, add flow, finished-mover alarm
  content.js         magnet interception + client picker + add dialog
  content.css        dialog styles (scoped under #wsm2qb-root)
  options.html/js/css
  popup.html/js/css
  lib/config.js      shared settings schema/defaults and client helpers
  lib/magnet.js      magnet parsing + infohash normalization
  icons/             generated PNG icons
scripts/
  make_icons.py      dependency-free PNG icon generator
  package.py         builds dist/*.zip for Orion/sideloading
tests/               node:test suites
dist/                packaged zips
```

## Development

```bash
npm test          # unit tests (config + background + magnet + manifest checks)
npm run icons     # regenerate extension/icons/*.png
npm run package   # build dist/watchsomuch-magnet-qbittorrent-<version>.zip
```

The unit tests and packaging scripts need only Node.js and Python 3.

For the optional browser test, install Playwright Core and Chromium, then run the following from the project root.

```bash
npm install --no-save --package-lock=false playwright-core
npx playwright-core install chromium
node tests/ui-smoke.cjs
```

The test loads the extension in a fresh profile with a simulated WatchSoMuch page and qBittorrent responses. Pass an unpacked release directory as the first argument to test a ZIP after extraction. Set `CHROMIUM_PATH` to use an existing Chromium executable.

Run `node tests/aria-live.cjs /path/to/aria2-web` with aria2c installed for an isolated local integration test.

Run `node tests/upgrade.cjs` with the same Playwright setup and `unzip` installed to check that an upgrade from the packaged 1.5.0 release preserves both clients' settings in a temporary Chromium profile.

## Known limitations

- WatchSoMuch only by default. Enable **Also catch magnet links on other websites** in the options to intercept them everywhere; the WatchSoMuch-specific Direct Download / Torrent buttons remain limited to WatchSoMuch.
- Only qBittorrent is supported. Transmission, Deluge and other clients are not.
- It adds whole torrents; it does not pick individual files inside a torrent.
- TV/movie detection is heuristic, based on the URL, heading, and magnet name.
- Moving finished files depends on the browser staying open and on qBittorrent's `setLocation` API.
- Site markup changes can break interception; reloading the extension after updating `manifest.json` is required for domain changes.

## License

No license has been added yet.
