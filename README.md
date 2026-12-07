# DuoChat OBS

DuoChat combines Twitch and YouTube live chat in one transparent OBS Browser Source. Twitch messages show the sender’s @login. YouTube messages show a red YouTube play logo and the sender’s display name.

[Give the setup to an AI agent](AGENTS.md) · [Download for Windows x64](https://github.com/harrychafercook-sys/duochat-obs/releases/latest)

![DuoChat OBS overlay with sample Twitch and YouTube messages on a Starting Soon scene](docs/duochat-obs-preview.png)

## Run on Windows

1. Extract `DuoChat-OBS-Windows-x64.zip`.
2. Open **DuoChat OBS** and double-click **Start DuoChat.cmd**. The ZIP includes Node.js and the app’s dependencies. DuoChat opens at `http://127.0.0.1:45817`.
3. Keep the launcher window open while you stream. Press **Ctrl+C** in the window to stop it.

## Connect your channels

The setup page has a **Connect** button for each service. Set up the OAuth apps once before using the buttons. Approve access in your regular browser. DuoChat saves the sign-in locally and reconnects on the next launch.

### Twitch

1. In the [Twitch Developer Console](https://dev.twitch.tv/console/apps), register an application. Select **Public** as the client type and use `http://localhost:45817/oauth/twitch` as its OAuth redirect URL.
2. In DuoChat, paste the app’s **Client ID** into Twitch’s **App registration** and save.
3. Click **Connect** and sign in as the broadcaster whose chat you want to show.

### YouTube

1. [Enable YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com) in your Google Cloud project.
2. Configure the [OAuth consent screen](https://console.cloud.google.com/auth/overview). If your app is in Testing, add the Google account you’ll use under **Audience → Test users**. Google’s Testing mode can require you to reconnect after seven days.
3. Under [Clients](https://console.cloud.google.com/auth/clients), create a **Desktop app** OAuth client and download its JSON. Import it under YouTube’s **App registration and stream** in DuoChat and save.
4. Click **Connect** and select the YouTube channel that owns the live broadcast. DuoChat looks for an active broadcast with live chat enabled. Enter a **Live video URL** if you want to pick a specific broadcast. Clear the field to return to automatic discovery.

## Add the source in OBS

With OBS open and its WebSocket server available, run **Add DuoChat to OBS.cmd** from the portable folder, or `npm run obs:install` from source. It starts DuoChat if needed and adds the source to the active program scene. To target a different scene, pass `--scene "Scene Name"` to the launcher or use `npm run obs:install -- --scene "Scene Name"`.

For manual setup:

1. In your scene, add a **Browser** source from **Sources → +**.
2. Paste `http://127.0.0.1:45817/overlay` into **URL**. Start with **460** Width and **600** Height.
3. Open the source's **Properties** and adjust **Width** and **Height** to change how lines wrap and how many recent messages fit. Drag the source in the scene preview to move it. Dragging a corner handle scales the whole source.
4. In the [DuoChat setup page](http://127.0.0.1:45817/), adjust **Chat font size** from 10 to 48 px and select **Apply font size**. Open OBS sources and the sample preview update immediately. To override the font for one OBS source, append `:root { --duochat-font-size: 24px; }` to its **Custom CSS**.
5. Move the **Card transparency** slider to fade the card backgrounds. For these controls inside OBS, add a **Custom Browser Dock** pointing to `http://127.0.0.1:45817/?view=appearance`.

Use **Open sample** in the setup page to test both styles before connecting your accounts. For an OBS test, use `http://127.0.0.1:45817/overlay?demo=1` in a test scene. The regular overlay stays transparent until chat arrives and clears messages after 45 seconds.

## Name filter

The built-in filter blocks common slurs and offensive terms in names on both platforms, including some common character substitutions. Add blocked terms or handles one per line. Terms match within a normalized name, so short terms can also block unrelated names. Filter changes remove matching rows already on screen.

Enable **Hide all YouTube display names** to show “YouTube viewer” on every permitted YouTube message. The filter applies to what DuoChat displays in OBS. It does not moderate the platform’s chat or filter the message text.

## Local data and development

OAuth credentials and tokens are kept in your OS user profile, under `%LOCALAPPDATA%\DuoChat OBS\settings.json` on Windows. Keep that settings file private. Disconnect in DuoChat to remove a saved token and clear that platform’s overlay rows. Revoke the app on Twitch or Google if you also want the provider to withdraw its grant. Chat rows are held in memory for the overlay.

With Node.js 22.14 or later, run `npm ci` and `npm start` from the source directory. Run `npm test` for local tests. On Windows, run `powershell -File scripts/package-windows.ps1` to build the portable ZIP in `dist`.

## License

DuoChat OBS is available under the [MIT License](LICENSE).

The platform marks come from the [Twitch brand kit](https://brand.twitch.com/) and the [YouTube Icon brand kit](https://brand.youtube/youtube-icon/). They remain trademarks of their respective owners.
