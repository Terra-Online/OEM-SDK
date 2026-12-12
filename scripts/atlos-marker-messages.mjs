/** Add labels only for the SDK types left after point aliases and aggregation. */
export function withMarkerMessages(places, { types, markerType, fallbackMarkers, locale, plainRubyText }) {
  const messages = { ...places };
  const add = (key, lookup) => {
    if (Object.hasOwn(messages, key)) throw new Error(`Duplicate locale key in ${locale}: ${key}`);
    for (const catalog of [markerType, fallbackMarkers]) {
      const value = lookup(catalog);
      if (typeof value !== 'string') continue;
      const label = plainRubyText(value);
      if (label.trim()) {
        messages[key] = label;
        return;
      }
    }
    throw new Error(`Missing Atlos marker label in ${locale}: ${key}`);
  };

  const categories = new Set();
  for (const { key, category } of Object.values(types)) {
    categories.add(category.main);
    categories.add(category.sub);
    // The two aggregates represent whole Atlos sidebar groups (npc and archives).
    add(`markerType.key.${key}`, (catalog) =>
      key === 'npc' || key === 'files' ? catalog.category[category.sub] : catalog.key[key],
    );
  }
  for (const category of categories) {
    // Atlos stores main groups under types and sidebar groups under category.
    add(
      `markerType.category.${category}`,
      (catalog) => catalog.category[category] ?? catalog.types[category],
    );
  }
  return messages;
}
