const SUBTYPES = [
  'any',
  'epidural',
  'intraparenchymal',
  'intraventricular',
  'subarachnoid',
  'subdural'
];

async function api(url, options = {}) {
  const res = await fetch(url, { credentials: 'same-origin', ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function priorityBadge(priority) {
  const p = (priority || 'Low').toLowerCase();
  const cls = p === 'high' ? 'badge-high' : p === 'medium' ? 'badge-medium' : 'badge-low';
  return `<span class="badge ${cls}">${escapeHtml(priority || 'Low')}</span>`;
}

function formatElapsed(iso) {
  if (!iso) return '—';
  const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  const d = Math.floor(diff / 86400);
  const h = Math.floor((diff % 86400) / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function startLiveTimers() {
  const update = () => {
    document.querySelectorAll('[data-elapsed]').forEach((el) => {
      el.textContent = formatElapsed(el.dataset.elapsed);
    });
  };
  update();
  setInterval(update, 1000);
}

function showAlert(id, msg, type = 'error') {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = msg;
  el.className = `alert show ${type === 'ok' ? 'alert-ok' : 'alert-error'}`;
}

async function initAuthGuard(requireSession) {
  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
      window.location.href = '/login.html';
    });
  }
  if (!requireSession) return null;
  try {
    const { user } = await api('/api/auth/me');
    const userBadge = document.getElementById('userBadge');
    if (userBadge) userBadge.textContent = user.userId;
    return user;
  } catch {
    window.location.href = '/login.html';
    return null;
  }
}

/* Login / Signup Page */
function initLoginPage() {
  let mode = 'login';
  const tabs = document.querySelectorAll('.tab-btn');
  const submitBtn = document.getElementById('authSubmit');
  const form = document.getElementById('authForm');

  tabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      mode = btn.dataset.mode;
      tabs.forEach((t) => t.classList.toggle('active', t === btn));
      submitBtn.textContent = mode === 'login' ? 'Sign In' : 'Create Account';
      document.getElementById('authAlert')?.classList.remove('show');
    });
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submitBtn.disabled = true;
    try {
      const payload = {
        email: document.getElementById('email').value.trim(),
        userId: document.getElementById('userId').value.trim(),
        password: document.getElementById('password').value
      };
      await api(`/api/auth/${mode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      window.location.href = '/dashboard.html';
    } catch (err) {
      showAlert('authAlert', err.message, 'error');
    } finally {
      submitBtn.disabled = false;
    }
  });
}

/* Dashboard Page */
async function initDashboardPage() {
  const user = await initAuthGuard(true);
  if (!user) return;
  try {
    const { stats, recentCases } = await api('/api/dashboard');
    document.getElementById('statTotal').textContent = stats.total;
    document.getElementById('statHigh').textContent = stats.high;
    document.getElementById('statAwaiting').textContent = stats.awaiting;
    document.getElementById('statReviewed').textContent = stats.reviewed;

    renderPriorityChart(stats);

    const tbody = document.getElementById('recentCasesBody');
    if (!recentCases.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="muted">No studies analyzed yet. Upload a brain CT scan to begin.</td></tr>';
    } else {
      tbody.innerHTML = recentCases.map((c) => `
        <tr>
          <td><a href="/viewer.html?id=${c.id}" style="color:var(--pink-soft);font-weight:600">${escapeHtml(c.study_code)}</a></td>
          <td>${priorityBadge(c.priority)}</td>
          <td><span class="badge badge-neutral">${escapeHtml(c.review_status)}</span></td>
          <td data-elapsed="${escapeHtml(c.created_at)}"></td>
        </tr>
      `).join('');
      startLiveTimers();
    }
  } catch (err) {
    showAlert('dashAlert', err.message, 'error');
  }
}

function renderPriorityChart(stats) {
  const container = document.getElementById('priorityChart');
  if (!container) return;
  const items = [
    { label: 'High', value: stats.high, color: 'var(--danger)' },
    { label: 'Medium', value: stats.medium, color: 'var(--warn)' },
    { label: 'Low', value: stats.low, color: 'var(--ok)' }
  ];
  const max = Math.max(1, ...items.map((i) => i.value));
  const bars = items.map((item, idx) => {
    const h = Math.round((item.value / max) * 120);
    const x = 44 + idx * 110;
    const y = 148 - h;
    return `
      <rect x="${x}" y="${y}" width="56" height="${Math.max(4, h)}" rx="8" fill="${item.color}" opacity="0.88" />
      <text x="${x + 28}" y="${y - 8}" text-anchor="middle" fill="#E8EEF9" font-size="13" font-weight="600">${item.value}</text>
      <text x="${x + 28}" y="172" text-anchor="middle" fill="#8FA0BF" font-size="12">${item.label}</text>
    `;
  }).join('');
  container.innerHTML = `
    <svg viewBox="0 0 360 190" width="100%" height="190" role="img" aria-label="Cases by AI research priority">
      <line x1="24" y1="148" x2="336" y2="148" stroke="rgba(232,238,249,0.12)" />
      ${bars}
    </svg>
  `;
}

/* Upload Page */
async function initUploadPage() {
  const user = await initAuthGuard(true);
  if (!user) return;

  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('fileInput');
  const fileList = document.getElementById('fileList');
  const fileCount = document.getElementById('fileCount');
  const form = document.getElementById('uploadForm');
  const submitBtn = document.getElementById('analyzeBtn');
  const progressBar = document.getElementById('uploadProgress');
  const progressLabel = document.getElementById('progressLabel');

  let selectedFiles = [];

  const renderFiles = () => {
    fileCount.textContent = `${selectedFiles.length} / 30 slices selected`;
    fileList.innerHTML = selectedFiles
      .map((f) => `<span class="file-chip">${escapeHtml(f.name)}</span>`)
      .join('');
  };

  const addFiles = (files) => {
    const valid = Array.from(files).filter((f) => /\.(png|dcm)$/i.test(f.name));
    if (valid.length !== files.length) {
      showAlert('uploadAlert', 'Only PNG (.png) and DICOM (.dcm) files are accepted.', 'error');
    }
    selectedFiles = valid.slice(0, 30);
    renderFiles();
  };

  dropzone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', (e) => addFiles(e.target.files));
  dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    addFiles(e.dataTransfer.files);
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const studyCode = document.getElementById('studyCode').value.trim();
    if (!studyCode || !selectedFiles.length) {
      showAlert('uploadAlert', 'Enter a study code and select at least one slice.', 'error');
      return;
    }

    submitBtn.disabled = true;
    progressBar.style.width = '20%';
    progressLabel.textContent = 'Uploading slices and running AI inference...';

    const timer = setInterval(() => {
      const cur = parseInt(progressBar.style.width, 10) || 20;
      if (cur < 88) progressBar.style.width = `${cur + 6}%`;
    }, 800);

    try {
      const fd = new FormData();
      fd.append('studyCode', studyCode);
      selectedFiles.forEach((f) => fd.append('files', f));

      const data = await api('/api/analyze', { method: 'POST', body: fd });
      clearInterval(timer);
      progressBar.style.width = '100%';
      progressLabel.textContent = 'Analysis complete. Opening viewer...';
      window.location.href = `/viewer.html?id=${data.case.id}`;
    } catch (err) {
      clearInterval(timer);
      progressBar.style.width = '0%';
      progressLabel.textContent = '';
      showAlert('uploadAlert', err.message, 'error');
      submitBtn.disabled = false;
    }
  });
}

/* Cases Page */
async function initCasesPage() {
  const user = await initAuthGuard(true);
  if (!user) return;

  try {
    const { cases } = await api('/api/cases');
    const tbody = document.getElementById('casesBody');
    if (!cases.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="muted">No cases found. Upload a study to get started.</td></tr>';
      return;
    }
    tbody.innerHTML = cases.map((c) => `
      <tr>
        <td style="font-weight:600">${escapeHtml(c.study_code)}</td>
        <td>${priorityBadge(c.priority)}</td>
        <td><span class="badge badge-neutral">${escapeHtml(c.review_status)}</span></td>
        <td data-elapsed="${escapeHtml(c.created_at)}"></td>
        <td><a class="btn btn-secondary" style="padding:6px 14px;font-size:0.82rem" href="/viewer.html?id=${c.id}">Open Viewer</a></td>
      </tr>
    `).join('');
    startLiveTimers();
  } catch (err) {
    showAlert('casesAlert', err.message, 'error');
  }
}

/* Viewer Page */
async function initViewerPage() {
  const user = await initAuthGuard(true);
  if (!user) return;

  const id = new URLSearchParams(window.location.search).get('id');
  if (!id) {
    showAlert('viewerAlert', 'No case ID specified. Select a study from Cases.', 'error');
    return;
  }

  try {
    const { case: c } = await api(`/api/cases/${id}`);
    document.getElementById('studyTitle').textContent = `Study ${c.study_code}`;
    document.getElementById('prioritySlot').innerHTML = priorityBadge(c.priority);
    document.getElementById('topSliceBadge').textContent = `Top slice #${Number(c.top_slice_index ?? 0) + 1}`;

    const origImg = document.getElementById('origImg');
    const heatImg = document.getElementById('heatImg');
    const toSrc = (b64) => !b64 ? '' : (b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`);
    origImg.src = toSrc(c.original_png_base64);
    heatImg.src = toSrc(c.heatmap_png_base64);

    const slider = document.getElementById('opacitySlider');
    const opacityVal = document.getElementById('opacityVal');
    let viewMode = 'heatmap';

    const updateOverlay = () => {
      const alpha = viewMode === 'original' ? 0 : Number(slider.value) / 100;
      heatImg.style.opacity = String(alpha);
      opacityVal.textContent = `${Math.round(alpha * 100)}%`;
    };
    updateOverlay();

    document.querySelectorAll('.toggle-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        viewMode = btn.dataset.view;
        document.querySelectorAll('.toggle-btn').forEach((b) => b.classList.toggle('active', b === btn));
        updateOverlay();
      });
    });
    slider.addEventListener('input', () => {
      viewMode = 'heatmap';
      document.querySelectorAll('.toggle-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === 'heatmap'));
      updateOverlay();
    });

    // Animated probability bars
    const probs = c.exam_probabilities || {};
    const probContainer = document.getElementById('probBars');
    probContainer.innerHTML = SUBTYPES.map((key) => {
      const pct = Math.max(0, Math.min(100, Math.round((Number(probs[key] ?? 0)) * 100)));
      return `
        <div>
          <div class="prob-row-head">
            <span class="prob-name">${key}</span>
            <span class="prob-val">${pct}%</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" data-target="${pct}"></div>
          </div>
        </div>
      `;
    }).join('');
    requestAnimationFrame(() => {
      probContainer.querySelectorAll('.progress-fill').forEach((bar) => {
        bar.style.width = `${bar.dataset.target}%`;
      });
    });

    // Slice disagreement indicator
    const disEl = document.getElementById('disagreementVal');
    const disText = String(c.slice_disagreement ?? 'Low');
    const isHighDis = disText.toLowerCase().includes('high');
    disEl.innerHTML = `<span class="badge ${isHighDis ? 'badge-medium' : 'badge-low'}">${escapeHtml(disText)}</span>`;

    // Per-slice SVG line chart
    renderSliceLineChart(c.slice_any_probabilities || []);

    // Reviewer notes & status
    document.getElementById('reviewerNotes').value = c.reviewer_notes || '';
    const statusRadio = document.querySelector(`input[name="reviewStatus"][value="${c.review_status}"]`);
    if (statusRadio) statusRadio.checked = true;

    document.getElementById('reviewForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const selected = document.querySelector('input[name="reviewStatus"]:checked');
      if (!selected) {
        showAlert('viewerAlert', 'Please choose a review status.', 'error');
        return;
      }
      const saveBtn = document.getElementById('saveReviewBtn');
      saveBtn.disabled = true;
      try {
        await api(`/api/cases/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            review_status: selected.value,
            reviewer_notes: document.getElementById('reviewerNotes').value
          })
        });
        showAlert('viewerAlert', 'Review saved.', 'ok');
      } catch (err) {
        showAlert('viewerAlert', err.message, 'error');
      } finally {
        saveBtn.disabled = false;
      }
    });
  } catch (err) {
    showAlert('viewerAlert', err.message, 'error');
  }
}

