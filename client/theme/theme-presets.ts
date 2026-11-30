export const themePresets = [
  { id: 'compact', labelKey: 'appearance.themes.compact' },
  { id: 'default', labelKey: 'appearance.themes.default' },
  { id: 'ledger', labelKey: 'appearance.themes.ledger' },
  { id: 'blueprint', labelKey: 'appearance.themes.blueprint' },
  { id: 'archive', labelKey: 'appearance.themes.archive' },
  { id: 'steel', labelKey: 'appearance.themes.steel' },
] as const;

export type ThemePresetId = (typeof themePresets)[number]['id'];
export const defaultThemePreset: ThemePresetId = 'compact';
