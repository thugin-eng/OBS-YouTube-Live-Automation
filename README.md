# OBS YouTube Live Automation

Start one YouTube livestream per launch from Windows with OBS Studio and Microsoft Edge. You decide when to end it. The controller never schedules a stop or starts another broadcast on its own.

The controller uses Playwright to work with English-language YouTube Studio and OBS WebSocket to control the encoder. It checks the Game field and horizontal streaming settings. Set the broadcast title, description, thumbnail, privacy and stream key yourself. Changes to Studio can break the automation.

## First run on Windows

Install Node.js 22.4 or newer (a current LTS is recommended), Microsoft Edge and 64-bit OBS Studio with WebSocket support. Use a writable folder and a normal Windows account. Open the game yourself.

1. Run **SETUP-NEW-PC.cmd**. It installs dependencies and creates config.json from config.example.json if missing.
2. Edit **config.json** in a text editor. Fill in channelId (the 24-character ID starting with UC), managedChannelName (display name), and gameTitle (the exact game in Studio). Check the OBS installation path. Leave browserPath empty for automatic Edge detection.
3. Run **OPEN-OBS.cmd**. The launcher copies the installed OBS program into obs-portable on first use. Allow space for this copy. Set obsProfileName and obsSceneCollection in config.json to match the portable window.
4. In portable OBS, add your capture source and check video and audio. Under Settings > Stream, choose YouTube RTMPS and enter the matching key in OBS only. Under Tools > WebSocket Server Settings, enable authentication and set port 4457. The script reads the local portable OBS password.
5. Run **CHECK-OBS.cmd**. This checks connectivity, profile, collection and an enabled scene source. Check the preview yourself for a black screen.
6. Run **LOGIN-FIRST.cmd**. Sign in to the correct channel in the dedicated Edge window. Check that Studio uses English, the Gaming category, the correct stream key and auto-start. Select Private for the first test. Close all dedicated Edge windows.

## Start and end a livestream

1. Open Command Prompt in the project folder. Run `node Start-Live.mjs --check-studio` to check Studio. This may edit the game field without starting a broadcast.
2. Verify the channel, stream key and privacy yourself. The controller cannot confirm which channel owns the key.
3. Run **START-LIVE-AUTOMATION.cmd** to go live. Keep Edge open until Studio confirms the broadcast. If startup fails after OBS starts, the controller attempts to stop its output. Check both windows if you see an error.
4. Once live, click **End stream** in YouTube Studio whenever you are ready. Confirm, then click **Stop Streaming** in OBS if still active. Verify both have stopped. Closing the command window or browser alone does not end a confirmed broadcast.
5. Close the dedicated Edge window. Run the launcher again only when you want a new broadcast.

## Two channels

Extract the clean source into two separate folders before setup. Configure each independently with different IDs, stream keys, profile names and WebSocket ports (for example 4457 and 4458). Match each port to obsWebSocketUrl in its folder. Test each channel separately, then start each controller. Never copy a signed-in browser profile between folders.

## Privacy and maintenance

Keep config.json, profiles, logs, obs-portable and node_modules local. Never upload a working installation. Share only the source and blank template. Remove identifying information from logs before requesting help. The portable copy does not automatically follow updates to installed OBS.

## License

MIT for the project source. OBS Studio, Edge and Playwright retain their respective licenses.
