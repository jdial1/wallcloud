// All radar and alert requests go through the app. MainActivity.java answers /net/<host>/<path>.
export const proxied = url => {
  const u = new URL(url);
  return `/net/${u.host}${u.pathname}${u.search}`;
};

// The app maps X-Range to a real Range header. WebView applies a plain Range header
// a second time to an intercepted response, which would skip the wrong bytes.
export async function request(url, range) {
  const headers = range ? { 'X-Range': `bytes=${range[0]}-${range[1] - 1}` } : {};
  const res = await fetch(proxied(url), { headers });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res;
}

export const requestBytes = async (url, range) => new Uint8Array(await (await request(url, range)).arrayBuffer());

// The person chooses placefile addresses, so they use a separate route.
export const proxiedPlacefile = url => `${location.origin}/placefile?url=${encodeURIComponent(url)}`;
export async function requestPlacefile(url) {
  const res = await fetch(proxiedPlacefile(url));
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res;
}

const LEVEL2 = 'https://unidata-nexrad-level2.s3.amazonaws.com/';
const LEVEL3 = 'https://unidata-nexrad-level3.s3.amazonaws.com/';
export const objectUrl = (group, key) => (group === 'L2' ? LEVEL2 : LEVEL3) + key;

async function listBucket(bucket, params, allPages = true) {
  const objects = [], prefixes = [];
  let token = null;
  do {
    const q = new URLSearchParams({ 'list-type': '2', ...params });
    if (token) q.set('continuation-token', token);
    const xml = new DOMParser().parseFromString(await (await request(`${bucket}?${q}`)).text(), 'text/xml');
    const text = (node, tag) => node.getElementsByTagName(tag)[0]?.textContent;
    for (const c of xml.getElementsByTagName('Contents')) objects.push({ key: text(c, 'Key'), size: +text(c, 'Size') });
    for (const c of xml.getElementsByTagName('CommonPrefixes')) prefixes.push(text(c, 'Prefix'));
    token = allPages ? text(xml, 'NextContinuationToken') ?? null : null;
  } while (token);
  return { objects, prefixes };
}

const two = n => String(n).padStart(2, '0');
const parts = ms => {
  const d = new Date(ms);
  return [d.getUTCFullYear(), two(d.getUTCMonth() + 1), two(d.getUTCDate()),
    two(d.getUTCHours()), two(d.getUTCMinutes()), two(d.getUTCSeconds())];
};

export async function listLevel3Products(site) {
  const { prefixes } = await listBucket(LEVEL3, { prefix: `${site.id.slice(1)}_`, delimiter: '_' });
  return new Set(prefixes.map(p => p.split('_')[1]));
}

// Level 3 keys sort by time, so one request can start at any time.
async function listLevel3(site, product, from, to) {
  const prefix = `${site.id.slice(1)}_${product}_`;
  const span = Math.ceil((to - from) / 60000) + 1;
  const { objects } = await listBucket(LEVEL3, {
    prefix, 'start-after': prefix + parts(from).join('_'), 'max-keys': String(Math.min(1000, span * 2)),
  }, false);
  return objects.map(o => {
    const t = o.key.slice(prefix.length).split('_').map(Number);
    return { ...o, time: Date.UTC(t[0], t[1] - 1, t[2], t[3], t[4], t[5]) };
  }).filter(o => o.time <= to);
}

async function listLevel2(site, from, to) {
  const days = new Set([from, to].map(t => parts(t).slice(0, 3).join('/')));
  const lists = await Promise.all([...days].map(d => listBucket(LEVEL2, { prefix: `${d}/${site.id}/` })));
  return lists.flatMap(l => l.objects).flatMap(o => {
    const m = /(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)(_V\d\d)?(\.gz)?$/.exec(o.key); // drops _MDM files
    if (!m) return [];
    return [{ ...o, time: Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) }];
  }).filter(o => o.time >= from && o.time <= to).sort((a, b) => a.time - b.time);
}

export const listFrames = (group, site, product, from, to) =>
  group === 'L2' ? listLevel2(site, from, to) : listLevel3(site, product, from, to);

export async function fetchAlerts(events) {
  const q = new URLSearchParams({ status: 'actual', message_type: 'alert,update', event: events.join(',') });
  const body = await (await request(`https://api.weather.gov/alerts/active?${q}`)).json();
  return body.features;
}
