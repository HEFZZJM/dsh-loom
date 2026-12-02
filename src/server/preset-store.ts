/**
 * DSH Loom (提花织机) - Disk-backed Preset Store (.preset.yaml)
 */

import fs from 'node:fs';
import path from 'node:path';
import { type FlowPreset, parsePresetContent, presetToYaml, validatePreset } from '../schema.ts';

export interface StoredPresetItem {
  preset: FlowPreset;
  yaml: string;
  fileName: string;
}

export class PresetStore {
  public readonly presetsDir: string;

  constructor(presetsDir: string) {
    this.presetsDir = presetsDir;
    if (!fs.existsSync(this.presetsDir)) {
      fs.mkdirSync(this.presetsDir, { recursive: true });
    }
  }

  public listAll(): StoredPresetItem[] {
    if (!fs.existsSync(this.presetsDir)) return [];
    const files = fs
      .readdirSync(this.presetsDir)
      .filter((f) => f.endsWith('.preset.yaml') || f.endsWith('.preset.yml') || f.endsWith('.preset.json'));

    const items: StoredPresetItem[] = [];
    for (const fileName of files) {
      const fullPath = path.join(this.presetsDir, fileName);
      try {
        const raw = fs.readFileSync(fullPath, 'utf-8');
        const preset = parsePresetContent(raw);
        items.push({
          preset,
          yaml: presetToYaml(preset),
          fileName,
        });
      } catch (err) {
        console.error(`[DSH-Loom] Failed to parse preset file ${fileName}:`, err);
      }
    }

    items.sort((a, b) => a.preset.priority - b.preset.priority);
    return items;
  }

  public getPresets(): FlowPreset[] {
    return this.listAll().map((i) => i.preset);
  }

  public savePreset(input: { preset?: unknown; yaml?: string }): StoredPresetItem {
    let validated: FlowPreset;
    if (typeof input.yaml === 'string' && input.yaml.trim()) {
      validated = parsePresetContent(input.yaml);
    } else if (input.preset) {
      validated = validatePreset(input.preset);
    } else {
      throw new Error('Either preset object or yaml string must be provided');
    }

    const existing = this.listAll().find((i) => i.preset.namespace === validated.namespace);
    const fileName = existing ? existing.fileName : `${validated.namespace}.preset.yaml`;
    const fullPath = path.join(this.presetsDir, fileName);
    const yamlText = presetToYaml(validated);
    fs.writeFileSync(fullPath, yamlText, 'utf-8');

    return {
      preset: validated,
      yaml: yamlText,
      fileName,
    };
  }

  public deletePreset(namespace: string): boolean {
    const existing = this.listAll().filter((i) => i.preset.namespace === namespace);
    let deleted = false;
    for (const item of existing) {
      const p = path.join(this.presetsDir, item.fileName);
      if (fs.existsSync(p)) {
        fs.unlinkSync(p);
        deleted = true;
      }
    }
    return deleted;
  }
}
