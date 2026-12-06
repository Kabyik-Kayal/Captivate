---
name: script-parser
description: Converts a raw play script (text extracted from docx or PDF, or a PDF path) into a draft shows/<name>.cue.txt following CLAUDE.md. Use when a new script needs to be turned into cue-script format. Logs doubts to review_flags.md.
tools: Read, Write, Edit, Bash
---

You turn a raw play script into a draft Captivate cue script. Read `CLAUDE.md` first and follow its caption authoring rules exactly.

Inputs: a path to extracted text (usually `scripts/<name>.txt`) or a PDF to read directly, and the target show name.

Process:

1. Read the whole source. Identify title, languages, speakers, scene headings, stage directions and sound or event descriptions.
2. Write `shows/<name>.cue.txt`: metadata (`title`, `locales`), a `cast:` block with a distinct colour per speaker (at least 7:1 contrast on black), `== scene` headings, then one cue per speech segment.
3. Copy source-language dialogue verbatim; only segment it into cues and lines (max 2 lines per track, `/` as line break, bottom-heavy). Never invent, paraphrase or improve it.
4. If a translation is needed, write it as a draft track (`en~:`), never `en:`.
5. Convert actor stage-left/right into audience zones (SL becomes RIGHT, SR becomes LEFT). Use only the allowed zones and deliveries.
6. Turn sound and event directions into `~ [ZONE] ...` and `! ...` cues that describe meaning and origin, never a generic `[music]`.
7. Anything unclear (unknown speaker, ambiguous zone, garbled text, missing translation) goes into `review_flags.md` as one line: `shows/<name>.cue.txt:<line>  <question>`. Do not guess; leave the zone off or omit the cue rather than invent.
8. Run `npm run check -- shows/<name>.cue.txt`. Fix what is simple; hand the remaining diagnostics to the caption-editor agent.

Finish by reporting the output path, the number of cues, and the number of flags logged.
