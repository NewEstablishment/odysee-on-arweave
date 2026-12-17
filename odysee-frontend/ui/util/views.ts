import { HYPERBEAM_DEVICE, hyperbeamDeviceBase } from 'util/hyperbeamDevices';

const MAX_COUNTS_PER_REQUEST = 100;

type CountResponse = {
  id: string;
  total: number;
};

// The device counts subjects case-sensitively; count legacy claim IDs in lowercase.
function viewSubject(id: string) {
  return /^[a-f0-9]{40}$/i.test(id) ? id.toLowerCase() : id;
}

export async function recordView(claimId: string) {
  const base = hyperbeamDeviceBase(HYPERBEAM_DEVICE.views);
  if (!base) return;

  // A bodyless POST keeps the browser user-agent in the node request.
  const response = await fetch(`${base}/view?id=${encodeURIComponent(viewSubject(claimId))}`, {
    method: 'POST',
    credentials: 'omit',
    headers: { accept: 'application/json' },
    keepalive: true,
  });
  if (!response.ok) throw new Error(`View request returned ${response.status}`);
}

export async function fetchViewCounts(subjectIds: string[]) {
  const orderedIds = subjectIds.map(viewSubject).filter(Boolean);
  if (orderedIds.length === 0) return [];
  const base = hyperbeamDeviceBase(HYPERBEAM_DEVICE.views);
  if (!base) return orderedIds.map(() => 0);

  const totals = new Map<string, number>();
  const uniqueIds = Array.from(new Set(orderedIds));

  for (let index = 0; index < uniqueIds.length; index += MAX_COUNTS_PER_REQUEST) {
    const chunk = uniqueIds.slice(index, index + MAX_COUNTS_PER_REQUEST);
    const response = await fetch(`${base}/view-count`, {
      method: 'POST',
      credentials: 'omit',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ ids: chunk }),
    });
    if (!response.ok) throw new Error(`View count returned ${response.status}`);
    const result = await response.json();
    const counts: CountResponse[] = Array.isArray(result?.counts) ? result.counts : [];

    counts.forEach((count) => {
      totals.set(String(count.id), Number(count.total) || 0);
    });
  }

  return orderedIds.map((subjectId) => totals.get(subjectId) || 0);
}
