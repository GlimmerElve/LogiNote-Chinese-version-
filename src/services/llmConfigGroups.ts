import type { LlmSettings } from '../types';
import { normalizeLlmSettings } from './llmStorage';

export interface LlmConfigGroup {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  settings: LlmSettings;
}

const STORAGE_KEY = 'loginote_llm_config_groups';
const MAX_GROUPS = 20;

function readRaw(): LlmConfigGroup[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const groups: LlmConfigGroup[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const candidate = item as Partial<LlmConfigGroup>;
      if (typeof candidate.id !== 'string' || typeof candidate.name !== 'string') continue;
      try {
        const normalized = normalizeLlmSettings(candidate.settings);
        groups.push({
          id: candidate.id,
          name: candidate.name,
          createdAt: typeof candidate.createdAt === 'string' ? candidate.createdAt : new Date().toISOString(),
          updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : new Date().toISOString(),
          settings: normalized,
        });
      } catch { /* 跳过损坏条目，不让整组失效。 */ }
    }
    return groups;
  } catch {
    return [];
  }
}

function write(groups: LlmConfigGroup[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(groups));
}

export function getLlmConfigGroups(): LlmConfigGroup[] {
  return readRaw();
}

export function findLlmConfigGroup(id: string): LlmConfigGroup | undefined {
  return readRaw().find(group => group.id === id);
}

export function saveLlmConfigGroup(group: LlmConfigGroup): void {
  const groups = readRaw();
  const index = groups.findIndex(item => item.id === group.id);
  if (index >= 0) groups[index] = group;
  else groups.unshift(group);
  while (groups.length > MAX_GROUPS) groups.pop();
  write(groups);
}

export function updateLlmConfigGroup(id: string, name: string, settings: LlmSettings): void {
  const groups = readRaw();
  const index = groups.findIndex(item => item.id === id);
  if (index < 0) return;
  groups[index] = { ...groups[index], name, settings, updatedAt: new Date().toISOString() };
  write(groups);
}

export function deleteLlmConfigGroup(id: string): void {
  write(readRaw().filter(item => item.id !== id));
}