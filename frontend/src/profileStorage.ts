// Keep pending browser edits isolated when a new profile database is provisioned.
const namespace = (globalThis as {rawChartingNamespace?: string}).rawChartingNamespace;
export function profileKey(key: string): string {
  return namespace ? key + '.' + namespace : key;
}

export const reviewKey = (id: string) => profileKey('rawcharting.journal.review.v1.' + id);
export const equityKey = (id: string) => profileKey('rawcharting.journal.equity.v1.' + id);
const pendingKey = (id: string) => reviewKey(id) + '.pending';
const writes = new Map<string, Promise<void>>();

export function saveReview(id: string, data: object) {
  const value = JSON.stringify(data);
  localStorage.setItem(reviewKey(id), value);
  localStorage.setItem(pendingKey(id), value);
  flushReview(id);
}

function flushReview(id: string) {
  const value = localStorage.getItem(pendingKey(id));
  if (value === null || writes.has(id)) return;
  const task = fetch('/api/storage/journal/review?journal_id=' + encodeURIComponent(id), {
    method: 'PUT', headers: {'Content-Type':'application/json'}, body: value, keepalive: value.length < 16000,
  }).then(response => {
    if (response.ok && localStorage.getItem(pendingKey(id)) === value) localStorage.removeItem(pendingKey(id));
  }).catch(() => { /* Retry pending edits on the next successful journal load. */ })
    .finally(() => {
      writes.delete(id);
      if (localStorage.getItem(pendingKey(id)) !== value) flushReview(id);
    });
  writes.set(id, task);
}

export function refreshReview(id: string, review: object | null | undefined, previous: string | null) {
  if (localStorage.getItem(pendingKey(id)) !== null) flushReview(id);
  else if (localStorage.getItem(reviewKey(id)) === previous) {
    if (review) localStorage.setItem(reviewKey(id), JSON.stringify(review));
    else if (review === null) localStorage.removeItem(reviewKey(id));
  }
}

export function clearJournalCache(id: string) {
  for (const k of [reviewKey(id), pendingKey(id), equityKey(id), profileKey('rawcharting.journal.audit.' + id)]) {
    localStorage.removeItem(k);
  }
}
