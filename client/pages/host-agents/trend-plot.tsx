import { LineChart, type LineSeriesOption } from 'echarts/charts';
import {
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
  type GridComponentOption,
  type TooltipComponentOption,
} from 'echarts/components';
import {
  init,
  use as registerCharts,
  type ComposeOption,
  type EChartsType,
} from 'echarts/core';
import { SVGRenderer } from 'echarts/renderers';
import { useEffect, useMemo, useRef } from 'react';

registerCharts([
  LineChart,
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
  SVGRenderer,
]);

type TrendOption = ComposeOption<
  LineSeriesOption | GridComponentOption | TooltipComponentOption
>;

const trendStrokes = [
  { color: 'var(--chart-1)', type: 'solid' },
  { color: 'var(--chart-2)', type: 'dashed' },
  { color: 'var(--chart-4)', type: 'dotted' },
] as const;

export function TrendPlot({
  start,
  end,
  maximum,
  series,
  at,
  compact,
  format,
  date,
  sampleDate,
  titleId,
  descriptionId,
}: {
  readonly start: number;
  readonly end: number;
  readonly maximum: number;
  readonly series: readonly {
    index: number;
    label: string;
    data: [number, number | null][];
  }[];
  readonly at?: number;
  readonly compact: boolean;
  readonly format: (value: number) => string;
  readonly date: Intl.DateTimeFormat;
  readonly sampleDate: Intl.DateTimeFormat;
  readonly titleId: string;
  readonly descriptionId: string;
}) {
  const elementRef = useRef<HTMLDivElement>(null);
  const instanceRef = useRef<EChartsType | undefined>(undefined);
  const option = useMemo<TrendOption>(
    () => ({
      animation: false,
      grid: { top: 12, right: 12, bottom: 4, left: 4, containLabel: true },
      xAxis: {
        type: 'time',
        min: start,
        max: end,
        splitNumber: 3,
        axisLabel: {
          color: 'var(--muted-foreground)',
          hideOverlap: true,
          formatter: (value: number) => date.format(value),
        },
        axisLine: { lineStyle: { color: 'var(--border)' } },
        axisTick: { show: false },
        axisPointer: {
          label: { formatter: ({ value }) => sampleDate.format(Number(value)) },
        },
      },
      yAxis: {
        type: 'value',
        min: 0,
        max: maximum,
        splitNumber: 2,
        axisLabel: { color: 'var(--muted-foreground)', formatter: format },
        splitLine: { lineStyle: { color: 'var(--border)' } },
      },
      tooltip: {
        trigger: 'axis',
        confine: true,
        transitionDuration: 0,
        backgroundColor: 'var(--popover)',
        borderColor: 'var(--border)',
        textStyle: { color: 'var(--popover-foreground)' },
        axisPointer: { lineStyle: { color: 'var(--muted-foreground)' } },
        valueFormatter: (value) =>
          typeof value === 'number' && Number.isFinite(value)
            ? format(value)
            : '—',
      },
      series: series.map(({ index, label, data }, position) => {
        const stroke = trendStrokes[index % trendStrokes.length];
        return {
          type: 'line',
          name: label,
          data,
          connectNulls: false,
          emphasis: { disabled: true },
          itemStyle: { color: stroke.color },
          lineStyle: { color: stroke.color, type: stroke.type, width: 2 },
          symbol: (_value, { dataIndex }) =>
            data[dataIndex]?.[1] != null &&
            data[dataIndex - 1]?.[1] == null &&
            data[dataIndex + 1]?.[1] == null
              ? 'circle'
              : 'none',
          symbolSize: 6,
          markLine:
            position === 0 && at !== undefined
              ? {
                  silent: true,
                  animation: false,
                  symbol: 'none',
                  label: { show: false },
                  lineStyle: {
                    color: 'var(--muted-foreground)',
                    type: 'dotted',
                  },
                  data: [{ xAxis: at }],
                }
              : undefined,
        };
      }),
    }),
    [start, end, maximum, series, at, format, date, sampleDate],
  );

  const optionRef = useRef(option);
  useEffect(() => {
    optionRef.current = option;
    instanceRef.current?.setOption(option, { notMerge: true });
  }, [option]);

  useEffect(() => {
    const container = elementRef.current;
    if (!container) return;
    function fit() {
      if (!container?.clientWidth || !container.clientHeight) return;
      if (instanceRef.current) instanceRef.current.resize();
      else {
        instanceRef.current = init(container, undefined, { renderer: 'svg' });
        instanceRef.current.setOption(optionRef.current);
      }
    }
    fit();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(fit);
    observer?.observe(container);
    if (!observer) window.addEventListener('resize', fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', fit);
      instanceRef.current?.dispose();
      instanceRef.current = undefined;
    };
  }, []);

  return (
    <div
      role='img'
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className={compact ? 'h-36 min-w-0' : 'h-52 min-w-0'}
    >
      <div ref={elementRef} className='h-full w-full' aria-hidden='true' />
    </div>
  );
}
