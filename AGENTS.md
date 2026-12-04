# DuoChat OBS setup for agents

When asked to install this project, carry out the build, launch, and scene setup on the streamer's OBS machine. Use the currently active program scene unless the user names a scene. Keep the user's scenes, sources, and source transforms intact.

## Build and add the overlay

1. Check for Node.js 22.14 or later and OBS Studio 28 or later with Browser Source support. From a source checkout, run `npm ci` and `npm test`. On Windows x64, the [portable release](https://github.com/harrychafercook-sys/duochat-obs/releases/latest) includes Node.js and the production dependencies. From source, `powershell -File scripts/package-windows.ps1` builds the same ZIP locally.
2. Open OBS Studio if it is closed. With OBS running, run `npm run obs:install`. For a named scene, run `npm run obs:install -- --scene "Scene Name"`. In the portable folder, run `Add DuoChat to OBS.cmd` with the same optional `--scene` argument. The installer starts the local companion if needed, adds the Browser Source, and verifies that OBS reports it in the scene. It can be run again without duplicating the source.
3. If the installer cannot connect, check **Tools → WebSocket Server Settings** in OBS. For a WebSocket installation, keep authentication enabled and use the currently configured password. The installer reads the local OBS WebSocket configuration directly. For a nonstandard OBS configuration path, set `DUOCHAT_OBS_CONFIG` to that file. For a custom port, set `DUOCHAT_OBS_PORT`. Keep credentials out of command arguments, output, and commits.
4. If WebSocket is unavailable and you can control the OBS interface, add **DuoChat OBS** as a **Browser** source using `http://127.0.0.1:45817/overlay`, width `460`, height `600`, and **Local file** off. Start the companion with `npm start` in a persistent background process or **Start DuoChat.cmd** in the portable folder. Verify the source using its Properties window. The Browser Source is the OBS integration.
5. Verify that `http://127.0.0.1:45817/api/status` returns success and that the scene contains **DuoChat OBS** with the live overlay URL. Inspect the setup page's sample to verify both platform styles. Keep the demo URL out of the program scene.

## Connect the accounts

1. Open `http://127.0.0.1:45817`. Check the Twitch and YouTube connection statuses before changing registrations. Saved authorizations are reused on launch.
2. Follow the [Twitch and Google registration steps](README.md#connect-your-channels) using app registrations the streamer controls. Save the Twitch Public client ID and import the Google Desktop OAuth JSON through the local setup page. Use the exact Twitch redirect URL shown there. Leave YouTube's video URL blank for automatic broadcast discovery unless a specific stream was requested.
3. Start **Connect** on each configured platform. Hand the browser to the streamer when sign-in, channel selection, or consent is required. Resume when they return. Never ask them to paste passwords, provider tokens, or OAuth secrets into chat.
4. Check connection status. YouTube can report **Waiting for a broadcast** until the streamer goes live with chat enabled. Verify with actual chat messages only when credentials and a live broadcast are available. Report the scene name, the installed source, and any remaining provider prompt or connection error.

The companion must be running while OBS uses the source. Run the installer again or launch DuoChat after a reboot. Store personal OAuth data only through local setup.