function renderSliceLineChart(values) {
  const container = document.getElementById('sliceChart');
  if (!container) return;
  if (!values.length) {
    container.innerHTML = '<p class="muted" style="font-size:0.85rem">No per-slice probabilities available.</p>';
    return;
  }
  const w = 360;
  const h = 110;
  const pad = 16;
  const step = values.length > 1 ? (w - pad * 2) / (values.length - 1) : 0;
  const pts = values.map((v, i) => {
    const x = pad + i * step;
    const y = h - pad - Math.max(0, Math.min(1, Number(v))) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');

  container.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="Per-slice any probability">
      <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="rgba(232,238,249,0.12)" />
      <line x1="${pad}" y1="${pad}" x2="${w - pad}" y2="${pad}" stroke="rgba(232,238,249,0.06)" stroke-dasharray="3 3" />
      <polyline fill="none" stroke="#EC4899" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" points="${pts}" />
    </svg>
  `;
}

function initNeuralBackground() {
  if (document.getElementById('neural-bg')) return;
  const canvas = document.createElement('canvas');
  canvas.id = 'neural-bg';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let w = 0;
  let h = 0;
  let nodes = [];

  const resize = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = window.innerWidth;
    h = window.innerHeight;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const count = Math.max(28, Math.min(68, Math.floor((w * h) / 22000)));
    nodes = Array.from({ length: count }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.45,
      vy: (Math.random() - 0.5) * 0.45,
      r: 1.6 + Math.random() * 1.8
    }));
  };

  const draw = () => {
    ctx.clearRect(0, 0, w, h);
    const maxDist = 155;

    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      if (!reducedMotion) {
        a.x += a.vx;
        a.y += a.vy;
        if (a.x < 0 || a.x > w) a.vx *= -1;
        if (a.y < 0 || a.y > h) a.vy *= -1;
      }

      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dist = Math.hypot(dx, dy);
        if (dist < maxDist) {
          const alpha = (1 - dist / maxDist) * 0.32;
          ctx.strokeStyle = `rgba(236, 72, 153, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }

      ctx.fillStyle = 'rgba(249, 168, 212, 0.72)';
      ctx.beginPath();
      ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
      ctx.fill();
    }

    if (!reducedMotion) requestAnimationFrame(draw);
  };

  resize();
  draw();
  window.addEventListener('resize', resize);
}

