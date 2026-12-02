import { invoke, isTauri } from '@tauri-apps/api/core';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Config = { [key: string]: Json };
export type Path = (string | number)[];
export type Page = 'desk' | 'guide' | 'voice' | 'stage' | 'interaction' | 'connect' | 'system';
export type Orientation = 'landscape' | 'portrait';
export type StagePanel = {
  background: string;
  header: { title: string; show_usage: boolean };
  model: { x: number; y: number; scale: number };
  caption: { x: number; bottom: number; width: number; font_size: number; color: string; background: string; opacity: number };
};
export type Stage = Record<Orientation, StagePanel> & { version: number };
export type Session = {
  phase: 'idle' | 'checking' | 'starting' | 'local_ready' | 'stopping' | 'blocked' | 'interrupted';
  detail: string; paused: boolean; lastComment: string | null; confirmed: boolean; liveUrl: string;
  appliedRevision: number | null; appliedStageRevision: number | null; caption: string;
  logs: { at: string; level: string; text: string }[];
  feed: { at: string; kind: 'comment' | 'reply'; speaker: string; text: string; simulated: boolean }[];
  test: { phase: string; kind?: string; revision?: number; detail?: string };
};
export type Check = { label: string; status: string; detail: string; page: Page; blocking: boolean };
export type Snapshot = {
  configured: boolean; revision: number; stageRevision: number; recovery: string; config: Config; stage: Stage;
  credentialPaths: Path[]; session: Session; checks: Check[]; appVersion: string; coreVersion: string; backups: string[];
  update: { state: string; version?: string; detail?: string; checkedAt?: string };
  avatar?: string | null;
  environment: { python: string; ffmpeg: boolean };
};
export type ImportPreview = { token: string; migratable: string[]; retired: string[]; missing: string[]; secretCount: number; importableKeys: string[]; hasStage: boolean; resetPaths: string[] };
export type Effect = <Result = Snapshot>(op: string, payload?: object, success?: string) => Promise<Result | undefined>;

export const DEFAULT_STAGE: Stage = {
  version: 1,
  landscape: { background: 'assets/aquarium-landscape-20261028.png', header: {title: '潮汐直播间', show_usage: false}, model: {x: 510, y: -5, scale: 1}, caption: {x: 960, bottom: 54, width: 1240, font_size: 36, color: '#f3fbff', background: '#05162a', opacity: .78} },
  portrait: { background: 'assets/aquarium-portrait-20261028.png', header: {title: '潮汐直播间', show_usage: false}, model: {x: -22, y: 500, scale: 1.25}, caption: {x: 540, bottom: 145, width: 920, font_size: 40, color: '#f3fbff', background: '#05162a', opacity: .78} },
};

export const phaseLabels: Record<Session['phase'], string> = {
  idle: '未启动', checking: '检查中', starting: '启动中', local_ready: '本机运行中', stopping: '停止中', blocked: '需处理', interrupted: '运行中断',
};

export async function bridge<Result>(op: string, payload: object = {}): Promise<Result> {
  if (!isTauri()) throw new Error('当前为浏览器预览：本地管理请在桌面程序中打开。');
  return invoke<Result>('studio', {op, payload});
}

export type NativeFile = <Result>(kind: string, orientation?: Orientation, text?: string) => Promise<Result | undefined>;

export function nativeFile<Result>(kind: string, orientation?: Orientation, text?: string) {
  return invoke<Result>('native_file', {kind, orientation, text});
}

export function projectLink(link: string) {
  return invoke('project_link', {link});
}

export function readValue(config: Config, path: Path): Json | undefined {
  return path.reduce<Json | undefined>((value, part) => value && typeof value === 'object' ? (value as Record<string, Json>)[part] : undefined, config);
}

export function writeValue(config: Config, path: Path, value: Json): Config {
  const copy = structuredClone(config);
  const parent = path.length === 1 ? copy : readValue(copy, path.slice(0, -1));
  if (parent && typeof parent === 'object') (parent as Record<string, Json>)[path[path.length - 1]] = value;
  return copy;
}

export function message(error: unknown): string {
  return typeof error === 'string' ? error : error instanceof Error ? error.message : '操作未完成，请重试';
}
