const platformSettings: Readonly<Record<string, true>> = {
  'foundation.plugins': true,
  'authentication.settings': true,
  'file-storage': true,
  'agents.agents': true,
  'agents.services': true,
  'agents.runners': true,
  'agents.skills': true,
  'agents.prices': true,
  notification: true,
};

export function isPlatformSettingsResource(resource: {
  readonly type: string;
  readonly id: string;
}): boolean {
  return resource.type === 'settings'
    ? Object.hasOwn(platformSettings, resource.id)
    : resource.type === 'page' &&
        (resource.id === 'database-explorer' || resource.id === 'file-storage');
}
