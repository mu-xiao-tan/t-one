import { z } from 'zod';
import type { InventoryField } from './inventory.js';

export const inventoryQueryLimits = { depth: 3, nodes: 16, relationIds: 20, text: 120, encoded: 4800 } as const;
export const inventoryComparisonOperators = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte'] as const;
export const inventoryTextOperators = ['contains', 'excludes'] as const;
export const inventoryRelationOperators = ['in', 'notIn'] as const;
const booleanOperators = ['is'] as const;
const noOperators = [] as const;

export const inventoryExpiryBuckets = ['upcoming', 'today', 'expired', 'reminders', 'missing'] as const;
export type InventoryExpiryBucket = (typeof inventoryExpiryBuckets)[number];

const field = z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,59}$/u);
const condition = z.union([
  z.strictObject({ field, op: z.enum(inventoryTextOperators), value: z.string().trim().min(1).max(inventoryQueryLimits.text) }),
  z.strictObject({ field, op: z.enum(inventoryComparisonOperators), value: z.union([z.number(), z.iso.date()]) }),
  z.strictObject({ field, op: z.enum(inventoryRelationOperators), value: z.array(z.string().regex(/^[a-z0-9_-]{1,64}$/iu)).min(1).max(inventoryQueryLimits.relationIds) }),
  z.strictObject({ field, op: z.enum(booleanOperators), value: z.boolean() }),
]);

export type InventoryCondition = z.infer<typeof condition>;
export type InventoryConditionGroup = { op: 'and' | 'or'; conditions: (InventoryCondition | InventoryConditionGroup)[] };

const groupSchema: z.ZodType<InventoryConditionGroup> = z.strictObject({
  op: z.enum(['and', 'or']),
  get conditions() { return z.array(z.union([condition, groupSchema])).min(1).max(inventoryQueryLimits.nodes); },
});

export function parseInventoryConditions(encoded: string): InventoryConditionGroup | undefined {
  if (encoded.length > inventoryQueryLimits.encoded) return undefined;
  let decoded: unknown;
  try { decoded = JSON.parse(encoded); } catch { return undefined; }
  // 先检查深度与节点数，避免递归解析任意深的 URL 输入。
  let nodes = 0;
  function bounded(node: unknown, depth: number): boolean {
    if (++nodes > inventoryQueryLimits.nodes || !node || typeof node !== 'object') return false;
    if (!('conditions' in node)) return true;
    return depth <= inventoryQueryLimits.depth && Array.isArray(node.conditions) &&
      node.conditions.length <= inventoryQueryLimits.nodes &&
      node.conditions.every((child: unknown) => bounded(child, depth + 1));
  }
  if (!bounded(decoded, 1)) return undefined;
  return groupSchema.safeParse(decoded).data;
}

export function inventoryConditionOperators({ key, type }: InventoryField) {
  if (key === 'logoUrl') return noOperators;
  switch (type) {
    case 'text': case 'url': case 'multiline': return inventoryTextOperators;
    case 'date': case 'number': case 'integer': return inventoryComparisonOperators;
    case 'relation': return inventoryRelationOperators;
    case 'boolean': return booleanOperators;
    default: return noOperators;
  }
}

export function inventorySortableField({ type, multiple }: InventoryField): boolean {
  return type !== 'ips' && type !== 'multiline' && !multiple;
}
