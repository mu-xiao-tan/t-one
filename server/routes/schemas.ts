import { z } from 'zod';
import type { ServiceProviderRecord } from '../providers/service-providers.js';

const absoluteHttpUrl = (value: string) => {
  if (!/^https?:\/\/[^/\\?#]/i.test(value)) return false;
  const url = URL.parse(value);
  return !!url?.hostname && !url.username && !url.password;
};

export const serviceProviderInput = z.strictObject({
  name: z.string().trim().min(1).max(120),
  website: z
    .string()
    .trim()
    .max(500)
    .refine(absoluteHttpUrl, {
      message: 'Expected an absolute HTTP(S) URL without credentials.',
    })
    .nullable(),
  notes: z.string().trim().max(2000).nullable(),
});

export const serviceProviderParams = z.object({
  id: z.string().min(1).max(36),
});

export const serviceProviderQuery = z.object({
  q: z.string().trim().max(120).default(''),
  page: z.coerce
    .number()
    .int()
    .min(1)
    .max(Math.floor(Number.MAX_SAFE_INTEGER / 100))
    .default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const serviceProviderResponse: z.ZodType<ServiceProviderRecord> = z
  .object({
    id: z.string(),
    name: z.string(),
    website: z.string().nullable(),
    notes: z.string().nullable(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ ref: 'ServiceProvider' });
