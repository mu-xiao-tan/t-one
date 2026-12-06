export const agentUpdateVersionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(-rc\.[1-9]\d*)?$/u;

export function agentUpdateChannel(version: string): 'preview' | 'stable' | undefined {
  const match = agentUpdateVersionPattern.exec(version);
  return match ? (match[1] ? 'preview' : 'stable') : undefined;
}
