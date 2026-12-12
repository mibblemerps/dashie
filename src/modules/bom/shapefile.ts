// Just enough of the ESRI shapefile (.shp) and dBASE (.dbf) formats to read BOM's
// warning-area boundaries: polygons in GDA94 longitude/latitude, one .dbf row per shape.

const POLYGON_TYPES = new Set([5, 15, 25]); // Polygon, PolygonZ, PolygonM

/**
 * Indexes (0-based, matching .dbf rows) of the polygons that contain the point.
 * Uses the even-odd rule over every ring, so holes are handled.
 */
export function polygonsContaining(shp: Buffer, lon: number, lat: number): number[] {
  if (shp.length < 100 || shp.readInt32BE(0) !== 9994) throw new Error('Not a shapefile');
  const fileLength = shp.readInt32BE(24) * 2;
  const end = Math.min(fileLength, shp.length);
  const found: number[] = [];
  let offset = 100;
  for (let index = 0; offset + 8 <= end; index++) {
    const contentLength = shp.readInt32BE(offset + 4) * 2;
    const c = offset + 8;
    offset = c + contentLength;
    if (offset > end || contentLength < 4) break;
    if (!POLYGON_TYPES.has(shp.readInt32LE(c))) continue;
    const [xmin, ymin, xmax, ymax] = [0, 8, 16, 24].map((o) => shp.readDoubleLE(c + 4 + o)) as [number, number, number, number];
    if (lon < xmin || lon > xmax || lat < ymin || lat > ymax) continue;
    const numParts = shp.readInt32LE(c + 36);
    const numPoints = shp.readInt32LE(c + 40);
    const points = c + 44 + numParts * 4;
    let inside = false;
    for (let part = 0; part < numParts; part++) {
      const start = shp.readInt32LE(c + 44 + part * 4);
      const stop = part + 1 < numParts ? shp.readInt32LE(c + 44 + (part + 1) * 4) : numPoints;
      for (let i = start, j = stop - 1; i < stop; j = i++) {
        const xi = shp.readDoubleLE(points + i * 16);
        const yi = shp.readDoubleLE(points + i * 16 + 8);
        const xj = shp.readDoubleLE(points + j * 16);
        const yj = shp.readDoubleLE(points + j * 16 + 8);
        if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    if (inside) found.push(index);
  }
  return found;
}

/** Every row as trimmed strings keyed by field name. Deleted rows are kept (as null) so indexes line up. */
export function readDbf(dbf: Buffer): (Record<string, string> | null)[] {
  if (dbf.length < 32) throw new Error('Not a dBASE file');
  const count = dbf.readUInt32LE(4);
  const headerLength = dbf.readUInt16LE(8);
  const recordLength = dbf.readUInt16LE(10);
  const fields: { name: string; length: number }[] = [];
  for (let o = 32; o + 32 <= headerLength && dbf[o] !== 0x0d; o += 32) {
    const name = dbf.toString('latin1', o, o + 11).replace(/\0.*$/s, '');
    fields.push({ name, length: dbf[o + 16]! });
  }
  const rows: (Record<string, string> | null)[] = [];
  for (let i = 0; i < count; i++) {
    const start = headerLength + i * recordLength;
    if (start + recordLength > dbf.length) break;
    if (dbf[start] === 0x2a) {
      rows.push(null);
      continue;
    }
    const row: Record<string, string> = {};
    let p = start + 1;
    for (const field of fields) {
      row[field.name] = dbf.toString('latin1', p, p + field.length).trim();
      p += field.length;
    }
    rows.push(row);
  }
  return rows;
}
