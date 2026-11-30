import { useEffect, useState } from 'react';
import {
  type ColumnOrderState,
  type OnChangeFn,
  type VisibilityState,
  functionalUpdate,
} from '@tanstack/react-table';

type ColumnLayout = readonly { readonly id: string; readonly fixed: boolean }[];
interface Preferences {
  readonly order: readonly string[];
  readonly hidden: readonly string[];
  readonly shown: readonly string[];
}

const defaultPreferences: Preferences = { order: [], hidden: [], shown: [] };
const noHiddenColumns: readonly string[] = [];

function stringIds(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string')
    : [];
}

function readPreferences(key: string | undefined): Preferences {
  if (key === undefined) return defaultPreferences;
  try {
    const stored = localStorage.getItem(key);
    if (stored === null) return defaultPreferences;
    const value: unknown = JSON.parse(stored);
    if (value && typeof value === 'object') {
      return {
        order: stringIds('order' in value ? value.order : undefined),
        hidden: stringIds('hidden' in value ? value.hidden : undefined),
        shown: stringIds('shown' in value ? value.shown : undefined),
      };
    }
  } catch {
    // 存储被禁用或旧值已损坏时，仍可在本页配置列。
  }
  return defaultPreferences;
}

function resolveLayout(
  columns: ColumnLayout,
  preferences: Preferences,
  defaultHidden: readonly string[],
) {
  const allowed = new Set(
    columns.flatMap(({ id, fixed }) => (fixed ? [] : [id])),
  );
  const ordered = [...new Set([...preferences.order, ...allowed])].filter(
    (id) => allowed.has(id),
  );
  let index = 0;
  return {
    // 固定结构列保留声明位置，只交换可配置列占用的位置。
    columnOrder: preferences.order.length
      ? columns.map(({ id, fixed }) => (fixed ? id : ordered[index++]))
      : [],
    columnVisibility: Object.fromEntries(
      [
        ...defaultHidden.map((id) => [id, false] as const),
        ...preferences.hidden.map((id) => [id, false] as const),
        ...preferences.shown.map((id) => [id, true] as const),
      ].filter(([id]) => allowed.has(id)),
    ),
    allowed,
  };
}

export function useColumnPreferences(
  key: string | undefined,
  columns: ColumnLayout,
  defaultHidden: readonly string[] = noHiddenColumns,
) {
  const [preferences, setPreferences] = useState(() => readPreferences(key));
  useEffect(() => {
    if (key === undefined || preferences === defaultPreferences) return;
    try {
      if (
        preferences.order.length ||
        preferences.hidden.length ||
        preferences.shown.length
      ) {
        localStorage.setItem(key, JSON.stringify(preferences));
      } else {
        localStorage.removeItem(key);
      }
    } catch {
      // 当前页面的设置仍可生效。
    }
  }, [key, preferences]);

  const { columnOrder, columnVisibility } = resolveLayout(
    columns,
    preferences,
    defaultHidden,
  );
  const onColumnOrderChange: OnChangeFn<ColumnOrderState> = (updater) => {
    setPreferences((current) => {
      const { columnOrder, allowed } = resolveLayout(
        columns,
        current,
        defaultHidden,
      );
      return {
        ...current,
        order: functionalUpdate(updater, columnOrder).filter((id) =>
          allowed.has(id),
        ),
      };
    });
  };
  const onColumnVisibilityChange: OnChangeFn<VisibilityState> = (updater) => {
    setPreferences((current) => {
      const { columnVisibility, allowed } = resolveLayout(
        columns,
        current,
        defaultHidden,
      );
      const visibility = functionalUpdate(updater, columnVisibility);
      return {
        ...current,
        hidden: Object.keys(visibility).filter(
          (id) =>
            allowed.has(id) &&
            visibility[id] === false &&
            !defaultHidden.includes(id),
        ),
        shown: defaultHidden.filter(
          (id) => allowed.has(id) && visibility[id] === true,
        ),
      };
    });
  };
  return {
    columnOrder,
    columnVisibility,
    onColumnOrderChange,
    onColumnVisibilityChange,
  };
}
