import { z } from 'zod';

export const retentionHour = 3_600;
export const retentionDay = 24 * retentionHour;
const maxAge = 365 * retentionDay;

export const retentionSchema = z.array(z.strictObject({
  maxAgeSeconds: z.number().int().min(retentionHour).max(maxAge),
  bucketSeconds: z.number().int().min(5).max(retentionDay),
})).min(2).max(8).superRefine((tiers, ctx) => {
  for (const [i, tier] of tiers.entries()) {
    const previous = tiers[i - 1];
    const hours = i === 0;
    if (tier.maxAgeSeconds % (hours ? retentionHour : retentionDay) !== 0 ||
      tier.maxAgeSeconds % tier.bucketSeconds !== 0 || retentionDay % tier.bucketSeconds !== 0 ||
      (hours ? tier.maxAgeSeconds > retentionDay || tier.bucketSeconds > 60 : tier.bucketSeconds < 60) ||
      (previous && (tier.maxAgeSeconds <= previous.maxAgeSeconds || tier.bucketSeconds < previous.bucketSeconds || tier.bucketSeconds % previous.bucketSeconds !== 0))) {
      ctx.addIssue({ code: 'custom', path: [i], message: 'Retention ages must increase and buckets must nest. Second buckets are limited to the first 24 hours.' });
    }
  }
});

export type RetentionTier = z.infer<typeof retentionSchema>[number];
export const checkRetentionSchema = retentionSchema.refine((tiers) => tiers[0].bucketSeconds >= 10, { path: [0], message: 'Independent check buckets must be at least 10 seconds.' });
export type MonitoringRetention = readonly RetentionTier[];

export const defaultRetention: MonitoringRetention = [
  { maxAgeSeconds: retentionDay, bucketSeconds: 10 },
  { maxAgeSeconds: 7 * retentionDay, bucketSeconds: 60 },
  { maxAgeSeconds: 30 * retentionDay, bucketSeconds: 3_600 },
  { maxAgeSeconds: maxAge, bucketSeconds: 86_400 },
];
