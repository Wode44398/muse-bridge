// public.mjs 的类型声明（公开模型目录：解析、聚合、查询入口）。

export interface PublicRecord {
  src: string;
  first: boolean;
  ctx: number | null;
  out: number | null;
  vision: boolean;
  video: boolean;
  audio: boolean;
  reasoning?: boolean;
  efforts?: string[];
  effortOff?: boolean;
  effortDefault?: string;
  alwaysThinks?: boolean;
}

export interface PublicCaps {
  n: number;
  first: boolean;
  ctx?: number;
  out?: number;
  vision: boolean;
  video: boolean;
  audio: boolean;
  reasoning?: boolean;
  efforts?: string[];
  effortOff?: boolean;
  effortDefault?: string;
  alwaysThinks?: boolean;
}

export interface PublicSource {
  lookup(key: string): PublicCaps | null | undefined;
  miss?(key: string): void;
}

export const FIRST_PARTY: ReadonlySet<string>;
export function publicKey(id: unknown): string;
export function recordsFromOpenRouter(j: unknown): Array<[string, PublicRecord]>;
export function recordsFromModelsDev(j: unknown): Array<[string, PublicRecord]>;
export function aggregateRecords(records: PublicRecord[]): PublicCaps | null;
export function buildPublicIndex(openrouterJson: unknown, modelsDevJson: unknown): Record<string, PublicCaps>;
export function setPublicSource(src: PublicSource | null): void;
export function publicLookup(id: unknown): PublicCaps | null;
export function notePublicMiss(id: unknown): void;
