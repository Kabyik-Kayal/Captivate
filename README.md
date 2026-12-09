<p align="center"><img src="build/icon.png" alt="Captivate icon: a gold C with a sliver of stage light" width="120"></p>

<h1 align="center">Captivate</h1>

<p align="center"><strong>Accessible, multilingual surtitles for live theatre.</strong><br>
A Deaf-first caption compiler and offline showtime system for live plays.</p>

<p align="center">
  <img src="screenshots/operator.png" alt="The operator console showing the live cue, the next cue and the cues after it" width="680">
  <img src="screenshots/phone.png" alt="An audience phone showing one caption with a speaker direction bar" width="150">
</p>

Captivate lets a play reach audiences who don't speak its language, and Deaf and hard-of-hearing (D/HoH) audiences, at every show. It turns a rehearsal script into checked, expressive captions, then runs them at every performance on a laptop, a TV or projector, and (optionally) audience phones over local Wi-Fi. No internet and no app install needed for the audience.

## Contents

1. [What it does](#what-it-does)
2. [How it works](#how-it-works)
3. [Quick start](#quick-start)
4. [Using the desktop app](#using-the-desktop-app)
5. [The operator console](#the-operator-console)
6. [The projector view](#the-projector-view)
7. [Audience phones](#audience-phones)
8. [Writing a cue script](#writing-a-cue-script)
9. [The checker](#the-checker)
10. [Authoring from a raw script](#authoring-from-a-raw-script)
11. [Venue setup](#venue-setup)
12. [Speech following](#speech-following)
13. [Command reference](#command-reference)
14. [Project layout and development](#project-layout-and-development)
15. [Built with Claude](#built-with-claude)

## What it does

- **Cue scripts.** A plain-text format for captions: speakers with colours, stage zones (audience left/right), deliveries (whisper, shout, sung), and described sound cues such as `~ [OFFSTAGE_LEFT] iron gate slams`.
- **Checker.** Every cue is checked before curtain: line length and reading speed per language, 7:1 colour contrast, line wrapping, zones and more.
- **Authoring.** Turns a raw play script (`.docx`, `.txt`, `.md`, `.fountain`, `.pdf`) into a draft cue script with headless Claude Code. Translations are always written as drafts for a human to approve.
- **Showtime.** An operator console, a projector view and phone views, all served from the laptop over local Wi-Fi. Phones follow the operator and show a direction bar so a Deaf viewer knows where to look.
- **Speech follow.** Optional: whisper.cpp listens to the stage and the operator console moves the cues by itself. The operator can take over at any time. Recognised text never reaches audience screens.
- **Desktop app.** A Windows app that wraps all of it in one launcher.

### Principles

1. AI only writes the cue script. Checking and showtime are deterministic and free.
2. Every cue must pass the checker before curtain.
3. Audience-facing text is never raw speech recognition.
4. Design with Deaf and hard-of-hearing (D/HoH) viewers, not just for them.

## How it works

```text
 raw play script             cue script                 checked show
 (.docx .pdf .txt ...)  -->  shows/<name>.cue.txt  -->  (schema + rules)
        |                          ^   |                      |
   npm run author            human edits  npm run check       v
   (headless Claude Code)    + approves   npm run compile   showtime server  (one Node process on the laptop)
                             drafts                          |        |        |
                                                       operator   projector   phones
                                                       console    window      (Wi-Fi, QR code)
                                                            ^
                                                  optional speech follow
                                                  (local whisper.cpp)
```

1. **Author.** `author` reads the raw script and writes a draft cue script. It never rewrites the source-language dialogue, only splits it into cues and lines. Anything unclear goes into `review_flags.md` for a person to answer.
2. **Check.** `check` validates the cue script against the schema and the caption rules. The checker is plain code, so it gives the same answer every time and costs nothing to run.
3. **Show.** The showtime server holds the current cue. The operator moves it with the keyboard (or speech follow moves it), and every connected screen updates within milliseconds. State is saved to disk, so a crash or a restart resumes where the show was.
4. **Audience.** Phones and the projector show only the script text of the current cue, in the language each viewer chose.

## Quick start

Requires Node 22 or later. The desktop app targets Windows.

```powershell
npm install
npm test
npm run app                                    # the desktop app, from source
```

Or without the desktop app:

```powershell
npm run serve -- shows/sample.cue.txt          # then open http://localhost:8080/operator/
```

To get a Windows installer: `npm run app:dist` (output in `release/`). Ready-made installers are on the [Releases](https://github.com/Kabyik-Kayal/Captivate/releases) page; installing needs internet once, to fetch the speech model. `npm run app:pack` builds an unpacked copy in `release/win-unpacked/`.

## Using the desktop app

The launcher is the front door. It checks the show, starts the server, and opens the other windows.

### 1. Choose a show

<p><img src="screenshots/launcher-choose.png" alt="The launcher after choosing the sample show: title, cue count and Start showtime button" width="520"></p>

Click **Open cue script...** to pick a `.cue.txt` (or a compiled `.json`), or **Use the sample show**. The launcher checks the file at once. If it has errors, they are listed with line numbers and **Start showtime** stays disabled; fix them and choose the file again. Warnings are shown but do not block.

The app remembers the last show you opened. Tick **Start from cue 1** to ignore the saved position (by default a show resumes only if it was saved in the last 30 minutes, and then starts in blackout so nothing appears by surprise).

### 2. Start showtime

<p><img src="screenshots/launcher-live.png" alt="The launcher while showtime is running: Operator console, Projector window and Stop showtime buttons, and a QR code for phones" width="520"></p>

Click **Start showtime**. The server listens on port 8080 (or another free port if 8080 is busy). The launcher then shows:

- **Operator console** opens the control window for the person calling the show.
- **Projector window** opens the audience screen. If a second display is connected it goes full screen there.
- **A QR code and address for each network** the laptop is on. Audience phones scan it to open their caption view. If the laptop is on several networks, use the address on the venue Wi-Fi.
- **Stop showtime** closes the show windows and the server, and returns to the show picker. Closing the launcher does the same.

The saved cue position and rehearsal timings are kept in the app data folder (`%APPDATA%\captivate\state`), so shows can live on read-only media. The operator console only accepts connections from this laptop, so nobody in the audience can drive the show. Speech follow is CLI-only for now (`npm run serve -- --follow`).

## The operator console

<p><img src="screenshots/operator.png" alt="The operator console: LIVE panel with a sound cue and a note banner, NEXT panel with a dialogue cue in two languages, THEN list and key hints" width="900"></p>

The operator calls the show from this window. Everything is on the keyboard.

| Area | What it shows |
| --- | --- |
| **LIVE** | The cue the audience is seeing now, its position (`2 / 5`), id, zone, and how long it has been up. A blue banner shows the current operator note. |
| **NEXT** | The cue that comes next, with every language track and the speaker's colour. |
| **THEN** | The cues after that, so you can see what is coming. |
| **Badges** | `DISCONNECTED`, `BLACKOUT`, `NOTE`, `REHEARSAL`, `FOLLOW ...`, the audio level meter, the number of connected screens and the clock. |

| Key | Action |
| --- | --- |
| `Space` or `Right` | Next cue |
| `Backspace` or `Left` | Previous cue |
| `B` | Blackout: hide captions on every screen (press again to bring them back) |
| `/` | Search by cue id, speaker or text, then `Enter` to jump |
| `T` | Send a note that every screen shows until the next cue (empty `Enter` clears it) |
| `R` | Rehearsal mode: records how long each cue stays up, to build a timings file |
| `F` | Speech follow on or off (needs `serve --follow`) |
| `L` | Choose the audio source for speech follow |

Moving by hand always wins over speech follow. Sound cues and important non-speech events appear as their own cue, so the audience reads what they cannot hear.

## The projector view

<p><img src="screenshots/projector.png" alt="The projector view: a speaker name in the cast colour above the Bangla and English text" width="640"></p>

Open it from the launcher, or at `http://localhost:8080/projector/` on any screen that can reach the laptop. It shows black until a cue is live, then the speaker name in their colour and the text of each chosen language (the example above uses `?lang=bn-IN,en-IN`). It reconnects by itself and clears the screen if the connection drops, so stale text is never left up.

| Option | Effect |
| --- | --- |
| `?lang=bn-IN,en-IN` | Up to two languages to show, in order. Defaults to the show's last locale only. |
| `?drafts=1` | Also show tracks that are still drafts (rehearsal only). |
| `?scale=1.4` | Text size multiplier. |
| `?pos=top` | Put the captions at the top instead of the bottom. |
| `F` | Full screen on or off. |
| `+` / `-` | Larger / smaller text (remembered). |
| `P` | Move the captions between top and bottom (remembered). |

## Audience phones

<p><img src="screenshots/phone.png" alt="A phone showing the speaker NANDINI and one caption line, with a direction bar that highlights CENTER" width="240"> <img src="screenshots/phone-settings.png" alt="The phone settings drawer with text size, brightness, text colour and language" width="240"></p>

Phones join the laptop's Wi-Fi, scan the QR code (or type the address), and tap to start. The tap keeps the screen awake for the whole show. Each viewer sees one language at a time and never sees drafts.

- **Direction bar.** `LEFT`, `CENTER` and `RIGHT` light up to show where the current speaker is on stage (audience left and right), so a Deaf viewer knows where to look. Off-stage cues light the side they come from with an "offstage" hint, and overhead sounds light `CENTER` with an "overhead" hint.
- **Settings (the gear).** Text size, brightness, text colour and language. The choices are remembered on the phone.
- **Reconnecting.** If Wi-Fi drops the phone says "reconnecting..." and recovers by itself.

See [Venue setup](#venue-setup) for networks, the firewall rule, the lobby card and the checklist to run before doors.

## Writing a cue script

A cue script is a text file, usually `shows/<name>.cue.txt`. This is `shows/sample.cue.txt`, shortened:

```text
title: Sample show
locales: bn-IN, en-IN

cast:
  NANDINI  #FFD166
  RAJA     #64DFDF  "RAJA (behind screen)"

== Act 1, Scene 2

@RAJA [OFFSTAGE_RIGHT] (low)
bn: তুমি কি কেবলই আলো নিয়ে / খেলা করতে এসেছ, নন্দিনী?
en: Have you come only to play / with light, Nandini?

~ [OFFSTAGE_RIGHT] low brass hum beneath the voice

@NANDINI [CENTER]
bn: আমি তো খেলতে আসিনি।
en: I did not come to play.

! sudden 3-second silence
# a comment, ignored
```

| Line | Meaning |
| --- | --- |
| `title:` and `locales:` | Metadata at the top. The first locale is the show's main language. |
| `cast:` | One speaker per line: `NAME  #RRGGBB  "optional label"`. |
| `== text` | A scene heading, shown to the operator only. |
| `@SPEAKER [ZONE] (delivery)` | Starts a dialogue cue. Zone and delivery are optional; the zone carries over from that speaker's last cue. |
| `bn: text` | A final track for a language. `/` is a line break. At most 2 lines per track. |
| `en~: text` | A draft track. Translations stay drafts until a person approves them. |
| `~ [ZONE] text` | An atmospheric sound cue. Describe meaning and origin, never a bare `[music]`. |
| `! text` | An important non-speech event. |
| `# text` | A comment. |

**Zones** are `LEFT`, `CENTER`, `RIGHT`, `OFFSTAGE_LEFT`, `OFFSTAGE_RIGHT`, `OFFSTAGE` and `OVERHEAD`, always from the audience's point of view. Scripts usually give the actors' stage left and right, which are the opposite: convert actor stage-left to `RIGHT` and actor stage-right to `LEFT`. **Deliveries** are `normal`, `whisper`, `shout`, `sung` and `low`.

## The checker

```powershell
npm run check -- shows/sample.cue.txt
```

Exit code 0 means pass, 1 means errors, 2 means a usage or file problem. Each problem is one line, `path:line  RULE  message`, and warnings carry a `warn:` prefix:

```text
test/fixtures/bad.cue.txt:9  ZONE  unknown zone "UPSTAGE"; allowed: LEFT, CENTER, RIGHT, ...
test/fixtures/bad.cue.txt:13  CAST  speaker Z is not in the cast
test/fixtures/bad.cue.txt:7  CAST  warn: cast member B is never used
test/fixtures/bad.cue.txt:7  CONTRAST  cast B colour #333333 has contrast 1.66:1 on black (min 7:1)
```

| Rule | Checks |
| --- | --- |
| `SCHEMA` | The file parses and matches the show schema. |
| `IDS` | Cue ids are unique. |
| `CAST` | Every speaker is in the cast; unused cast members are warned about. |
| `ZONE` | Zones and deliveries are from the allowed lists. |
| `TRACKS` | Every dialogue cue has a track for every locale. |
| `LINES` | At most 2 lines per track. |
| `LINE_LEN` | Per-language line length in graphemes (en 42, bn and hi 28). |
| `CPS` | Per-language reading speed in graphemes per second (en 17, bn and hi 12). |
| `PYRAMID` | Lines wrap bottom-heavy: the first line is not much longer than the second. |
| `ORPHAN` | No one-word orphan on the second line. |
| `CONTRAST` | Cast colours have at least 7:1 contrast on black. |
| `DISTINCT` | Cast colours are easy to tell apart. |
| `DRAFT` | Warns while a track is still marked as a draft. |

The limits live in `src/check/limits.ts`. A Claude Code hook runs the checker after every cue-script edit and blocks finishing while any `shows/**/*.cue.txt` has errors.

`npm run compile -- shows/x.cue.txt -o x.json` writes the checked show as JSON, which `check` and `serve` also accept. `--timings x.timings.json` applies rehearsal timings recorded with `R` in the operator console.

## Authoring from a raw script

```powershell
npm run author -- scripts/my-play.docx --name my-play
```

This runs headless Claude Code in two passes: first in the role of the `script-parser` subagent to write `shows/my-play.cue.txt`, then in the role of the `caption-editor` subagent to fix every checker diagnostic. The rules it follows are in `CLAUDE.md`: never invent or paraphrase source dialogue, write translations as drafts only, convert actor-relative directions to audience-relative zones, and log every doubt in `review_flags.md` instead of guessing. Raw scripts live in `scripts/`, which is gitignored because they may be copyrighted.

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

The Windows installer offers this on an "Optional components" page (both ticked by default; a silent `/S` install gets both): speech following (whisper.cpp plus the `small` model, about 475 MB, into `%LOCALAPPDATA%\Captivate\whisper`) and ffmpeg (about 37 MB, into `%LOCALAPPDATA%\Captivate\ffmpeg`, only needed by `transcribe`). Downloads are checksum-verified and anything already there is skipped. Running from source, do it by hand:

```powershell
powershell -ExecutionPolicy Bypass -File build/setup-deps.ps1
```

`small` (about 470 MB on disk, about 1 GB of RAM while running) is the recommended size. `ggml-base.bin` is roughly half the size and faster, but mishears much more, especially Bangla. To use another model, pass `--whisper-model <path>` to `serve` or `--model <path>` to `transcribe`.

### Check a recording first

Before relying on it, find out whether following would work on a recording of the play (any audio or video file; needs `ffmpeg`, installed by the installer or on the PATH):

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

## Command reference

| Command | What it does |
| --- | --- |
| `npm run app` | Build and run the desktop app from source. |
| `npm run app:pack` | Unpacked Windows app in `release/win-unpacked/`. |
| `npm run app:dist` | Windows installer in `release/`. |
| `npm run check -- <file>` | Check a `.cue.txt` (or compiled `.json`). Exit 0 pass, 1 errors, 2 usage. |
| `npm run compile -- <in.cue.txt> [-o out.json] [--timings t.json]` | Compile a cue script to JSON. |
| `npm run author -- <script> [--name <show>]` | Raw play script to `shows/<name>.cue.txt` with headless Claude Code. |
| `npm run serve -- <show> [--port 8080] [--host 0.0.0.0] [--operator-token <t>] [--state <path>] [--resume \| --fresh]` | Start showtime from the command line. |
| `npm run serve -- <show> --follow [...]` | Showtime with speech follow. See [Speech following](#speech-following). |
| `npm run qr -- <show> [--ip <addr>] [--ssid <name>] [-o lobby.html]` | Phone URL, QR code and a printable lobby card. |
| `npm run transcribe -- <recording> [--show <show>]` | Transcribe a recording with whisper.cpp and replay it against a show. |
| `npm run align -- <show> <whisper.json>` | Replay an existing whisper transcript against a show. |
| `npm run soak -- --url ws://<ip>:8080/ws --clients 20 --minutes 60` | Load test with simulated phones. |
| `npm test` | Run the test suite (vitest). |
| `npm run typecheck` | Type-check with `tsc --noEmit`. |
| `npm run build` | Compile TypeScript to `dist/` (needed by the desktop app). |

## Project layout and development

```text
src/format/parse-cue.ts   cue-script parser
src/schema.ts             Zod schema: zones, deliveries, show shape
src/check/                one file per checker rule
src/serve/                showtime server: engine, state, websocket, static files
src/follow/               speech follow: live following, aligner, whisper client, replay
src/app/session.ts        what the desktop app calls to check and start a show
web/operator|projector|phone|shared   the browser views
app/                      Electron main process, preload and launcher window
build/icon.png            app icon
shows/                    cue scripts (committed)
scripts/  docs/           raw play scripts and local notes (gitignored)
tools/                    author, soak test
test/                     vitest tests
.claude/                  subagents and hooks
```

Run `npm test` and `npm run typecheck` before committing. The server is plain Node with `ws` for WebSockets, and the browser views are plain JavaScript with no build step. The desktop app is a thin Electron shell around the same server code.

## Built with Claude

Captivate was built with Claude Code. The repo includes two Claude Code subagents (`script-parser`, `caption-editor`) and hooks that run the checker after every cue-script edit and block finishing while any show has errors (`.claude/`). `CLAUDE.md` holds the caption authoring rules. The authoring command drives Claude Code headlessly, and the checker keeps its output honest.

## License

[MIT](LICENSE)
