import { useTranslation } from '@nocobase/i18n/client';
import { useId, type ReactNode } from 'react';
import { sumHostVolumes } from '../../../shared/host-volume-capacity.js';
import type { MonitoringTelemetry } from './monitoring-model.js';
import { useTelemetryFormat } from './telemetry-format.js';

export function LatestHostTelemetry({ telemetry, windows, stale }: {
  readonly telemetry: MonitoringTelemetry | undefined;
  readonly windows: boolean;
  readonly stale: boolean;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const format = useTelemetryFormat();
  if (!telemetry) return <p className='text-sm text-muted-foreground'>{t('agentTelemetry.unavailable')}</p>;
  if (stale) return <p className='text-sm text-muted-foreground'>{t('agentTelemetry.stale')}</p>;
  const volumeTotal = sumHostVolumes(telemetry.volumes);
  const volumeReadings = ({ totalBytes, usedBytes }: { readonly totalBytes: number; readonly usedBytes: number }): readonly Reading[] => [
    [t('agentTelemetry.used'), format.bytes(usedBytes)], [t('agentTelemetry.total'), format.bytes(totalBytes)],
    [t('agentTelemetry.usedPercent'), format.percent(100 * usedBytes / totalBytes)],
  ];
  return (
    <section aria-labelledby={headingId} className='flex min-w-0 flex-col gap-2'>
      <h6 id={headingId} className='text-sm font-medium'>{t('agentTelemetry.latest')}</h6>
      <div className='grid min-w-0 gap-2 md:grid-cols-2'>
        <div className='min-w-0 rounded-md border p-3'>
          <h6 className='mb-2 text-sm font-medium'>{t('agentTelemetry.load')}</h6>
          {windows ? <p className='text-sm text-muted-foreground'>{t('agentTelemetry.windowsLoad')}</p> : (
            <Readings values={[
              [t('agentTelemetry.load1'), format.number(telemetry.load?.one)],
              [t('agentTelemetry.load5'), format.number(telemetry.load?.five)],
              [t('agentTelemetry.load15'), format.number(telemetry.load?.fifteen)],
            ]} />
          )}
        </div>
        <ReadingGroup label={t('agentTelemetry.volumes')} rows={telemetry.volumes} values={volumeReadings}
          summary={volumeTotal && { label: t('agentTelemetry.volumeTotal'), values: volumeReadings(volumeTotal) }} />
        <ReadingGroup label={t('agentTelemetry.interfaces')} rows={telemetry.interfaces} values={(row) => [
          [t('agentTelemetry.rxRate'), format.rate(row.rxBytesPerSecond)], [t('agentTelemetry.txRate'), format.rate(row.txBytesPerSecond)],
          [t('agentTelemetry.rxBytes'), format.bytes(row.rxBytes)], [t('agentTelemetry.txBytes'), format.bytes(row.txBytes)],
          [t('agentTelemetry.rxLink'), format.link(row.rxLinkBitsPerSecond)], [t('agentTelemetry.txLink'), format.link(row.txLinkBitsPerSecond)],
        ]} />
        <ReadingGroup label={t('agentTelemetry.diskIo')} rows={telemetry.diskIo} values={(row) => [
          [t('agentTelemetry.read'), format.rate(row.readBytesPerSecond)], [t('agentTelemetry.write'), format.rate(row.writeBytesPerSecond)],
        ]} />
      </div>
    </section>
  );
}

type Reading = readonly [label: string, value: ReactNode];

function ReadingGroup<T extends { readonly id: string; readonly name: string }>({ label, rows, values, summary }: {
  readonly label: string;
  readonly rows: readonly T[];
  readonly values: (row: T) => readonly Reading[];
  readonly summary?: { readonly label: string; readonly values: readonly Reading[] };
}) {
  const { t } = useTranslation();
  return (
    <div className='min-w-0 rounded-md border p-3'>
      <h6 className='mb-2 text-sm font-medium'>{label}</h6>
      {rows.length ? (
        <ul className='divide-y text-sm'>
          {summary ? <ReadingRow label={summary.label} values={summary.values} /> : null}
          {rows.map((row) => <ReadingRow key={row.id} label={row.name} values={values(row)} />)}
        </ul>
      ) : <p className='text-sm text-muted-foreground'>{t('agentTelemetry.unavailableCategory')}</p>}
    </div>
  );
}

function ReadingRow({ label, values }: { readonly label: string; readonly values: readonly Reading[] }) {
  return (
    <li className='flex min-w-0 flex-col gap-1 py-2 first:pt-0 last:pb-0'>
      <p className='font-medium wrap-anywhere'>{label}</p>
      <Readings values={values} />
    </li>
  );
}

function Readings({ values }: { readonly values: readonly Reading[] }) {
  return (
    <dl className='grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1 text-sm'>
      {values.map(([label, value]) => (
        <div key={label} className='col-span-2 grid grid-cols-subgrid'>
          <dt className='text-muted-foreground wrap-anywhere'>{label}</dt>
          <dd className='text-right tabular-nums'>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
