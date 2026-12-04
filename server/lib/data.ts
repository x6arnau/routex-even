// Bundled static data (built by scripts/data/*, hand-curated transfers). Imported as JSON so
// Wrangler bundles it into the Worker; nothing here is fetched at runtime.
import stationsJson from '../data/stations.json';
import transfersJson from '../data/transfers.json';
import { StationIndex, type StationIndexFile } from './station-index';
import type { CuratedFile } from './transfers';

export const stationIndex = new StationIndex(stationsJson as unknown as StationIndexFile);
export const curatedFile = transfersJson as CuratedFile;
