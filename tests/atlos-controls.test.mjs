import { describe, expect, it } from 'vitest';
import { getControlMessages } from '../scripts/atlos-controls.mjs';

const ui = {
  mapControls: { layerSelect: 'Ebenenauswahl' },
  settings: { shortcuts: { zoomIn: 'Vergrößern', zoomOut: 'Verkleinern' } },
  meta: { title: 'Endfield-Atlas' },
  locator: {
    binding: {
      docsLinks:
        '<a href="{privacy}">Datenschutz</a> · <a href="{tos}">Nutzungsbedingungen</a> · <a href="{data}">Datenerfassung</a>',
    },
  },
};

describe('Atlos control export', () => {
  it('reads the legal label without depending on the removed terms/storage panel', () => {
    expect(getControlMessages(ui, 'de-DE')).toStrictEqual({
      layerSelect: 'Ebenenauswahl',
      zoomIn: 'Vergrößern',
      zoomOut: 'Verkleinern',
      brandName: 'Endfield-Atlas',
      termsOfService: 'Nutzungsbedingungen',
    });
  });

  it('reads layer controls from the localized UI', () => {
    const localized = {
      ...ui,
      mapControls: { ...ui.mapControls, layerPreview: 'Ebenenvorschau', mainMap: 'Hauptkarte' },
    };
    expect(getControlMessages(localized, 'de-DE')).toMatchObject({
      layerPreview: 'Ebenenvorschau',
      mainMap: 'Hauptkarte',
    });
  });

  it('omits blank or invalid optional labels while keeping available translations', () => {
    const partial = {
      ...ui,
      mapControls: { ...ui.mapControls, layerPreview: '   ', mainMap: 'Hauptkarte' },
    };
    expect(getControlMessages(partial, 'de-DE')).toStrictEqual({
      ...getControlMessages(ui, 'de-DE'),
      mainMap: 'Hauptkarte',
    });
  });

  it.each([
    ['en-US', 'Terms of Services'],
    ['zh-CN', '服务条款'],
    ['zh-HK', '服務條款'],
  ])('preserves the existing SDK legal label for %s', (locale, label) => {
    expect(getControlMessages(ui, locale).termsOfService).toBe(label);
  });

  it('rejects missing legal text or required control messages', () => {
    expect(() => getControlMessages({ ...ui, locator: undefined }, 'de-DE')).toThrow(
      'Missing Atlos control messages for locale: de-DE',
    );
    expect(() => getControlMessages({ ...ui, mapControls: {} }, 'de-DE')).toThrow(
      'Missing Atlos control messages for locale: de-DE',
    );
  });
});
