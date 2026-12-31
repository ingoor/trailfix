// What can be mapped, and which OpenStreetMap tags it gets.
const DRINK = { key: 'drinking_water', label: 'Can you drink it?', options: [['yes', 'Yes'], ['no', 'No'], ['', 'Not sure']] };
const SEASON = { key: 'seasonal', label: 'Water all year?', options: [['no', 'All year'], ['yes', 'Only part of the year'], ['', 'Not sure']] };
const NAME = { key: 'name', label: 'Name on the sign (leave empty if there is none)', text: true };

// Some answers set several tags. locked=yes is left out for "on foot": some route planners would close the gate for hikers too.
const PASS = { key: 'pass', label: 'Who can pass?', options: [['foot', 'Only on foot'], ['all', 'Anyone, it opens'], ['none', 'Nobody, it is locked'], ['', 'Not sure']],
  sets: { none: { locked: 'yes', access: 'private' }, foot: { foot: 'yes', motor_vehicle: 'private' }, all: { locked: 'no', foot: 'yes' } } };

/** onWay: the point is part of the path that it stands on. also: other tag values that are shown as the same thing. */
export const POINTS = [
  { id: 'drinking', label: 'Drinking water', icon: 'tap', water: true, tags: { amenity: 'drinking_water' },
    fields: [SEASON, { key: 'bottle', label: 'Can you fill a bottle?', options: [['yes', 'Yes'], ['no', 'No'], ['', 'Not sure']] }] },
  { id: 'spring', label: 'Spring', icon: 'drop', water: true, tags: { natural: 'spring' }, fields: [DRINK, SEASON, NAME] },
  { id: 'tap', label: 'Water tap', icon: 'tap', water: true, tags: { man_made: 'water_tap' }, fields: [DRINK, SEASON] },
  { id: 'well', label: 'Well', icon: 'well', water: true, tags: { man_made: 'water_well' }, fields: [DRINK, NAME] },
  { id: 'gate', label: 'Gate', icon: 'gate', onWay: true, tags: { barrier: 'gate' }, also: { barrier: ['swing_gate', 'sliding_gate', 'kissing_gate', 'wicket_gate'] }, fields: [PASS] },
  { id: 'bar', label: 'Bar across the road', icon: 'bar', onWay: true, tags: { barrier: 'lift_gate' }, fields: [PASS] },
  { id: 'shelter', label: 'Shelter', icon: 'roof', tags: { amenity: 'shelter' },
    fields: [{ key: 'shelter_type', label: 'What kind?', options: [['picnic_shelter', 'Roof with table'], ['basic_hut', 'Hut'], ['lean_to', 'Open on one side'], ['weather_shelter', 'Rain shelter'], ['', 'Other']] }, NAME] },
  { id: 'camp', label: 'Camp site', icon: 'tent', tags: { tourism: 'camp_site' },
    fields: [{ key: 'drinking_water', label: 'Drinking water there?', options: [['yes', 'Yes'], ['no', 'No'], ['', 'Not sure']] }, NAME] },
  { id: 'picnic', label: 'Picnic table', icon: 'table', tags: { leisure: 'picnic_table' }, fields: [] },
  { id: 'toilets', label: 'Toilets', icon: 'wc', tags: { amenity: 'toilets' },
    fields: [{ key: 'drinking_water', label: 'Drinking water there?', options: [['yes', 'Yes'], ['no', 'No'], ['', 'Not sure']] }] },
  { id: 'view', label: 'Viewpoint', icon: 'eye', tags: { tourism: 'viewpoint' }, fields: [NAME] },
  { id: 'signpost', label: 'Trail sign', icon: 'sign', tags: { tourism: 'information', information: 'guidepost' }, fields: [NAME] },
];

const SURFACE = { key: 'surface', label: 'Surface', options: [['ground', 'Earth'], ['rock', 'Rock'], ['gravel', 'Loose stones'], ['compacted', 'Firm gravel'], ['sand', 'Sand'], ['grass', 'Grass'], ['asphalt', 'Asphalt'], ['concrete', 'Concrete'], ['', 'Mixed or not sure']] };

export const PATHS = [
  { id: 'path', label: 'Hiking path', hint: 'Too narrow for a car', tags: { highway: 'path' },
    fields: [SURFACE, { key: 'trail_visibility', label: 'How easy is it to see?', options: [['excellent', 'Always clear'], ['good', 'Mostly clear'], ['intermediate', 'Sometimes lost'], ['bad', 'Hard to find'], ['', 'Not sure']] }] },
  { id: 'track', label: 'Dirt road', hint: 'A car or tractor can use it', tags: { highway: 'track' },
    fields: [SURFACE, { key: 'tracktype', label: 'How firm is it?', options: [['grade1', 'Solid'], ['grade2', 'Mostly solid'], ['grade3', 'Half solid, half soft'], ['grade4', 'Mostly soft'], ['grade5', 'Soft'], ['', 'Not sure']] }] },
  { id: 'steps', label: 'Steps', hint: 'A stairway', tags: { highway: 'steps' }, fields: [SURFACE] },
];

const matches = (tags, preset) => Object.entries(preset.tags).every(([k, v]) => tags[k] === v || !!preset.also?.[k]?.includes(tags[k]));
/** The tags that a field can write. */
export const keysOf = field => field.sets ? [...new Set(Object.values(field.sets).flatMap(Object.keys))] : [field.key];
/** The answer that the tags already give, or null. */
export const answerOf = (field, tags) => field.sets ? Object.keys(field.sets).find(o => Object.entries(field.sets[o]).every(([k, v]) => tags[k] === v)) ?? null : tags[field.key] ?? null;
/** The tag values for an answer; an empty value takes the tag away. */
export const valuesFor = (field, answer) => field.sets ? { ...Object.fromEntries(keysOf(field).map(k => [k, ''])), ...field.sets[answer] } : { [field.key]: answer };
export const pointPreset = tags => POINTS.find(p => matches(tags, p)) || null;
export const pathPreset = tags => PATHS.find(p => matches(tags, p)) || null;

/** Applies field values to tags: an empty value removes a tag only if it was answered before. */
export function applyFields(tags, values) {
  const out = { ...tags };
  for (const [k, v] of Object.entries(values)) {
    const clean = String(v ?? '').trim().slice(0, 255);
    if (clean) out[k] = clean; else delete out[k];
  }
  return out;
}

const ROADS = { footway: 'Footway', cycleway: 'Cycleway', bridleway: 'Bridleway', residential: 'Street', service: 'Service road', unclassified: 'Small road', living_street: 'Street', pedestrian: 'Pedestrian street' };
export function describe(tags) {
  const preset = pointPreset(tags) || pathPreset(tags);
  const kind = preset ? preset.label : ROADS[tags.highway] || (tags.highway ? 'Road' : 'Place');
  return tags.name ? `${kind}: ${tags.name}` : kind;
}

/** Ways a hiker can use or cross. Planned or vanished ones do not count as mapped. */
export const isWalkable = tags => !!tags?.highway && !/^(proposed|construction|abandoned|razed|platform|rest_area|services|bus_stop|elevator|corridor|raceway)$/.test(tags.highway);
/** On another level there is no junction where the lines cross on the map. */
export const isOffGround = tags => (!!tags.bridge && tags.bridge !== 'no') || (!!tags.tunnel && tags.tunnel !== 'no') || (!!tags.layer && tags.layer !== '0');
/** New paths are never joined to these. */
export const isMotorRoad = tags => /^(motorway|trunk)(_link)?$/.test(tags.highway);
