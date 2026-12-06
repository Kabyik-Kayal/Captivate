# Captivate

Cue-script compiler and checker for live theatre captions. Node >= 22, TypeScript ESM, npm.

## Dev notes

Commands:

- `npm test` runs vitest.
- `npm run typecheck` runs `tsc --noEmit`.
- `npm run check -- <file>` checks a `.cue.txt` (or compiled `.json`). Exit 0 pass, 1 errors, 2 usage/IO. Output is `path:line  RULE  message`, warnings prefixed `warn:`.
- `npm run compile -- <in.cue.txt> [-o out.json]` compiles a cue script.
- `npm run author -- <script-path> [--name <show>]` turns a raw play script (`.docx`, `.txt`, `.md`, `.fountain`, `.pdf`) into `shows/<name>.cue.txt` via headless Claude Code.

Layout:

- `src/format/parse-cue.ts` cue-script parser; `src/schema.ts` Zod schema, zones, deliveries; `src/check/` one file per checker rule.
- `shows/` cue scripts (committed). `scripts/` raw source scripts (gitignored, may be copyrighted). `docs/` local only (gitignored, never commit).
- `.claude/agents/` script-parser and caption-editor subagents. `.claude/hooks/` hooks that run the checker after cue edits and at Stop.
- `tools/author.mjs` the author command. `test/` vitest tests.

Commits: atomic, single-line imperative subject, no body.

## Caption authoring rules

Cue script syntax (see `shows/sample.cue.txt`):

```text
title: Show title
locales: bn-IN, en-IN

cast:
  NANDINI  #FFD166
  RAJA     #64DFDF  "RAJA (behind screen)"

== Act 1, Scene 2

@RAJA [OFFSTAGE_RIGHT] (low)
bn: first line / second line
en~: Draft translation / second line

~ [OFFSTAGE_LEFT] iron gate slams
! sudden 3-second silence
# comment, ignored
```

- Top: `key: value` metadata (`title`, `locales`). `cast:` block lists `NAME  #RRGGBB  "optional label"`.
- `== text` is a scene heading (operator only).
- `@SPEAKER [ZONE] (delivery)` starts a dialogue cue; zone and delivery are optional (zone inherits from that speaker's last cue).
- `<lang>: text` is a final track; `<lang>~: text` is a draft track. `/` is a line break. Max 2 lines per track.
- `~ [ZONE] text` is an atmospheric sound cue. `! text` is an important non-speech event. `#` is a comment.

Allowed zones: `LEFT`, `CENTER`, `RIGHT`, `OFFSTAGE_LEFT`, `OFFSTAGE_RIGHT`, `OFFSTAGE`, `OVERHEAD`.
Allowed deliveries: `normal` (default), `whisper`, `shout`, `sung`, `low`.

Rules:

1. Zones are AUDIENCE left/right. Scripts usually give actor stage directions: convert actor SL to RIGHT and actor SR to LEFT (same for OFFSTAGE_*).
2. Never invent, paraphrase, correct or improve source-language dialogue. Only segment it into cues and lines.
3. Any translation is written as a draft track (`en~:`) until a human approves it. Never write a translation as a final `en:` track.
4. Unknown speakers, unclear zones or illegible text go into `review_flags.md` (gitignored) with file, line and the question. Never guess.
5. Sound cues describe meaning and origin, for example `~ [OFFSTAGE_LEFT] iron gate slams`. Never write generic `[music]` or `[sound]`.
6. Cast colours must have contrast of at least 7:1 on black (`#000000`); keep colours distinct from each other.
7. Split long speeches into more cues rather than cutting text; wrap lines bottom-heavy (second line longer than first); avoid a one-word orphan second line.
8. Limits are per locale (`src/check/limits.ts`): en 42 graphemes per line and 17 CPS, bn 28 and 12.
9. After editing any cue script, run `npm run check -- shows/<name>.cue.txt` and fix every error. Warnings should be reviewed. Hooks block you from finishing while any `shows/**/*.cue.txt` has errors.
10. Raw scripts live in `scripts/` (gitignored). Do not copy them elsewhere or commit them.
