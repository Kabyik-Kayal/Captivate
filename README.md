<p align="center"><img src="build/icon.png" alt="Captivate icon: a theatre stage with a caption panel" width="140"></p>

# Captivate

Accessible, multilingual surtitles for live theatre. Captivate is a Deaf-first caption compiler and offline showtime system for live plays. It lets a play reach audiences who don't speak its language, and Deaf and hard-of-hearing (D/HoH) audiences, at every show. It turns a rehearsal script into checked, expressive captions, then runs them at every performance on a laptop, a TV or projector, and (optionally) audience phones over local Wi-Fi. No internet and no app install needed.

## What it does

- **Cue scripts.** A plain-text format for captions: speakers with colours, stage zones (audience left/right), deliveries (whisper, shout, sung), and described sound cues such as `~ [OFFSTAGE_LEFT] iron gate slams`.
- **Checker.** Every cue is checked before curtain: line length and reading speed per language, 7:1 colour contrast, line wrapping, zones, and more. `npm run check -- shows/sample.cue.txt`.
- **Authoring.** `npm run author -- <script>` turns a raw play script (`.docx`, `.txt`, `.md`, `.fountain`, `.pdf`) into a draft cue script with headless Claude Code. Translations are written as drafts for a human to approve.
- **Showtime.** An operator console, a projector view and phone views, all served from the laptop over local Wi-Fi. Phones follow the operator and show a direction bar for off-stage sound.
- **Speech follow.** Optional: whisper.cpp listens to the stage and the operator console moves the cues by itself. The operator can take over at any time. Recognised text never reaches audience screens.
- **Desktop app.** A Windows app that wraps all of it in one launcher.

## Status

Working end to end: cue-script format and checker, authoring, showtime server and views, speech follow (offline replay and live), and the Windows desktop app. Tested on Windows; the showtime server and CLI are plain Node and should run elsewhere.

## Quick start

Requires Node 22 or later.

```
npm install
npm test
npm run app                                    # desktop app, from source
npm run serve -- shows/sample.cue.txt          # or the command line: then open http://localhost:8080/operator/
```

## Desktop app

<p><img src="build/icon.png" alt="" width="64" align="left" hspace="12">Captivate runs as a Windows desktop app: pick a cue script, start showtime, and open the operator console and projector window from one launcher. It shows a QR code for each LAN address so phones can join. The projector window goes full screen on a second display when there is one.</p>

```
npm run app         # build and run the app from source
npm run app:pack    # unpacked app in release/win-unpacked
npm run app:dist    # Windows installer in release/
```

The saved cue position and rehearsal timings are kept in the app data folder (`%APPDATA%\captivate\state`), so shows can live on read-only media. The operator console is reachable from this laptop only. Speech follow is still CLI-only (`npm run serve -- --follow`). The app icon source is `build/icon.svg`.

## Commands

| Command | What it does |
| --- | --- |
| `npm run check -- <file>` | Check a `.cue.txt` (or compiled `.json`). Exit 0 pass, 1 errors, 2 usage. |
| `npm run compile -- <in.cue.txt> [-o out.json]` | Compile a cue script to JSON. |
| `npm run author -- <script> [--name <show>]` | Raw play script to `shows/<name>.cue.txt` via headless Claude Code. |
| `npm run serve -- <show> [--follow]` | Start showtime. |
| `npm run qr -- <show> [-o lobby.html]` | Phone URL, QR code and printable lobby card. |
| `npm run soak -- --url ws://<ip>:8080/ws --clients 20` | Load test with simulated phones. |
| `npm run transcribe -- <recording>` / `npm run align -- <show> <whisper.json>` | Replay a recording against a show to see whether speech follow would work. |

## Built with Claude

Captivate was built with Claude Code. The repo includes two Claude Code subagents (`script-parser`, `caption-editor`) and hooks that run the checker after every cue-script edit and block finishing while any show has errors (`.claude/`). `CLAUDE.md` holds the caption authoring rules.

## Principles

1. AI only writes the cue script. Checking and showtime are deterministic and free.
2. Every cue must pass the checker before curtain.
3. Audience-facing text is never raw speech recognition.
4. Design with Deaf and hard-of-hearing (D/HoH) viewers, not just for them.

## Venue setup

Phones connect to the showtime laptop over local Wi-Fi. No internet is needed, but the phones and the laptop must share a network.

### Pick a network

| Phones | Network |
| --- | --- |
| 0 (projector only) | None. Open `/projector/` on the laptop. |
| up to 8 | Windows Mobile Hotspot on the laptop (Settings > Network > Mobile hotspot). |
| about 10 | A phone hotspot (the laptop joins it; keep the phone plugged in). |
| about 30 | A borrowed router with the WAN cable unplugged. Laptop on its LAN. |

### Checklist

