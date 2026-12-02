import type { Network, Orientation, ProxyRule, SecretEdits, SecretField, Settings } from './types';

export const proxyLabels = { system: '跟随 Windows', manual: '指定本机代理', direct: '不加应用代理' } as const;

export function effective(network: Network, provider: 'language' | 'voice'): ProxyRule {
  return network[provider] ?? network.default;
}

export function size(orientation: Orientation): [number, number] {
  return orientation === 'portrait' ? [1080, 1920] : [1920, 1080];
}

export function unsaved(saved: Settings, draft: Settings, secrets: SecretEdits): boolean {
  return JSON.stringify(saved) !== JSON.stringify(draft) || Object.keys(secrets).length > 0;
}

export function secretUpdates(edits: SecretEdits): { field: SecretField; value: string | null }[] {
  return (Object.keys(edits) as SecretField[]).flatMap(field => {
    const value = edits[field];
    return value === undefined ? [] : [{ field, value }];
  });
}

export function errorText(problem: unknown): string {
  if (typeof problem === 'string') return problem;
  return '本机命令未完成。请重试，或展开运行记录。';
}
