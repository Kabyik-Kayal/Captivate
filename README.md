# Captivate

Accessible, multilingual surtitles for live theatre. Captivate is a Deaf-first caption compiler and offline showtime system for live plays. It lets a play reach audiences who don't speak its language, and Deaf and hard-of-hearing (D/HoH) audiences, at every show. It turns a rehearsal script into checked, expressive captions, then runs them at every performance on a laptop, a TV or projector, and (optionally) audience phones over local Wi-Fi. No internet and no app install needed.

## Status

v0.1 MVP in progress: cue-script format, show schema and the deterministic caption checker.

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