1. Join the laptop to that network and give it a fixed IP (static address, or a DHCP reservation on the router). Do not use `.local` names; many phones cannot resolve them.
2. Set the network profile to Private (Settings > Network > Properties). Windows blocks inbound connections on Public networks.
3. Allow inbound TCP 8080 on the Private profile, once, in an administrator PowerShell:

   ```powershell
   New-NetFirewallRule -DisplayName "Captivate 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow -Profile Private
   ```

4. Start the show: `npm run serve -- shows/<name>.cue.txt` (it prints the `Phone:` URL for each LAN address).
5. Make the lobby card and print it (A5 or A4, black and white is fine):

   ```
   npm run qr -- shows/<name>.cue.txt --ssid "<wifi name>" -o lobby.html
   ```

   Pass `--ip <addr>` if the laptop has several addresses and the first is wrong. Open `lobby.html` in a browser and print it.
6. The card tells the audience: join the Wi-Fi, turn mobile data OFF (phones drop a Wi-Fi network that has no internet), scan the code or type the address, tap to start. Say the same from the stage or in the programme.
7. Before doors, test with 2 or 3 phones (different brands if possible): captions follow the operator, the direction bar moves, the screen stays on, and switching airplane mode on and off shows "reconnecting…" and then recovers.
8. During the tech rehearsal run the soak test while the operator calls the show (or let it drive): `npm run soak -- --url ws://<laptop-ip>:8080/ws --clients 20 --minutes 60`. It passes when no client falls behind and p95 latency stays under 300 ms. Use `--drive 5` to press next every 5 seconds yourself (add `--token <t>` if you started `serve` with `--operator-token`).

## Speech following

Captivate can listen to the performance and advance the cues by itself. The captions are always the script text from your cue file; what the speech recogniser hears is shown to the operator only (the "heard:" line in the console) and never reaches the audience. The operator can override at any time: the normal keys always win.

### One-time setup

Speech recognition runs locally with [whisper.cpp](https://github.com/ggml-org/whisper.cpp). Nothing is sent to the internet.

1. Download `whisper-bin-x64.zip` from the official ggml-org/whisper.cpp GitHub releases page and unzip it under `%LOCALAPPDATA%\Captivate\whisper\bin` (so that `whisper-server.exe` and `whisper-cli.exe` are somewhere below that folder, up to three levels down).
2. Download `ggml-small.bin` from huggingface.co/ggerganov/whisper.cpp and put it in `%LOCALAPPDATA%\Captivate\whisper\models`.

`small` (about 470 MB on disk, about 1 GB of RAM while running) is the recommended size. `ggml-base.bin` is roughly half the size and faster, but mishears much more, especially Bangla. To use another model, pass `--whisper-model <path>` to `serve` or `--model <path>` to `transcribe`.

### Check a recording first

Before relying on it, find out whether following would work on a recording of the play (any audio or video file; needs `ffmpeg` on the PATH):

```
npm run transcribe -- clip.mp4 --show shows/x.cue.txt
```

This converts the audio, transcribes it with word timing into `clip.whisper.json`, and replays it against the show, printing each automatic cue move and a summary (cues reached out of the total). Use `--lang en` to follow the show's English track, or `--track <locale>` to pick one. `npm run align -- shows/x.cue.txt clip.whisper.json` replays an existing transcript.

### Run it

```
npm run serve -- shows/x.cue.txt --follow
```

Open the operator console, press `L`, and choose **Tab or screen audio** (in the browser's picker tick *Share tab audio*) or **Microphone**. Then press `F` to start following. The badge beside the other badges shows the state:

- `FOLLOW OFF`: not following (press `F`).
- `FOLLOW IDLE`: listening, but nothing heard yet that matches the script.
- `FOLLOW FOLLOWING`: the heard speech matches the script and the cues are tracking it.
- `FOLLOW LOST`: speech was heard but it no longer matches; the cues stay where they are until it matches again.
- `FOLLOW NO-AUDIO`: no audio is arriving; choose the audio source again with `L`.
- `FOLLOW ERROR`: the recogniser failed; hover the badge for the reason.

The operator keys (next, previous, jump, blackout) always win over following. If it goes wrong, press `F` to stop it and continue by hand.

### Recording a demo video

To show it working on a video of the play, capture three windows in OBS:

1. A window capture of the browser tab playing the video (mute or turn off the site's own subtitles).
2. A window capture of the projector page (`/projector/`) with a **Luma Key** filter on that source, which drops its black background so the captions sit over the video.
3. The operator console in a corner, so viewers can see it is following on its own.

Use the video tab's audio as the console's audio source (`L`, then *Tab or screen audio*).

### Limits

- Bangla recognition with whisper `small` is noticeably weaker than English. Run `transcribe` on a real recording to see how far it gets.
- It only moves forward through the script and does not jump back by itself; go back with the operator keys.
- It needs the script: it aligns what it hears with the cues you wrote. It does not transcribe captions for you.
