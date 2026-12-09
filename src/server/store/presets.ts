import { randomUUID } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { StrategySchema, type Strategy } from '../../shared/strategy.ts';
import type { Preset } from '../../shared/types.ts';
import { UserError } from '../errors.ts';
import { readOptional, writeAtomic } from './files.ts';

const PresetSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  updatedAt: z.number(),
  strategy: StrategySchema,
});

/** Saved settings, one JSON file each. */
export class PresetStore {
  private readonly root: string;

  constructor(dataDir: string) {
    this.root = path.join(dataDir, 'presets');
  }

  private file(id: string): string {
    if (!z.uuid().safeParse(id).success) throw new UserError('This preset does not exist', 404);
    return path.join(this.root, `${id}.json`);
  }

  async list(): Promise<Preset[]> {
    const names = (await readdir(this.root).catch(() => [])).filter((n) => n.endsWith('.json'));
    const presets = await Promise.all(names.map((name) => this.read(name.slice(0, -5))));
    return presets
      .filter((preset) => preset !== null)
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  }

  private async read(id: string): Promise<Preset | null> {
    try {
      const content = await readOptional(this.file(id));
      return content && PresetSchema.parse(JSON.parse(content.toString('utf8')));
    } catch {
      return null;
    }
  }

  create(strategy: Strategy): Promise<Preset> {
    return this.write(randomUUID(), strategy);
  }

  async update(id: string, strategy: Strategy): Promise<Preset> {
    if (!(await this.read(id))) throw new UserError('This preset does not exist', 404);
    return this.write(id, strategy);
  }

  private async write(id: string, strategy: Strategy): Promise<Preset> {
    const preset = { id, name: strategy.general.name, updatedAt: Date.now(), strategy };
    await writeAtomic(this.file(id), JSON.stringify(preset, null, 2));
    return preset;
  }

  async remove(id: string): Promise<void> {
    const file = this.file(id);
    if (!(await readOptional(file))) throw new UserError('This preset does not exist', 404);
    await rm(file);
  }
}
