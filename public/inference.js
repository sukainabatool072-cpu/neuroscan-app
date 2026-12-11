(function () {
  const MODEL_URL = 'https://huggingface.co/sukii-20/neuroscan-onnx/resolve/main/neuroscan.onnx';
  const FC_URL = 'https://huggingface.co/sukii-20/neuroscan-onnx/resolve/main/fc.json';
  const CACHE_NAME = 'neuroscan-model-v1';
  const LABELS = ['epidural', 'intraparenchymal', 'intraventricular', 'subarachnoid', 'subdural', 'any'];
  const MEAN = [0.485, 0.456, 0.406];
  const STD = [0.229, 0.224, 0.225];
  const SIZE = 224;
  const DISCLAIMER = 'Research prototype. Algorithmic estimate only. Not for medical diagnosis. Heatmap is an explanation, not a lesion outline.';

  if (typeof ort !== 'undefined') {
    ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
  }

  let session = null;
  let fcData = null;

  async function fetchCachedBytes(url, onProgress) {
    let cache = null;
    try {
      if (typeof caches !== 'undefined') cache = await caches.open(CACHE_NAME);
    } catch (_) {}

    if (cache) {
      const cached = await cache.match(url);
      if (cached) {
        if (onProgress) onProgress(100);
        return new Uint8Array(await cached.arrayBuffer());
      }
    }

    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to download ${url} (${res.status})`);

    const total = Number(res.headers.get('Content-Length') || 0);
    let bytes;
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader();
      const chunks = [];
      let loaded = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.byteLength;
        if (onProgress) onProgress(total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : null);
      }
      bytes = new Uint8Array(loaded);
      let offset = 0;
      for (const c of chunks) { bytes.set(c, offset); offset += c.byteLength; }
    } else {
      if (onProgress) onProgress(null);
      bytes = new Uint8Array(await res.arrayBuffer());
      if (onProgress) onProgress(100);
    }

    if (cache) {
      try {
        await cache.put(url, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } }));
      } catch (_) {}
    }
    return bytes;
  }

  async function loadModel(onProgress) {
    if (session && fcData) {
      if (onProgress) onProgress(100);
      return { session, fcData };
    }
    try {
      if (typeof ort === 'undefined') throw new Error('ONNX Runtime Web failed to load.');
      const [modelBytes, fcBytes] = await Promise.all([
        fetchCachedBytes(MODEL_URL, onProgress),
        fetchCachedBytes(FC_URL)
      ]);
      fcData = JSON.parse(new TextDecoder().decode(fcBytes));
      session = await ort.InferenceSession.create(modelBytes, { executionProviders: ['wasm'] });
      return { session, fcData };
    } catch (err) {
      session = null;
      fcData = null;
      throw new Error(`Model loading failed: ${err.message || err}`);
    }
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Could not decode image: ${file.name}`)); };
      img.src = url;
    });
  }

  function sigmoid(x) {
    return 1 / (1 + Math.exp(-x));
  }

  function jetColor(v) {
    const r = Math.max(0, Math.min(1, 1.5 - Math.abs(4 * v - 3)));
    const g = Math.max(0, Math.min(1, 1.5 - Math.abs(4 * v - 2)));
    const b = Math.max(0, Math.min(1, 1.5 - Math.abs(4 * v - 1)));
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  }

  function buildHeatmapBase64(origImageData, features, weights) {
    const cam = new Float32Array(49);
    let min = Infinity, max = -Infinity;
    for (let p = 0; p < 49; p++) {
      let sum = 0;
      for (let k = 0; k < 2048; k++) sum += weights[k] * features[k * 49 + p];
      const v = sum > 0 ? sum : 0;
      cam[p] = v;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    const range = max - min;
    for (let p = 0; p < 49; p++) cam[p] = range > 0 ? (cam[p] - min) / range : 0;

    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    const ctx = canvas.getContext('2d');
    const out = ctx.createImageData(SIZE, SIZE);
    const src = origImageData.data;
    const dst = out.data;

    for (let y = 0; y < SIZE; y++) {
      const gy = (y / (SIZE - 1)) * 6;
      const y0 = Math.floor(gy), y1 = Math.min(6, y0 + 1), wy = gy - y0;
      for (let x = 0; x < SIZE; x++) {
        const gx = (x / (SIZE - 1)) * 6;
        const x0 = Math.floor(gx), x1 = Math.min(6, x0 + 1), wx = gx - x0;
        const v =
          cam[y0 * 7 + x0] * (1 - wx) * (1 - wy) +
          cam[y0 * 7 + x1] * wx * (1 - wy) +
          cam[y1 * 7 + x0] * (1 - wx) * wy +
          cam[y1 * 7 + x1] * wx * wy;
        const [hr, hg, hb] = jetColor(v);
        const idx = (y * SIZE + x) * 4;
        dst[idx] = Math.round(0.6 * src[idx] + 0.4 * hr);
        dst[idx + 1] = Math.round(0.6 * src[idx + 1] + 0.4 * hg);
        dst[idx + 2] = Math.round(0.6 * src[idx + 2] + 0.4 * hb);
        dst[idx + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);
    return canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
  }

  async function analyzeSlices(files, onStatus) {
    try {
      if (!session || !fcData) await loadModel();
      const sliceList = Array.from(files).slice(0, 10);
      if (!sliceList.length) throw new Error('No image slices provided.');

      const canvas = document.createElement('canvas');
      canvas.width = SIZE;
      canvas.height = SIZE;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      const maxProbs = new Float32Array(6);
      const sliceAnyProbs = [];
      let topIdx = 0;
      let topAny = -1;
      let topFeatures = null;
      let topImageData = null;
      let topOrigBase64 = '';

      for (let i = 0; i < sliceList.length; i++) {
        if (onStatus) onStatus(`Analyzing slice ${i + 1} of ${sliceList.length}...`);
        const img = await loadImageFromFile(sliceList[i]);
        ctx.clearRect(0, 0, SIZE, SIZE);
        ctx.drawImage(img, 0, 0, SIZE, SIZE);
        const imgData = ctx.getImageData(0, 0, SIZE, SIZE);
        const rgba = imgData.data;

        const inputData = new Float32Array(3 * SIZE * SIZE);
        const plane = SIZE * SIZE;
        for (let p = 0; p < plane; p++) {
          const j = p * 4;
          inputData[p] = (rgba[j] / 255 - MEAN[0]) / STD[0];
          inputData[plane + p] = (rgba[j + 1] / 255 - MEAN[1]) / STD[1];
          inputData[2 * plane + p] = (rgba[j + 2] / 255 - MEAN[2]) / STD[2];
        }

        const tensor = new ort.Tensor('float32', inputData, [1, 3, SIZE, SIZE]);
        const outputs = await session.run({ input: tensor });
        const logits = outputs.logits.data;
        const probs = new Array(6);
        for (let c = 0; c < 6; c++) {
          probs[c] = sigmoid(logits[c]);
          if (probs[c] > maxProbs[c]) maxProbs[c] = probs[c];
        }

        const anyProb = probs[5];
        sliceAnyProbs.push(anyProb);
        if (anyProb > topAny) {
          topAny = anyProb;
          topIdx = i;
          topFeatures = new Float32Array(outputs.features.data);
          topImageData = imgData;
          topOrigBase64 = canvas.toDataURL('image/png').replace(/^data:image\/png;base64,/, '');
        }

        await new Promise((r) => setTimeout(r, 0));
      }

      if (onStatus) onStatus('Generating heatmap...');
      const meanAny = sliceAnyProbs.reduce((a, b) => a + b, 0) / sliceAnyProbs.length;
      const variance = sliceAnyProbs.reduce((a, b) => a + (b - meanAny) ** 2, 0) / sliceAnyProbs.length;
      const sliceDisagreement = Math.sqrt(variance);

      const examProbabilities = {};
      for (let c = 0; c < 6; c++) examProbabilities[LABELS[c]] = maxProbs[c];

      const heatmapBase64 = buildHeatmapBase64(topImageData, topFeatures, fcData.fc_weight[5]);

      return {
        exam_probabilities: examProbabilities,
        slice_count: sliceList.length,
        top_slice_index: topIdx,
        slice_any_probabilities: sliceAnyProbs,
        slice_disagreement: sliceDisagreement,
        original_png_base64: topOrigBase64,
        heatmap_png_base64: heatmapBase64,
        disclaimer: DISCLAIMER
      };
    } catch (err) {
      throw new Error(`AI inference failed: ${err.message || err}`);
    }
  }

  window.loadModel = loadModel;
  window.analyzeSlices = analyzeSlices;
})();
