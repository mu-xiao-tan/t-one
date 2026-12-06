import { useLocale, useTranslation } from '@nocobase/i18n/client';

const byteUnits = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const;
const bitUnits = ['agentTelemetry.bit', 'agentTelemetry.kilobit', 'agentTelemetry.megabit', 'agentTelemetry.gigabit', 'agentTelemetry.terabit', 'agentTelemetry.petabit'] as const;

function scale(value: number, base: number, last: number) {
  let index = 0;
  while (value >= base && index < last) {
    index += 1;
    value /= base;
  }
  return { value, index };
}

export function useTelemetryFormat() {
  const { locale } = useLocale();
  const { t } = useTranslation();
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const unknown = t('hostAgents.monitoring.unknown');
  const bytes = (value: number | null | undefined) => {
    if (value == null) return unknown;
    const scaled = scale(value, 1024, byteUnits.length - 1);
    return t('agentTelemetry.bytes', { value: number.format(scaled.value), unit: byteUnits[scaled.index] });
  };
  return {
    number: (value: number | null | undefined) => value == null ? unknown : number.format(value),
    percent: (value: number | null | undefined) => value == null ? unknown : percent.format(value / 100),
    bytes,
    rate: (value: number | null | undefined) => value == null ? unknown : t('agentTelemetry.rateValue', { value: bytes(value) }),
    link: (value: number | null | undefined) => {
      if (value == null) return unknown;
      const scaled = scale(value, 1000, bitUnits.length - 1);
      return t('agentTelemetry.linkValue', { value: number.format(scaled.value), unit: t(bitUnits[scaled.index]) });
    },
  };
}
