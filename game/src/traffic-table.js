// The simulator transfers its buffer to a worker. Share only the compressed bytes
// with the distant view, so neither consumer can detach the other's data.
const packed = new WeakMap();

async function verify(bytes, digest) {
  if (digest && globalThis.crypto?.subtle) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    if (Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('') !== digest) {
      throw Error('Traffic table checksum mismatch');
    }
  }
  return bytes;
}

async function download(url, size, request) {
  const response = await request(url);
  if (!response.ok) throw Error('Traffic table request failed (' + response.status + ')');
  const bytes = await response.arrayBuffer();
  if (size != null && bytes.byteLength !== size) throw Error('Unexpected traffic table length');
  return bytes;
}

function compressed(ref, root, request) {
  const url = new URL(ref.gzip.file, root).href;
  let entry = packed.get(ref);
  if (entry?.url !== url) {
    entry = {url, bytes:download(url,ref.gzip.bytes,request)};
    packed.set(ref,entry);
  }
  return entry.bytes;
}

export function prefetchTable(ref, root, request = fetch) {
  if (ref.gzip && typeof DecompressionStream === 'function') compressed(ref,root,request).catch(() => {});
}

export async function trafficTable(ref, root, request = fetch) {
  if (ref.gzip && typeof DecompressionStream === 'function') {
    try {
      const stream = new Blob([await compressed(ref,root,request)]).stream().pipeThrough(new DecompressionStream('gzip'));
      const decoded = await new Response(stream).arrayBuffer();
      if (decoded.byteLength !== ref.bytes) throw Error('Unexpected decoded traffic table length');
      return await verify(decoded,ref.sha256);
    } catch (error) {
      packed.delete(ref);
      console.warn('Using uncompressed traffic table:', error.message);
    }
  }
  return verify(await download(new URL(ref.file,root).href,ref.bytes,request),ref.sha256);
}
