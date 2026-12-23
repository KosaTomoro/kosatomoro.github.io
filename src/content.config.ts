import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';
import { categoryNames } from './lib/categories';
import { charCount, limits } from './lib/content-schema';
import { isCalendarDate } from './lib/dates';

// Date-only strings stay in the author's calendar rather than the build host's timezone.
const calendarDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式为 YYYY-MM-DD')
  .refine(isCalendarDate, '日期不存在');
// Lengths count characters as a reader does (src/lib/content-schema.ts), so one Chinese character is one.
const shortText = (max: number, label: string) => z.string().min(1)
  .refine((value) => charCount(value) <= max, `${label}不能超过 ${max} 个字`);

const blog = defineCollection({
  loader: glob({
    base: './src/content/blog',
    pattern: '**/*.md',
    generateId: ({ entry }) => entry.replace(/\.md$/, ''),
  }),
  schema: z.object({
    title: shortText(limits.post.title.zh, '标题'),
    description: shortText(limits.post.description.zh, '简介'),
    date: calendarDate,
    updated: calendarDate.optional(),
    category: z.enum(categoryNames),
    // A tag becomes a URL segment and an output directory, so characters that would break either are refused here.
    tags: z.array(z.string().trim().min(1).regex(/^[^/\\#?%]+$/, '标签不能包含 / \\ # ? %')
      .refine((tag) => charCount(tag) <= limits.post.tag, `每个标签不能超过 ${limits.post.tag} 个字`))
      .max(limits.post.tags, `标签不能超过 ${limits.post.tags} 个`).default([]),
    draft: z.boolean().default(true),
  }),
});

// English translations share their filename with the Chinese source. Metadata
// such as publication date, category and tags always comes from that source.
const translations = defineCollection({
  loader: glob({ base: './src/content/en', pattern: '*.md', generateId: ({ entry }) => entry.replace(/\.md$/, '') }),
  schema: z.object({
    title: shortText(limits.post.title.en, '英文标题'),
    description: shortText(limits.post.description.en, '英文简介'),
    draft: z.boolean().default(true),
  }),
});

export const collections = { blog, translations };
