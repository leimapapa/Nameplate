const CDN_ROOT = 'https://cdn.jsdelivr.net/npm/manifold-3d@4.0.0/';
let manifoldPromise;

async function getManifold() {
  if (!manifoldPromise) {
    manifoldPromise = (async () => {
      const module = await import(`${CDN_ROOT}manifold.js`);
      const factory = module.default;
      const wasm = await factory({ locateFile: (path) => `${CDN_ROOT}${path}` });
      if (typeof wasm.setup === 'function') await wasm.setup();
      return wasm;
    })();
  }
  return manifoldPromise;
}

function buildBuffers(mesh) {
  const positions = mesh.vertProperties;
  const indices = mesh.triVerts;
  const stride = mesh.numProp;
  const triangles = indices.length / 3;
  const renderData = new Float32Array(triangles * 3 * 6);
  const stlBuffer = new ArrayBuffer(84 + triangles * 50);
  const view = new DataView(stlBuffer);
  const header = new TextEncoder().encode('Little Plate Studio | Manifold WASM solid mesh');
  new Uint8Array(stlBuffer, 0, Math.min(80, header.length)).set(header.subarray(0, 80));
  view.setUint32(80, triangles, true);
  let renderOffset = 0;
  let stlOffset = 84;

  for (let tri = 0; tri < triangles; tri += 1) {
    const i0 = indices[tri * 3];
    const i1 = indices[tri * 3 + 1];
    const i2 = indices[tri * 3 + 2];
    const a = [positions[i0 * stride], positions[i0 * stride + 1], positions[i0 * stride + 2]];
    const b = [positions[i1 * stride], positions[i1 * stride + 1], positions[i1 * stride + 2]];
    const c = [positions[i2 * stride], positions[i2 * stride + 1], positions[i2 * stride + 2]];
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const normal = [
      ab[1] * ac[2] - ab[2] * ac[1],
      ab[2] * ac[0] - ab[0] * ac[2],
      ab[0] * ac[1] - ab[1] * ac[0]
    ];
    const length = Math.hypot(normal[0], normal[1], normal[2]) || 1;
    normal[0] /= length; normal[1] /= length; normal[2] /= length;
    [a, b, c].forEach((point) => {
      for (let axis = 0; axis < 3; axis += 1) {
        renderData[renderOffset++] = point[axis];
      }
      renderData[renderOffset++] = normal[0];
      renderData[renderOffset++] = normal[1];
      renderData[renderOffset++] = normal[2];
    });
    for (let axis = 0; axis < 3; axis += 1) view.setFloat32(stlOffset + axis * 4, normal[axis], true);
    stlOffset += 12;
    [a, b, c].forEach((point) => {
      for (let axis = 0; axis < 3; axis += 1) view.setFloat32(stlOffset + axis * 4, point[axis], true);
      stlOffset += 12;
    });
    view.setUint16(stlOffset, 0, true);
    stlOffset += 2;
  }
  return { renderData, stlBuffer, triangles };
}

async function buildModel(payload) {
  const wasm = await getManifold();
  const { CrossSection } = wasm;
  const owned = [];
  const keep = (object) => { if (object) owned.push(object); return object; };
  try {
    const plateSection = keep(CrossSection.evenOdd(payload.plate));
    let solid = keep(plateSection.extrude(payload.thickness));

    for (const name of payload.names) {
      if (!name.contours || !name.contours.length) continue;
      const textSection = keep(CrossSection.nonZero(name.contours));
      if (textSection.isEmpty()) continue;
      const raised = keep(textSection.extrude(payload.relief).translate([0, 0, payload.thickness]));
      solid = keep(solid.add(raised));
    }

    if (solid.isEmpty()) throw new Error('The model is empty. Check the name outlines and plate shape.');
    const mesh = solid.getMesh();
    if (!mesh.triVerts || !mesh.triVerts.length) throw new Error('The geometry engine returned an empty mesh.');
    return buildBuffers(mesh);
  } finally {
    for (let i = owned.length - 1; i >= 0; i -= 1) {
      try { owned[i].delete(); } catch { /* A returned wrapper may already have been released. */ }
    }
  }
}

self.addEventListener('message', async (event) => {
  const { type, revision, payload } = event.data || {};
  if (type !== 'build') return;
  try {
    const result = await buildModel(payload);
    self.postMessage({ type: 'mesh', revision, triangles: result.triangles, geometry: result.renderData, stl: result.stlBuffer }, [result.renderData.buffer, result.stlBuffer]);
  } catch (error) {
    self.postMessage({ type: 'error', revision, message: error && error.message ? error.message : String(error) });
  }
});

getManifold().then(() => self.postMessage({ type: 'ready' })).catch((error) => {
  self.postMessage({ type: 'error', revision: -1, message: `Could not load the Manifold WASM module: ${error && error.message ? error.message : String(error)}` });
});
