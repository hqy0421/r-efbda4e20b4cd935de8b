export const editions = Object.freeze(['day', 'night']);

export function selectionKey(station, edition) {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(station)) {
    throw new TypeError('Invalid station identifier');
  }
  if (!editions.includes(edition)) {
    throw new TypeError('Unknown timetable edition');
  }
  return station + '/' + edition;
}

function integer(value, name, lower, upper) {
  if (!Number.isSafeInteger(value) || value < lower || value > upper) {
    throw new RangeError('Invalid ' + name);
  }
  return value;
}

function label(value, name) {
  if (typeof value !== 'string' || !value.trim() || value.length > 120) {
    throw new TypeError('Missing or overlong ' + name);
  }
  return value.trim();
}

function readEdition(station, edition, raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Missing scheduled edition for ' + station);
  }
  return Object.freeze({
    key: selectionKey(station, edition),
    station,
    edition,
    revision: label(raw.revision, 'revision'),
    bytes: integer(raw.bytes, 'body estimate', 1, 1048576),
    stops: integer(raw.stops, 'number of calls', 1, 512),
    ttlMs: integer(raw.ttlMs, 'retention time', 100, 3600000),
  });
}

export class Directory {
  #stations = new Map();
  #selections = new Map();

  constructor(raw) {
    if (!Array.isArray(raw) || !raw.length) {
      throw new Error('No stations in directory');
    }
    for (const item of raw) {
      if (this.#stations.has(item.id)) {
        throw new Error('Duplicate station ' + item.id);
      }
      const station = Object.freeze({
        id: item.id,
        name: label(item.name, 'station name'),
        district: label(item.district, 'district'),
        description: label(item.description, 'description'),
      });
      for (const edition of editions) {
        const selection = readEdition(item.id, edition, item.editions[edition]);
        this.#selections.set(selection.key, selection);
      }
      this.#stations.set(station.id, station);
    }
  }

  station(id) {
    const result = this.#stations.get(id);
    if (!result) {
      throw new Error('No scheduled station ' + id);
    }
    return result;
  }

  list(district = '') {
    return [...this.#stations.values()].filter(station => {
      return !district || station.district === district;
    });
  }

  districts() {
    return [...new Set(this.list().map(station => station.district))].sort();
  }

  select(id, edition) {
    const key = selectionKey(id, edition);
    const selection = this.#selections.get(key);
    if (!selection) {
      throw new Error('Unscheduled selection ' + key);
    }
    return selection;
  }
}