document.addEventListener('DOMContentLoaded', () => {
  initNeuralBackground();
  const page = document.body.dataset.page;
  if (page === 'login') initLoginPage();
  else if (page === 'dashboard') initDashboardPage();
  else if (page === 'upload') initUploadPage();
  else if (page === 'cases') initCasesPage();
  else if (page === 'viewer') initViewerPage();
});


/* animated neural network background */
(function(){
  function start(){
    var c=document.createElement('canvas');
    c.style.cssText='position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;';
    document.body.appendChild(c);
    var x=c.getContext('2d'),w,h,P=[];
    function size(){
      w=c.width=innerWidth;h=c.height=innerHeight;
      var n=Math.min(90,Math.floor(w*h/16000));P=[];
      for(var i=0;i<n;i++)P.push({x:Math.random()*w,y:Math.random()*h,vx:(Math.random()-.5)*.4,vy:(Math.random()-.5)*.4});
    }
    size();addEventListener('resize',size);
    function draw(){
      x.clearRect(0,0,w,h);
      for(var i=0;i<P.length;i++){
        var p=P[i];p.x+=p.vx;p.y+=p.vy;
        if(p.x<0||p.x>w)p.vx*=-1;
        if(p.y<0||p.y>h)p.vy*=-1;
        x.beginPath();x.arc(p.x,p.y,2,0,6.283);x.fillStyle='rgba(236,72,153,.8)';x.fill();
        for(var j=i+1;j<P.length;j++){
          var q=P[j],dx=p.x-q.x,dy=p.y-q.y,d=Math.sqrt(dx*dx+dy*dy);
          if(d<130){x.strokeStyle='rgba(244,114,182,'+(1-d/130)*.35+')';x.lineWidth=1;x.beginPath();x.moveTo(p.x,p.y);x.lineTo(q.x,q.y);x.stroke();}
        }
      }
      requestAnimationFrame(draw);
    }
    draw();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();