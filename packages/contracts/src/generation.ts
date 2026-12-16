import { z } from 'zod';

const text = (max: number) => z.string().trim().min(1).max(max)
  .refine((value) => !/[\uD800-\uDFFF\uFFFE\uFFFF]/u.test(value) &&
    [...value].every((character) => character >= ' ' || ['\t', '\n', '\r'].includes(character)));

export const themeColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const designSchema = z.strictObject({
  title: text(120),
  description: text(350),
  tags: z.array(text(24)).min(1).max(5),
  instructions: text(1000),
  themeColor: themeColorSchema,
  mechanic: text(600),
  controls: text(400),
  objective: text(400),
  scoring: text(400),
  win: text(400),
  lose: text(400),
  asset: z.strictObject({ id: z.uuid(), use: text(300) }).nullable(),
}).refine((design) => new Set(design.tags).size === design.tags.length, { path: ['tags'] });

export type GameDesign = z.infer<typeof designSchema>;
export type Diagnostic = { code: string; line: number | null; column: number | null; message: string };

export const maxGameBytes = 64 * 1024;
