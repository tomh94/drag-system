const MAX_POINTS = 600; // 60 s při 10 Hz

function createDepthChart(canvasId) {
    const ctx = document.getElementById(canvasId).getContext('2d');
    return new Chart(ctx, {
        type: 'line',
        data: {
            labels: [],
            datasets: [
                {
                    label: 'Vzdálenost (cm)',
                    data: [],
                    borderColor: '#e74c3c',
                    backgroundColor: 'rgba(231,76,60,0.05)',
                    borderWidth: 1.5,
                    pointRadius: 0,
                    tension: 0,
                },
                {
                    label: 'Hloubka (cm)',
                    data: [],
                    borderColor: '#2ecc71',
                    backgroundColor: 'rgba(46,204,113,0.05)',
                    borderWidth: 1.5,
                    pointRadius: 0,
                    tension: 0,
                },
            ],
        },
        options: {
            animation: false, // nutné pro real-time 10 Hz
            responsive: true,
            interaction: { mode: 'index', intersect: false },
            scales: {
                x: { display: false },
                y: {
                    ticks: { color: '#888' },
                    grid: { color: '#222' },
                    title: { display: true, text: 'cm', color: '#666' },
                },
            },
            plugins: {
                legend: { labels: { color: '#aaa', boxWidth: 12 } },
            },
        },
    });
}

function pushChartPoint(chart, ts, distanceMm, depthMm) {
    const label = new Date(ts * 1000).toLocaleTimeString();
    chart.data.labels.push(label);
    chart.data.datasets[0].data.push(distanceMm);
    chart.data.datasets[1].data.push(depthMm);

    if (chart.data.labels.length > MAX_POINTS) {
        chart.data.labels.shift();
        chart.data.datasets.forEach(ds => ds.data.shift());
    }

    chart.update('none'); // 'none' = přeskoč animaci, nejrychlejší update
}
