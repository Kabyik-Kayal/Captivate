import { z } from 'zod';

export const SCHEMA_VERSION = '0.1.0';

export const ZONES = [
  'LEFT',
  'CENTER',
  'RIGHT',
  'OFFSTAGE_LEFT',
  'OFFSTAGE_RIGHT',
  'OFFSTAGE',
  'OVERHEAD',
] as const;
export type Zone = (typeof ZONES)[number];

export const DELIVERIES = ['normal', 'whisper', 'shout', 'sung', 'low'] as const;
export type Delivery = (typeof DELIVERIES)[number];

export const DURATION_SOURCES = ['estimate', 'rehearsal'] as const;

const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'expected #RRGGBB');

export const zoneSchema = z.enum(ZONES);
export const deliverySchema = z.enum(DELIVERIES);

export const trackSchema = z.object({
  lines: z
    .array(z.string().refine((s) => s.trim().length > 0, 'line must not be blank'))
    .min(1, 'at least one line is required'),
  draft: z.boolean().optional(),
});

export const castMemberSchema = z.object({
  color: hexColor,
  label: z.string().optional(),
});

const baseCue = {
  id: z.string().regex(/^C\d{4}[a-z]*$/, 'expected id like C0001 or C0042a'),
  scene: z.string().optional(),
  durationSec: z.number().positive(),
  durationSource: z.enum(DURATION_SOURCES),
};

export const dialogueCueSchema = z.object({
  ...baseCue,
  type: z.literal('dialogue'),
  speaker: z.string().min(1),
  zone: zoneSchema,
  delivery: deliverySchema,
  tracks: z.record(z.string(), trackSchema),
});

// Sound and event cues carry a single `text` string (not per-locale tracks).
export const soundCueSchema = z.object({
  ...baseCue,
  type: z.literal('sound'),
  zone: zoneSchema.optional(),
  text: z.string().min(1),
});

export const eventCueSchema = z.object({
  ...baseCue,
  type: z.literal('event'),
  text: z.string().min(1),
});

export const cueSchema = z.discriminatedUnion('type', [
  dialogueCueSchema,
  soundCueSchema,
  eventCueSchema,
]);

export const showSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  production: z.object({
    title: z.string(),
    locales: z.array(z.string().min(1)).min(1),
    cast: z.record(z.string(), castMemberSchema),
  }),
  cues: z.array(cueSchema),
});

export type Track = z.infer<typeof trackSchema>;
export type CastMember = z.infer<typeof castMemberSchema>;
export type DialogueCue = z.infer<typeof dialogueCueSchema>;
export type SoundCue = z.infer<typeof soundCueSchema>;
export type EventCue = z.infer<typeof eventCueSchema>;
export type Cue = z.infer<typeof cueSchema>;
export type Show = z.infer<typeof showSchema>;
