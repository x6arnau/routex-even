// Bundled static data (built by scripts/data/*, hand-curated transfers). Imported as JSON so
// Wrangler bundles it into the Worker; nothing here is fetched at runtime.
import stationsJson from '../data/stations.json';
import transfersJson from '../data/transfers.json';
import fgcPatternsJson from '../data/fgc-patterns.json';
import osmExitsJson from '../data/osm-exits.json';
import type { OsmExitsFile } from './osm-exits';
import { StationIndex, type StationIndexFile } from './station-index';
import type { CuratedFile } from './transfers';
import type { FgcPatternsFile } from './fgc-lines';

export const stationIndex = new StationIndex(stationsJson as unknown as StationIndexFile);
export const curatedFile = transfersJson as CuratedFile;
export const fgcPatterns = fgcPatternsJson as unknown as FgcPatternsFile;
/** FGC exits from OpenStreetMap (ODbL), built by scripts/data/build-osm-exits.ts. */
export const osmExitsFile = osmExitsJson as unknown as OsmExitsFile;
