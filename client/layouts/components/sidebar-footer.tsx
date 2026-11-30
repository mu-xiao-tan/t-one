import { useTranslation } from '@nocobase/i18n/client';
import { ArrowUpRight } from 'lucide-react';
import type { ReactElement } from 'react';

import { buttonVariants } from '#components/ui/button';
import { SidebarFooter, useSidebar } from '#components/ui/sidebar';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '#components/ui/tooltip';

import manifest from '../../../package.json' with { type: 'json' };
import { SystemSettingsButton } from './system-settings-button.js';

type SoftwareManifest = {
  readonly name: string;
  readonly displayName?: string;
  readonly version: string;
  readonly homepage?: string;
  readonly repository?: string | { readonly url: string };
};

const { name, displayName, version, homepage, repository }: SoftwareManifest =
  manifest;

const softwareName = displayName?.trim() || name;
const repositoryUrl =
  typeof repository === 'string' ? repository : repository?.url;
const href = webUrl(homepage)?.href ?? repositoryLink(repositoryUrl);

function webUrl(value: string | undefined): URL | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

function repositoryLink(value: string | undefined): string | undefined {
  const url = webUrl(value?.trim().replace(/^git\+/, ''));
  if (!url) return undefined;
  // npm 的 Git 地址可带 .git；页脚跳转到仓库网页。
  url.pathname = url.pathname.replace(/\.git$/, '');
  return url.href;
}

const actionClassName = buttonVariants({
  variant: 'ghost',
  size: 'icon',
  className:
    'hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:border-sidebar-ring focus-visible:ring-sidebar-ring dark:hover:bg-sidebar-accent pointer-coarse:size-[44px]',
});

/** 展开侧栏和手机导航共用的当前软件信息。 */
export function AppSidebarFooter(): ReactElement {
  const { t } = useTranslation();
  const { isMobile, setOpenMobile } = useSidebar();
  const localizedName = t('app.title', { defaultValue: softwareName });
  const versionLabel = t('navigation.softwareVersion', {
    defaultValue: `v${version}`,
    version,
  });
  const externalLinkLabel = t('sidebarFooter.projectLink');

  return (
    <SidebarFooter className='shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden'>
      <div className='flex min-h-11 items-center justify-between gap-2 rounded-md bg-sidebar-foreground/5 px-2.5 py-1.5'>
        <span className='grid min-w-0 gap-px text-xs leading-snug'>
          <span className='wrap-anywhere text-[0.8125rem] font-semibold text-sidebar-foreground'>
            {localizedName}
          </span>
          <span className='wrap-anywhere font-mono text-[0.6875rem]'>
            {versionLabel}
          </span>
        </span>
        <div className='flex shrink-0 items-center'>
          <SystemSettingsButton
            className={actionClassName}
            onClick={() => {
              if (isMobile) setOpenMobile(false);
            }}
            tooltipSide='top'
          />
          {href && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <a href={href} rel='noopener noreferrer' target='_blank' />
                }
                className={actionClassName}
                aria-label={externalLinkLabel}
              >
                <ArrowUpRight aria-hidden='true' />
              </TooltipTrigger>
              <TooltipContent>{externalLinkLabel}</TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
    </SidebarFooter>
  );
}
