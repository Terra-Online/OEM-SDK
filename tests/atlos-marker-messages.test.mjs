import { expect, it } from 'vitest';
import { withMarkerMessages } from '../scripts/atlos-marker-messages.mjs';

const options = {
  locale: 'fr-FR',
  types: {
    gather: { key: 'gather', category: { main: 'poi', sub: 'collection' } },
    npc: { key: 'npc', category: { main: 'npc', sub: 'npc' } },
    files: { key: 'files', category: { main: 'files', sub: 'archives' } },
  },
  markerType: {
    key: { gather: 'Récolte', rare_mining_site: 'Mine', npc_01: 'Alice', file_01: 'Journal' },
    types: { poi: "Point d'intérêt", files: 'Fichiers' },
    category: { collection: 'Collection', npc: 'PNJ', archives: 'Archives', mob: 'Monstre' },
  },
  fallbackMarkers: {
    key: { gather: 'Gather Spot' },
    types: { poi: 'POI', files: 'Files' },
    category: { collection: 'Collection', npc: 'NPC', archives: 'Archives' },
  },
  plainRubyText: (text) => text.replace('<ruby>地<rt>ち</rt></ruby>', '地'),
};

it('keeps place keys and adds only selected SDK types, aggregate names and their categories', () => {
  const places = { 'VL.main': 'Vallée IV' };
  expect(withMarkerMessages(places, options)).toEqual({
    'VL.main': 'Vallée IV',
    'markerType.key.gather': 'Récolte',
    'markerType.key.npc': 'PNJ',
    'markerType.key.files': 'Archives',
    'markerType.category.poi': "Point d'intérêt",
    'markerType.category.collection': 'Collection',
    'markerType.category.npc': 'PNJ',
    'markerType.category.files': 'Fichiers',
    'markerType.category.archives': 'Archives',
  });
});

it('normalizes ruby and falls back to English for a missing or blank translation', () => {
  const markerType = {
    key: { gather: '採取<ruby>地<rt>ち</rt></ruby>' },
    types: { poi: ' ' },
    category: { collection: '<ruby>地<rt>ち</rt></ruby>図' },
  };
  expect(withMarkerMessages({}, { ...options, markerType, locale: 'ja-JP' })).toMatchObject({
    'markerType.key.gather': '採取地',
    'markerType.key.npc': 'NPC',
    'markerType.category.collection': '地図',
    'markerType.category.poi': 'POI',
  });
});

it('rejects collisions with place names and labels missing in both catalogs', () => {
  const places = { 'markerType.key.gather': 'Place' };
  expect(() => withMarkerMessages(places, options)).toThrow(
    'Duplicate locale key in fr-FR: markerType.key.gather',
  );
  const markerType = { ...options.markerType, key: {} };
  expect(() => withMarkerMessages({}, { ...options, markerType, fallbackMarkers: markerType })).toThrow(
    'Missing Atlos marker label in fr-FR: markerType.key.gather',
  );
});
