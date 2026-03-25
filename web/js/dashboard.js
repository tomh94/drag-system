(function () {
    'use strict';

    // ── Stav ────────────────────────────────────────────────────────────────
    let latestData = null;
    let rafId = null;
    let chart = null;
    const chartBuffer = [];

    // Klouzavé průměry hloubky
    let depthBuf6  = [], sum6  = 0;
    let depthBuf1k = [], sum1k = 0;

    function pushDepth(depthCm) {
        if (!isFinite(depthCm)) return;
        if (depthBuf6.length >= 6)    { sum6  -= depthBuf6.shift(); }
        depthBuf6.push(depthCm);       sum6  += depthCm;

        if (depthBuf1k.length >= 1000) { sum1k -= depthBuf1k.shift(); }
        depthBuf1k.push(depthCm);      sum1k += depthCm;
    }

    function smoothDepth() { return depthBuf6.length  ? sum6  / depthBuf6.length  : 0; }
    function avgDepth1k()  { return depthBuf1k.length ? sum1k / depthBuf1k.length : 0; }

    // ── Canvas ──────────────────────────────────────────────────────────────
    const canvas = document.getElementById('horizon');
    const ctx = canvas.getContext('2d');
    let cssW = 0, cssH = 0, dpr = 1;
    let safeT = 0, safeL = 0, safeR = 0, safeB = 0;

    function readSafeArea() {
        const cs = getComputedStyle(document.documentElement);
        safeT = parseFloat(cs.getPropertyValue('--sat')) || 0;
        safeL = parseFloat(cs.getPropertyValue('--sal')) || 0;
        safeR = parseFloat(cs.getPropertyValue('--sar')) || 0;
        safeB = parseFloat(cs.getPropertyValue('--sab')) || 0;
    }

    function resizeCanvas() {
        dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        cssW = rect.width;
        cssH = rect.height;
        canvas.width  = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
        readSafeArea();
    }

    new ResizeObserver(() => resizeCanvas()).observe(canvas);

    // ── Router ───────────────────────────────────────────────────────────────
    function router() {
        showView(location.pathname.includes('/settings') ? 'settings' : 'horizon');
    }

    function showView(name) {
        const isHorizon = name === 'horizon';
        document.getElementById('view-horizon').classList.toggle('view--active', isHorizon);
        document.getElementById('view-settings').classList.toggle('view--active', !isHorizon);
        if (isHorizon) {
            resizeCanvas();
            startRenderLoop();
        } else {
            stopRenderLoop();
            initChartIfNeeded();
        }
    }

    window.addEventListener('popstate', router);
    window.addEventListener('load', router);

    // ── Render loop ──────────────────────────────────────────────────────────
    function startRenderLoop() {
        if (rafId !== null) return;
        const loop = () => { drawHorizon(latestData); rafId = requestAnimationFrame(loop); };
        rafId = requestAnimationFrame(loop);
    }

    function stopRenderLoop() {
        if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
    }

    // ── WebSocket ────────────────────────────────────────────────────────────
    function setConnected(ok) {
        const dot = document.getElementById('status-dot');
        dot.classList.toggle('connected', ok);
        dot.title = ok ? 'Připojeno' : 'Odpojeno';
    }

    function connectWS() {
        const proto = location.protocol === 'https:' ? 'wss' : 'ws';
        const ws = new WebSocket(`${proto}://${location.host}/ws`);
        ws.onopen  = () => setConnected(true);
        ws.onclose = () => { setConnected(false); setTimeout(connectWS, 2000); };
        ws.onerror = () => ws.close();
        ws.onmessage = (e) => {
            latestData = JSON.parse(e.data);
            if (latestData.calibrated && latestData.depth_mm != null) {
                pushDepth(latestData.depth_mm / 10);
            }
            updateCalibStatus(latestData);
            updateSettingsPanel(latestData);
            chartBuffer.push({ ts: latestData.ts, dist: latestData.distance_mm / 10, depth: latestData.depth_mm / 10 });
            if (chart) flushChartBuffer();
        };
    }

    // ── Kalibrace status (bottom overlay) ────────────────────────────────────
    function updateCalibStatus(d) {
        const cs = document.getElementById('calib-status');
        if (d.calibrated) {
            cs.textContent = `REF ${(d.reference_mm / 10).toFixed(1)} cm`;
            cs.className = 'calib-ok';
        } else {
            cs.textContent = 'NEKALIBROVÁNO';
            cs.className = 'calib-err';
        }
    }

    // ── Settings panel ────────────────────────────────────────────────────────
    function updateSettingsPanel(d) {
        setBadge('sensor-ok-badge', d.sensor_ok);
        setBadge('gyro-ok-badge',   d.gyro_ok);
        document.getElementById('calib-info-detail').textContent = d.calibrated
            ? `Reference: ${(d.reference_mm / 10).toFixed(1)} cm`
            : 'Nekalibrováno — nastav referenční výšku';
    }

    function setBadge(id, ok) {
        const el = document.getElementById(id);
        el.textContent = ok ? 'OK' : 'ERR';
        el.className = `badge ${ok ? 'badge--ok' : 'badge--err'}`;
    }

    // ── Chart (lazy) ─────────────────────────────────────────────────────────
    function initChartIfNeeded() {
        if (chart !== null) return;
        chart = createDepthChart('depth-chart');
        flushChartBuffer();
    }

    function flushChartBuffer() {
        while (chartBuffer.length > 0) {
            const p = chartBuffer.shift();
            pushChartPoint(chart, p.ts, p.dist, p.depth);
        }
    }

    // ── Kalibrace ────────────────────────────────────────────────────────────
    document.getElementById('calibrate-btn').addEventListener('click', async () => {
        const btn = document.getElementById('calibrate-btn');
        btn.disabled = true;
        btn.textContent = 'Kalibrace…';
        try {
            const res = await fetch('/api/calibrate', { method: 'POST' });
            if (!res.ok) throw new Error(await res.text());
            const data = await res.json();
            document.getElementById('calib-info-detail').textContent =
                `Reference: ${(data.reference_mm / 10).toFixed(1)} cm`;
        } catch (e) {
            alert('Kalibrace selhala: ' + e.message);
        } finally {
            btn.disabled = false;
            btn.textContent = 'Nastavit referenci';
        }
    });

    // ── drawTape ──────────────────────────────────────────────────────────────
    // Páskový indikátor (altimeter style). Vyšší hodnoty = výše.
    // Rozložení LEFT:  [čísla | dílky→ | box | ▶ šipka]   outer→inner
    // Rozložení RIGHT: [◀ šipka | box | ←dílky | čísla]   inner←outer
    function drawTape(tx, ty, tw, th, value, refValue, step, majorStep, pxPerUnit, side, valueColor, label) {
        const cy   = ty + th / 2;
        // Font se škáluje výškou pásky, ale je omezený šířkou aby se vešel do nmW
        const fz   = Math.max(11, Math.min(Math.round(th * 0.058), Math.round(tw * 0.21)));
        const ptrW = 13;
        const boxW = tw * 0.46;      // větší box — číslo se vejde
        const tkW  = tw * 0.15;      // zóna dílků
        const nmW  = tw - boxW - ptrW - tkW;

        // Zóna-koordináty (absolutní x)
        let numAnchor, numAlign, tickBase, tickToward, boxLeft, ptrTip;
        if (side === 'left') {
            // outer=left  inner=right
            // Čísla jsou levě zarovnaná od tx+4 — nikdy nevypadnou vlevo z obrazovky
            numAnchor  = tx + 4;
            numAlign   = 'left';
            tickBase   = tx + nmW;              // dílky od nmW doprava
            tickToward = 1;
            boxLeft    = tx + nmW + tkW;
            ptrTip     = tx + tw;               // šipka míří doprava
        } else {
            // outer=right  inner=left
            // Čísla jsou pravě zarovnaná od tx+tw-4 — nikdy nevypadnou vpravo
            ptrTip     = tx;                    // šipka míří doleva
            boxLeft    = tx + ptrW;
            tickBase   = tx + ptrW + boxW + tkW;
            tickToward = -1;
            numAnchor  = tx + tw - 4;           // čísla pravě zarovnaná u kraje
            numAlign   = 'right';
        }

        // Ořez pásky (bez tmavého pozadí — čísla plavou přímo na horizontu)
        ctx.save();
        ctx.beginPath();
        ctx.rect(tx, ty, tw, th);
        ctx.clip();

        // ── Dílky a čísla (s text-shadow pro čitelnost na barevném pozadí) ──
        const visRange = (th / 2 + 30) / pxPerUnit;
        const n0 = Math.floor((value - visRange) / step);
        const n1 = Math.ceil( (value + visRange) / step);
        ctx.font = `${fz}px monospace`;

        for (let n = n0; n <= n1; n++) {
            const v  = n * step;
            const vy = cy - (v - value) * pxPerUnit;
            const isMajor = n % (majorStep / step) === 0;
            const tickLen = isMajor ? tkW * 0.80 : tkW * 0.40;

            ctx.beginPath();
            ctx.moveTo(tickBase, vy);
            ctx.lineTo(tickBase + tickToward * tickLen, vy);
            ctx.strokeStyle = isMajor ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.20)';
            ctx.lineWidth   = isMajor ? 1.5 : 1;
            ctx.stroke();

            if (isMajor) {
                ctx.save();
                ctx.shadowColor = 'rgba(0,0,0,0.9)';
                ctx.shadowBlur  = 4;
                ctx.fillStyle    = 'rgba(255,255,255,0.75)';
                ctx.textAlign    = numAlign;
                ctx.textBaseline = 'middle';
                ctx.fillText(v, numAnchor, vy);
                ctx.restore();
            }
        }

        // ── Referenční čára (zelená, průměr 1000 čtení) ──
        if (refValue != null) {
            const ry = cy - (refValue - value) * pxPerUnit;
            if (ry > ty + 2 && ry < ty + th - 2) {
                ctx.beginPath();
                ctx.moveTo(tx, ry);
                ctx.lineTo(tx + tw, ry);
                ctx.strokeStyle = '#2ecc71';
                ctx.lineWidth   = 2;
                ctx.setLineDash([5, 4]);
                ctx.stroke();
                ctx.setLineDash([]);
            }
        }

        ctx.restore(); // zruší ořez

        // ── Hodnotový box: tmavý s barevným okrajem + šipka ──
        const boxH    = Math.max(20, fz * 1.85);
        const ptrBase = side === 'left' ? ptrTip - ptrW : ptrTip + ptrW;

        // Šipka (tenká, barva senzoru)
        ctx.fillStyle = valueColor;
        ctx.beginPath();
        ctx.moveTo(ptrTip,  cy);
        ctx.lineTo(ptrBase, cy - boxH / 2);
        ctx.lineTo(ptrBase, cy + boxH / 2);
        ctx.closePath();
        ctx.fill();

        // Tmavý box s barevným okrajem
        ctx.fillStyle = 'rgba(0,0,0,0.82)';
        ctx.fillRect(boxLeft, cy - boxH / 2, boxW, boxH);
        ctx.strokeStyle = valueColor;
        ctx.lineWidth   = 1.5;
        ctx.strokeRect(boxLeft, cy - boxH / 2, boxW, boxH);

        // Číslo v boxu (barva senzoru)
        ctx.fillStyle    = valueColor;
        ctx.font         = `bold ${fz + 1}px monospace`;
        ctx.textAlign    = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(value.toFixed(1), boxLeft + boxW / 2, cy);

        // ── Popisek pod páskou ──
        ctx.save();
        ctx.shadowColor  = 'rgba(0,0,0,0.9)';
        ctx.shadowBlur   = 3;
        ctx.fillStyle    = 'rgba(255,255,255,0.38)';
        ctx.font         = `${Math.max(9, fz - 3)}px monospace`;
        ctx.textAlign    = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(label, tx + tw / 2, ty + th + 5);
        ctx.restore();
    }

    // ── drawHorizon ───────────────────────────────────────────────────────────
    function drawHorizon(data) {
        if (cssW === 0 || cssH === 0) { resizeCanvas(); return; }

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        const W = cssW, H = cssH;
        const cx = W / 2, cy = H / 2;
        const D  = Math.sqrt(W * W + H * H);

        // ── Žádný signál ──
        if (!data) {
            ctx.fillStyle = '#1a1a1a';
            ctx.fillRect(0, 0, W, H);
            ctx.fillStyle = '#444';
            ctx.font = `bold ${Math.round(H * 0.06)}px monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('NO SIGNAL', cx, cy);
            return;
        }

        const pitch = data.pitch_deg || 0;
        const roll  = data.roll_deg  || 0;
        const PX_PER_DEG = (H / 2) / 45;

        // ── Obloha + terén (rotovaný svět) ──
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(-roll * Math.PI / 180);
        ctx.translate(0, pitch * PX_PER_DEG);

        const skyGrad = ctx.createLinearGradient(0, -D, 0, 0);
        skyGrad.addColorStop(0, '#0b2e5e');
        skyGrad.addColorStop(1, '#1a6bc4');
        ctx.fillStyle = skyGrad;
        ctx.fillRect(-D, -D * 1.1, D * 2, D * 1.1);

        const gndGrad = ctx.createLinearGradient(0, 0, 0, D);
        gndGrad.addColorStop(0, '#7a3a10');
        gndGrad.addColorStop(1, '#1e0900');
        ctx.fillStyle = gndGrad;
        ctx.fillRect(-D, 0, D * 2, D * 1.1);

        ctx.beginPath();
        ctx.moveTo(-D, 0);
        ctx.lineTo( D, 0);
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Pitch ladder
        const ladderDegs = [-45, -30, -20, -15, -10, -5, 5, 10, 15, 20, 30, 45];
        const fz = Math.max(11, Math.round(H * 0.038));
        ctx.font = `${fz}px monospace`;

        ladderDegs.forEach(deg => {
            const y = -deg * PX_PER_DEG;
            const major = Math.abs(deg) % 10 === 0;
            const halfW = major ? W * 0.11 : W * 0.06;

            ctx.beginPath();
            ctx.moveTo(-halfW, y);
            ctx.lineTo( halfW, y);
            ctx.strokeStyle = `rgba(255,255,255,${major ? 0.88 : 0.5})`;
            ctx.lineWidth = major ? 1.5 : 1;
            ctx.stroke();

            if (major) {
                ctx.fillStyle = 'rgba(255,255,255,0.82)';
                ctx.textAlign = 'left';
                ctx.textBaseline = 'middle';
                ctx.fillText(Math.abs(deg), halfW + 6, y);
                ctx.textAlign = 'right';
                ctx.fillText(Math.abs(deg), -halfW - 6, y);
            }
        });

        ctx.restore();

        // ── Referenční symbol letadla ──
        const arm  = W * 0.10;
        const wing = W * 0.065;
        const tick = H * 0.022;
        ctx.strokeStyle = '#f4e03a';
        ctx.lineWidth = 3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx - arm - wing, cy); ctx.lineTo(cx - arm, cy);
        ctx.moveTo(cx - arm, cy - tick); ctx.lineTo(cx - arm, cy + tick);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx + arm + wing, cy); ctx.lineTo(cx + arm, cy);
        ctx.moveTo(cx + arm, cy - tick); ctx.lineTo(cx + arm, cy + tick);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, 4, 0, Math.PI * 2);
        ctx.fillStyle = '#f4e03a';
        ctx.fill();

        // ── Roll páska nahoře (pod notchem) ──
        // safeT = env(safe-area-inset-top); dílky pásky sahají 15px nad tapeY
        const tapeY      = Math.max(safeT + 18, H * 0.07);
        const rollPxDeg  = W / 100;
        const rollMarks  = [-20, -10, 0, 10, 20];

        ctx.beginPath();
        ctx.moveTo(cx - 22 * rollPxDeg, tapeY);
        ctx.lineTo(cx + 22 * rollPxDeg, tapeY);
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.font = `${Math.max(9, Math.round(H * 0.025))}px monospace`;
        rollMarks.forEach(deg => {
            const x = cx + deg * rollPxDeg;
            ctx.beginPath();
            ctx.moveTo(x, tapeY);
            ctx.lineTo(x, tapeY - (deg === 0 ? 15 : 9));
            ctx.strokeStyle = 'rgba(255,255,255,0.75)';
            ctx.lineWidth = deg === 0 ? 2 : 1;
            ctx.stroke();
            if (deg !== 0) {
                ctx.fillStyle = 'rgba(255,255,255,0.45)';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';
                ctx.fillText(Math.abs(deg), x, tapeY + 3);
            }
        });

        const ptrX = Math.max(cx - 20 * rollPxDeg, Math.min(cx + 20 * rollPxDeg, cx + roll * rollPxDeg));
        ctx.beginPath();
        ctx.moveTo(ptrX,     tapeY - 1);
        ctx.lineTo(ptrX - 7, tapeY + 12);
        ctx.lineTo(ptrX + 7, tapeY + 12);
        ctx.closePath();
        ctx.fillStyle = '#fff';
        ctx.fill();

        // ── Hloubková páska (vlevo) ──
        const tapeW  = Math.max(110, W * 0.14);
        // Výška pásky: v portrait odečteme safe-area nahoře/dole
        const tapeH  = H * 0.74 - safeT - safeB;
        const tapeYt = safeT + (H - safeT - safeB - tapeH) / 2;
        const depthPxUnit = tapeH / 32;  // ~15 cm viditelných na každou stranu

        if (data.calibrated && depthBuf6.length > 0) {
            const sd = smoothDepth();
            const ad = depthBuf1k.length >= 10 ? avgDepth1k() : null;
            drawTape(0, tapeYt, tapeW, tapeH,
                sd, ad,
                5, 10, depthPxUnit,
                'left', '#2ecc71', 'HLOUB cm');
        } else {
            // Páska bez dat
            ctx.fillStyle = 'rgba(0,0,0,0.52)';
            ctx.fillRect(0, tapeYt, tapeW, tapeH);
            ctx.fillStyle = 'rgba(255,255,255,0.35)';
            ctx.font = `${Math.round(H * 0.04)}px monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('NEKAL', tapeW / 2, H / 2);
        }

        // ── Pitch páska (vpravo) ──
        const pitchPxUnit = tapeH / 44; // ~22° viditelných na každou stranu

        if (data.gyro_ok !== false && data.pitch_deg != null) {
            drawTape(W - tapeW, tapeYt, tapeW, tapeH,
                pitch, null,
                2, 10, pitchPxUnit,
                'right', '#f4e03a', 'PITCH °');
        } else {
            ctx.fillStyle = 'rgba(0,0,0,0.52)';
            ctx.fillRect(W - tapeW, tapeYt, tapeW, tapeH);
            ctx.fillStyle = 'rgba(255,255,255,0.35)';
            ctx.font = `${Math.round(H * 0.04)}px monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('GYRO', W - tapeW / 2, H / 2);
        }

        // ── Výstražné bannery ──
        if (data.gyro_ok === false)    drawBanner(cx, cy,          W, H, 'GYRO FAIL');
        if (data.sensor_ok === false)  drawBanner(cx, cy + H * 0.22, W, H, 'SENSOR FAIL');
    }

    function drawBanner(bx, by, W, H, text) {
        const bH = H * 0.18;
        ctx.fillStyle = 'rgba(160,0,0,0.65)';
        ctx.fillRect(bx - W * 0.26, by - bH / 2, W * 0.52, bH);
        ctx.fillStyle = '#fff';
        ctx.font = `bold ${Math.round(H * 0.075)}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, bx, by);
    }

    // ── Start ────────────────────────────────────────────────────────────────
    connectWS();

}());
