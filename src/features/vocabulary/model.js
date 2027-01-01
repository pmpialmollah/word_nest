export const REVISION_COLORS = [
  { name: 'Yellow', value: '#FFF4D6' },
  { name: 'Pink', value: '#FCE9E8' },
  { name: 'Blue', value: '#E8F3F9' },
  { name: 'Green', value: '#EAF3E7' },
  { name: 'Transparent', value: 'transparent' }
];

const revisionColorsByValue = new Map(
  REVISION_COLORS.map(color => [color.value.toLowerCase(), color.value])
);

export function createEmptyModel() {
  return {
    groups: [{ id: 'default', name: 'general' }],
    activeGroup: 'default',
    words: [],
    notes: []
  };
}

export function isGeneralGroup(group) {
  return group?.id === 'default' ||
    (typeof group?.name === 'string' && group.name.trim().toLowerCase() === 'general');
}

export function normalizeVocabularySnapshot(snapshot) {
  const base = createEmptyModel();
  if (!snapshot) return base;

  const now = Date.now();
  const groups = Object.keys(snapshot.groups || {}).map(key => {
    const group = snapshot.groups[key];
    return group ? { id: group.id || key, name: group.name || '' } : null;
  }).filter(Boolean);
  if (!groups.length) groups.push({ id: 'default', name: 'general' });

  const words = Object.keys(snapshot.words || {}).map(key => {
    const word = snapshot.words[key];
    const id = word && (word.id || key);
    const storedRevisions = word && word.revisionHistory;
    const revisionEntries = Array.isArray(storedRevisions)
      ? storedRevisions.map((revision, index) => [revision?.id || String(index), revision])
      : Object.entries(storedRevisions || {});
    return word ? {
      ...word,
      id,
      createdAt: Number.isFinite(word.createdAt) ? word.createdAt : inferCreatedAt(id) || now,
      firstReadAt: Number.isFinite(word.firstReadAt) && Number.isFinite(new Date(word.firstReadAt).getTime())
        ? word.firstReadAt
        : null,
      revisionHistory: revisionEntries
        .filter(([, revision]) => revision &&
          Number.isFinite(revision.timestamp) &&
          Number.isFinite(new Date(revision.timestamp).getTime()))
        .map(([revisionId, revision]) => ({
          id: revision.id || revisionId,
          timestamp: revision.timestamp,
          color: revisionColorsByValue.get(
            typeof revision.color === 'string' ? revision.color.toLowerCase() : ''
          )
        }))
        .filter(revision => revision.color)
        .sort((a, b) => a.timestamp - b.timestamp),
      language: word.language || 'en',
      pronunciation: word.pronunciation || '',
      revealed: false
    } : null;
  }).filter(Boolean);

  const notes = Object.keys(snapshot.notes || {}).map(key => {
    const note = snapshot.notes[key];
    return note ? { ...note, id: note.id || key } : null;
  }).filter(Boolean);

  const activeGroup = groups.some(group => group.id === snapshot.activeGroup)
    ? snapshot.activeGroup
    : groups[0].id;

  return { groups, activeGroup, words, notes };
}

function inferCreatedAt(id) {
  const match = /^w_([0-9a-z]+)_[0-9a-z]+$/i.exec(id);
  if (!match) return null;
  const timestamp = Number.parseInt(match[1], 36);
  return timestamp >= Date.UTC(2000, 0, 1) && timestamp <= Date.now() ? timestamp : null;
}

export function sortByPosition(items) {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const aHasPosition = Number.isFinite(a.item.position);
      const bHasPosition = Number.isFinite(b.item.position);
      if (aHasPosition && bHasPosition) return a.item.position - b.item.position || a.index - b.index;
      if (aHasPosition) return -1;
      if (bHasPosition) return 1;
      return a.index - b.index;
    })
    .map(({ item }) => item);
}

export function createId(prefix = 'w') {
  return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

export function escapeHtml(value) {
  const element = document.createElement('div');
  element.textContent = value == null ? '' : value;
  return element.innerHTML;
}
