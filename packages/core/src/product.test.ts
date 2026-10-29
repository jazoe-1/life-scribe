import { describe, expect, it } from 'vitest';
import { emptyLibrary, librarySchema } from './index';
import {
  compilePrompt,
  defaultPackagingOptions,
  packagingProfileSchema,
  recommendPackaging,
} from './product';

describe('P0 product model', () => {
  it('provides backward-compatible defaults for new product state', () => {
    const legacy = emptyLibrary();
    const parsed = librarySchema.parse({
      ...legacy,
      packaging: undefined,
      memories: undefined,
      assistantThreads: undefined,
    });
    expect(parsed.packaging.selectedId).toBe('film');
    expect(parsed.packaging.options).toHaveLength(3);
    expect(parsed.bookStats.show).toBe(true);
    expect(parsed.consents.anonymousImprovement).toBe(false);
  });

  it('keeps packaging options constrained to the three initial modes', () => {
    expect(defaultPackagingOptions.map((item) => item.kind)).toEqual(['film', 'documentary', 'anime']);
    expect(packagingProfileSchema.parse({}).locked).toBe(false);
  });

  it('recommends packaging from confirmed local preference signals', () => {
    const profile = packagingProfileSchema.parse({ selectedId: 'film' });
    const now = '2026-10-28T00:00:00.000Z';
    const result = recommendPackaging(profile, [
      { id: 's1', kind: 'switch-packaging', value: 'anime', createdAt: now },
      { id: 's2', kind: 'switch-packaging', value: 'anime', createdAt: now },
    ]);
    expect(result.kind).toBe('anime');
    expect(result.reason).toContain('推荐');
  });

  it('compiles a stable prompt with explicit dependencies and opt-out behavior', () => {
    const packaging = defaultPackagingOptions[0]!;
    const result = compilePrompt(
      {
        intent: 'Rewrite this page',
        slots: { tone: 'short', evidence: 'only facts' },
        personalizationEnabled: true,
      },
      packaging,
      [{ key: 'language', value: '中文' }],
    );
    expect(result.templateId).toBe('diary');
    expect(result.templateVersion).toBe('1');
    expect(result.dependencies).toEqual([
      'template:diary@1',
      'packaging:film',
      'memory:confirmed',
      'slot:evidence',
      'slot:tone',
    ]);
    expect(result.prompt).toContain('插槽 evidence：only facts');
    const withoutPersonalization = compilePrompt(
      { intent: 'Rewrite this page', personalizationEnabled: false },
      packaging,
      [{ key: 'language', value: '中文' }],
    );
    expect(withoutPersonalization.prompt).toContain('个性化：关闭');
    expect(withoutPersonalization.dependencies).not.toContain('memory:confirmed');
  });
});
