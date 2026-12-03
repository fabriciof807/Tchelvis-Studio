import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  detectSystemLocale,
  getInitialLocale,
  LOCALE_STORAGE_KEY,
  normalizeLocale,
  translate,
  translations,
} from '../i18n';
import { getFileExtension, getMediaKind, getMimeTypeForExt } from '../panels/mediaUtils';
import { isThemeId, THEME_OPTIONS } from '../themes';

describe('i18n locale detection and translation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
  });

  it('normalizes Portuguese, Chinese, and English system locales', () => {
    expect(normalizeLocale('pt-BR')).toBe('pt-BR');
    expect(normalizeLocale('pt-PT')).toBe('pt-BR');
    expect(normalizeLocale('zh-CN')).toBe('zh-CN');
    expect(normalizeLocale('zh-Hans')).toBe('zh-CN');
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('fr-FR')).toBe('en');
  });

  it('detects initial locale from navigator.languages on first launch and respects saved preference', () => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);

    vi.stubGlobal('navigator', { languages: ['zh-CN', 'en-US'], language: 'en-US' });
    expect(detectSystemLocale()).toBe('zh-CN');
    expect(getInitialLocale()).toBe('zh-CN');

    vi.stubGlobal('navigator', { languages: ['fr-FR', 'pt-BR'], language: 'fr-FR' });
    expect(detectSystemLocale()).toBe('pt-BR');
    expect(getInitialLocale()).toBe('pt-BR');

    vi.stubGlobal('navigator', { languages: ['en-GB'], language: 'en-GB' });
    expect(detectSystemLocale()).toBe('en');
    expect(getInitialLocale()).toBe('en');

    window.localStorage.setItem(LOCALE_STORAGE_KEY, 'zh-CN');
    expect(getInitialLocale()).toBe('zh-CN');
  });

  it('keeps exact translation key parity across PT, EN, and CN with non-empty values', () => {
    const ptKeys = Object.keys(translations['pt-BR']).sort();
    const enKeys = Object.keys(translations.en).sort();
    const zhKeys = Object.keys(translations['zh-CN']).sort();

    expect(enKeys).toEqual(ptKeys);
    expect(zhKeys).toEqual(ptKeys);

    for (const key of ptKeys) {
      expect(translations['pt-BR'][key as keyof typeof translations['pt-BR']].trim().length).toBeGreaterThan(0);
      expect(translations.en[key as keyof typeof translations.en].trim().length).toBeGreaterThan(0);
      expect(translations['zh-CN'][key as keyof typeof translations['zh-CN']].trim().length).toBeGreaterThan(0);
    }
  });

  it('translates Chat label across all locales without Pi Durable', () => {
    expect(translate('pt-BR', 'chat.title')).toBe('Chat');
    expect(translate('en', 'chat.title')).toBe('Chat');
    expect(translate('zh-CN', 'chat.title')).toBe('Chat');
    expect(translate('zh-CN', 'settings.title')).toBe('设置');
  });
});

describe('mediaUtils file detection', () => {
  it('classifies images, 3D models, and non-media files correctly', () => {
    expect(getFileExtension('assets/hero.PNG')).toBe('png');
    expect(getMediaKind('assets/hero.png')).toBe('image');
    expect(getMediaKind('assets/sprite.webp')).toBe('image');
    expect(getMediaKind('models/knight.glb')).toBe('model3d');
    expect(getMediaKind('models/prop.OBJ')).toBe('model3d');
    expect(getMediaKind('models/terrain.stl')).toBe('model3d');
    expect(getMediaKind('models/anim.fbx')).toBe('model3d');
    expect(getMediaKind('gdd/01-visao-geral.md')).toBeNull();
    expect(getMimeTypeForExt('glb')).toBe('model/gltf-binary');
    expect(getMimeTypeForExt('svg')).toBe('image/svg+xml');
  });
});

describe('themes', () => {
  it('provides studio-graphite plus all 4 standard themes', () => {
    const ids = THEME_OPTIONS.map((t) => t.id);
    expect(ids).toEqual(['studio-graphite', 'tokyo-night', 'gruvbox', 'kanagawa', 'github-dark']);
    expect(isThemeId('studio-graphite')).toBe(true);
    expect(isThemeId('tokyo-night')).toBe(true);
    expect(isThemeId('gruvbox')).toBe(true);
    expect(isThemeId('kanagawa')).toBe(true);
    expect(isThemeId('github-dark')).toBe(true);
    expect(isThemeId('unknown')).toBe(false);
  });
});
