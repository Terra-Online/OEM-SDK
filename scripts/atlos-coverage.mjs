function* tiles(source, regions, fromSnapshot) {
  if (!regions || typeof regions !== 'object' || Array.isArray(regions))
    throw new Error(`Invalid ${source} coverage regions`);

  for (const [region, zooms] of Object.entries(regions)) {
    for (const [zoom, floors] of Object.entries(zooms)) {
      const layers = fromSnapshot && source === 'satellite' && floors.light ? { '': floors.light } : floors;
      for (const [key, rows] of Object.entries(layers)) {
        if (fromSnapshot && key !== '' && !/^_[a-z]\d+$/.test(key))
          throw new Error(`Invalid ${source} floor suffix at ${region} zoom=${zoom}: ${key}`);
        const floor = fromSnapshot ? key.slice(1).toUpperCase() || 'M' : key;
        for (const [y, ranges] of Object.entries(rows)) {
          const row = `${region} zoom=${zoom} floor=${floor} y=${y}`;
          if (!Array.isArray(ranges) || ranges.length % 2 || !ranges.every(Number.isSafeInteger))
            throw new Error(`Invalid ${source} tile ranges at ${row}`);
          for (let i = 0; i < ranges.length; i += 2) {
            const start = ranges[i];
            const end = ranges[i + 1];
            if (start > end) throw new Error(`Reversed ${source} tile range at ${row}`);
            for (let x = start; x <= end; x++) yield `${row} x=${x}`;
          }
        }
      }
    }
  }
}

function compare(source, discovered, snapshot) {
  const remaining = new Set(tiles(source, discovered, false));
  for (const tile of tiles(source, snapshot?.regions, true)) {
    if (!remaining.delete(tile)) throw new Error(`Missing ${source} tile at ${tile}`);
  }
  if (remaining.size) throw new Error(`Unexpected ${source} tile at ${remaining.values().next().value}`);
}

/** Both inputs from exportTiles already exclude inactive regions. Each snapshot defines its own support. */
export function validateAtlosCoverage(standard, satellite, standardSnapshot, satelliteSnapshot) {
  compare('standard', standard, standardSnapshot);
  compare('satellite', satellite, satelliteSnapshot);
}
