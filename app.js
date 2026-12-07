/* ============================================================
   UI 綁定層：輸入解析、驗證、結果渲染。
   演算法在 solver.js（全域 CuttingStock）。
   ============================================================ */
/** 最近一次運算的結果與參數，供「匯出 Excel」使用 */
var lastExport = null;

function toggleCostInputs() {
    var isEnabled = document.getElementById('enableCost').checked;
    document.querySelectorAll('.price-input').forEach(function (input) {
        input.disabled = !isEnabled;
    });
}

/** 解析數字列表，同時回報無法辨識的字詞 */
function parseNumberList(raw) {
    var values = [], invalid = [];
    raw.split(/[,，\s]+/).forEach(function (token) {
        if (!token) return;
        var n = Number(token);
        if (!isFinite(n) || n <= 0) invalid.push(token); else values.push(n);
    });
    return { values: values, invalid: invalid };
}

function showMessages(list) {
    var box = document.getElementById('messages');
    box.innerHTML = '';
    list.forEach(function (m) {
        var div = document.createElement('div');
        div.className = 'message ' + m.type;
        div.textContent = m.text;   // textContent：不讓使用者輸入變成 HTML
        box.appendChild(div);
    });
}

function calculate() {
    var btn = document.getElementById('runBtn');
    var messages = [];

    var demandsIn = parseNumberList(document.getElementById('demandsInput').value);
    var fixedIn = parseNumberList(document.getElementById('fixedStocks').value);
    var varIn = parseNumberList(document.getElementById('varStocks').value);

    [['需求長度', demandsIn], ['定尺規格', fixedIn], ['不定尺規格', varIn]].forEach(function (pair) {
        if (pair[1].invalid.length) {
            messages.push({ type: 'warn', text: pair[0] + '中有無法辨識或非正數的項目已被忽略：' + pair[1].invalid.join(', ') });
        }
    });

    if (demandsIn.values.length === 0) {
        messages.push({ type: 'error', text: '請至少輸入一個有效的需求長度。' });
    }
    if (fixedIn.values.length === 0 && varIn.values.length === 0) {
        messages.push({ type: 'error', text: '請至少輸入一種原材規格。' });
    }
    if (messages.some(function (m) { return m.type === 'error'; })) {
        showMessages(messages);
        document.getElementById('resultsArea').style.display = 'none';
        return;
    }

    var isCostEnabled = document.getElementById('enableCost').checked;
    var pFixed = CuttingStock.safeNum(document.getElementById('fixedPrice').value, 1, 0);
    var pVar = CuttingStock.safeNum(document.getElementById('varPrice').value, 1, 0);
    var kerfRaw = document.getElementById('kerfInput').value;
    var kerf = CuttingStock.safeNum(kerfRaw, 0, 0);
    if (String(kerfRaw).trim() !== '' && kerf !== Number(kerfRaw)) {
        messages.push({ type: 'warn', text: '鋸路輸入無效，已以 0 計算。' });
    }

    var allowSplice = document.getElementById('allowSplice').checked;
    var minSpliceSeg = CuttingStock.safeNum(document.getElementById('minSpliceSeg').value, 0, 0);

    var allSpecs = fixedIn.values.map(function (s) { return { size: s, price: pFixed, isFixed: true }; })
        .concat(varIn.values.map(function (s) { return { size: s, price: pVar, isFixed: false }; }));

    btn.disabled = true;
    btn.textContent = '運算中…';
    // 讓瀏覽器先把 disabled 狀態畫出來，再進行同步運算
    setTimeout(function () {
        try {
            var result = CuttingStock.solve(demandsIn.values, allSpecs, kerf, isCostEnabled,
                { allowSplice: allowSplice, minSpliceSeg: minSpliceSeg });

            if (result.unfittable.length) {
                messages.push({
                    type: 'error',
                    text: '以下長度超過最大規格，無法裁切（其餘需求仍已排程）：' + result.unfittable.join(', ') +
                        (allowSplice ? '' : '。可勾選「允許接料」改為拆段處理。')
                });
            }
            if (result.splices.length) {
                var joints = result.splices.reduce(function (n, sp) { return n + sp.segments.length - 1; }, 0);
                messages.push({
                    type: 'warn',
                    text: '已將 ' + result.splices.length + ' 件超過最大規格的需求拆段接料，共 ' + joints + ' 個接頭：' +
                        result.splices.map(function (sp) {
                            return fmt(sp.length) + ' = ' + sp.segments.map(function (x) { return fmt(x); }).join(' + ');
                        }).join('；') + '。焊接／接頭費用請另計。'
                });
            }
            messages.push({
                type: 'info',
                text: result.exact
                    ? '已取得最佳解（窮舉所有裁切組合）。'
                    : '需求件數較多，採用啟發式演算法求近似最佳解。'
            });
            showMessages(messages);

            if (result.bins.length === 0) {
                lastExport = null;
                document.getElementById('resultsArea').style.display = 'none';
                return;
            }
            lastExport = {
                result: result, isCostEnabled: isCostEnabled, kerf: kerf,
                pFixed: pFixed, pVar: pVar,
                allowSplice: allowSplice, minSpliceSeg: minSpliceSeg
            };
            render(result, isCostEnabled, kerf);
        } catch (err) {
            showMessages(messages.concat([{ type: 'error', text: '運算失敗：' + err.message }]));
            document.getElementById('resultsArea').style.display = 'none';
        } finally {
            btn.disabled = false;
            btn.textContent = '執行最佳化運算';
        }
    }, 0);
}

function fmt(n, digits) {
    return Number(n.toFixed(digits === undefined ? 3 : digits));
}

function render(result, isCostEnabled, kerf) {
    var bins = result.bins;
    document.getElementById('resultsArea').style.display = 'block';

    var totalCost = bins.reduce(function (a, b) { return a + b.cost; }, 0);
    var totalStockLen = bins.reduce(function (a, b) { return a + b.size; }, 0);
    var totalDemandLen = bins.reduce(function (a, b) {
        return a + b.items.reduce(function (x, y) { return x + y; }, 0);
    }, 0);
    var totalWaste = bins.reduce(function (a, b) { return a + b.waste; }, 0);
    var wasteFixed = bins.reduce(function (a, b) { return a + (b.isFixed ? b.waste : 0); }, 0);
    var wasteVar = bins.reduce(function (a, b) { return a + (b.isFixed ? 0 : b.waste); }, 0);
    var countFixed = bins.filter(function (b) { return b.isFixed; }).length;
    var countVar = bins.length - countFixed;

    document.getElementById('statCost').textContent = isCostEnabled
        ? '$' + totalCost.toLocaleString(undefined, { maximumFractionDigits: 2 })
        : 'N/A';
    document.getElementById('statUtil').textContent = totalStockLen > 0
        ? (totalDemandLen / totalStockLen * 100).toFixed(1) + '%'
        : '—';
    document.getElementById('statWaste').textContent = fmt(totalWaste) + ' m';
    document.getElementById('statCount').textContent = bins.length + ' 支';
    document.getElementById('statWasteFixed').textContent = countFixed
        ? fmt(wasteFixed) + ' m' : '—';
    document.getElementById('statWasteVar').textContent = countVar
        ? fmt(wasteVar) + ' m' : '—';

    var list = document.getElementById('binsList');
    list.innerHTML = '';
    var colors = ['#0284c7', '#0d9488', '#4f46e5', '#7c3aed', '#2563eb'];

    bins.forEach(function (bin, idx) {
        var div = document.createElement('div');
        div.className = 'bin-item';

        var head = document.createElement('div');
        head.className = 'bin-head';
        var title = document.createElement('strong');
        title.textContent = '#' + (idx + 1) + ' 規格 ' + fmt(bin.size) + 'm';
        var tag = document.createElement('span');
        tag.className = 'tag';
        tag.style.background = bin.isFixed ? '#0369a1' : '#db2777';
        tag.textContent = bin.isFixed ? '定尺' : '不定尺';
        head.appendChild(title);
        head.appendChild(tag);
        div.appendChild(head);

        var bar = document.createElement('div');
        bar.className = 'progress-bar';
        bin.items.forEach(function (it, i) {
            if (i > 0) {
                var k = document.createElement('div');
                k.className = 'segment kerf';
                k.title = '鋸路 ' + fmt(kerf) + 'm';
                bar.appendChild(k);
            }
            var seg = document.createElement('div');
            seg.className = 'segment';
            seg.style.flex = '0 0 ' + (it / bin.size * 100) + '%';
            seg.style.background = colors[i % colors.length];
            var t = bin.tags && bin.tags[i];
            seg.textContent = t ? '🔗' + fmt(it) : fmt(it);
            seg.title = fmt(it) + 'm' + (t ? '（接料段：' + spliceLabel(t) + '）' : '');
            if (t) seg.className += ' splice';
            bar.appendChild(seg);
        });
        if (bin.waste > 0) {
            var w = document.createElement('div');
            w.className = 'segment waste';
            w.style.flex = '1 1 auto';
            w.textContent = fmt(bin.waste) + 'm';
            w.title = '剩餘 ' + fmt(bin.waste) + 'm';
            bar.appendChild(w);
        }
        div.appendChild(bar);

        var meta = document.createElement('div');
        meta.className = 'bin-meta';
        meta.textContent = bin.items.length + ' 件　鋸路合計 ' + fmt(bin.kerfTotal) +
            'm　剩餘 ' + fmt(bin.waste) + 'm' + (isCostEnabled ? '　成本 $' + fmt(bin.cost, 2) : '');
        var spliceNotes = (bin.tags || []).filter(Boolean).map(spliceLabel);
        if (spliceNotes.length) meta.textContent += '　🔗 ' + spliceNotes.join('、');
        div.appendChild(meta);

        list.appendChild(div);
    });

    renderSplices(result.splices || []);

    // 依「規格 + 類別」彙總支數與餘料
    var stats = {};
    bins.forEach(function (bin) {
        var key = fmt(bin.size) + 'm|' + (bin.isFixed ? '定尺' : '不定尺');
        var s = stats[key] || (stats[key] = { count: 0, waste: 0, maxWaste: 0 });
        s.count += 1;
        s.waste += bin.waste;
        if (bin.waste > s.maxWaste) s.maxWaste = bin.waste;
    });

    var summaryBody = document.getElementById('summaryBody');
    summaryBody.innerHTML = '';
    Object.keys(stats).sort(function (a, b) { return parseFloat(a) - parseFloat(b); }).forEach(function (key) {
        var row = summaryBody.insertRow();
        var parts = key.split('|');
        var s = stats[key];
        row.insertCell(0).textContent = parts[0];
        row.insertCell(1).textContent = parts[1];
        var cell = row.insertCell(2);
        var strong = document.createElement('strong');
        strong.textContent = s.count;
        cell.appendChild(strong);
        row.insertCell(3).textContent = fmt(s.waste);
        row.insertCell(4).textContent = fmt(s.maxWaste);
    });
}

/** 接料段的說明文字，例：「需求 8m 第 2/2 段」 */
function spliceLabel(t) {
    return '需求 ' + fmt(t.demand) + 'm 第 ' + t.seg + '/' + t.of + ' 段';
}

function renderSplices(splices) {
    var section = document.getElementById('spliceSection');
    var body = document.getElementById('spliceBody');
    body.innerHTML = '';
    section.style.display = splices.length ? 'block' : 'none';
    splices.forEach(function (sp) {
        var row = body.insertRow();
        row.insertCell(0).textContent = fmt(sp.length) + 'm';
        row.insertCell(1).textContent = sp.segments.map(function (x) { return fmt(x); }).join(' + ');
        row.insertCell(2).textContent = sp.segments.length;
        row.insertCell(3).textContent = sp.segments.length - 1;
        row.insertCell(4).textContent = sp.bins.map(function (b) { return '#' + b; }).join('、');
    });
}

/* ============================================================
   匯出 Excel：把最近一次的分配結果輸出成 .xlsx
   工作表：摘要 / 分配結果（每支母材一列）/ 逐件明細 / 採購清單
   ============================================================ */
function r3(n) { return Math.round(n * 1000) / 1000; }   // 公釐精度，去除浮點雜訊
function sum(arr) { return arr.reduce(function (a, b) { return a + b; }, 0); }

function buildExportSheets(e) {
    var bins = e.result.bins, cost = e.isCostEnabled;
    var H = function (t) { return { v: t, s: 'header' }; };
    var N = function (n) { return { v: r3(n), s: 'n3' }; };
    var money = function (n) { return { v: Math.round(n * 100) / 100, s: 'money' }; };
    var catOf = function (b) { return b.isFixed ? '定尺' : '不定尺'; };

    var used = function (b) { return sum(b.items); };
    var totalDemand = sum(bins.map(used));
    var totalStock = sum(bins.map(function (b) { return b.size; }));
    var wasteOf = function (fixed) {
        return sum(bins.filter(function (b) { return b.isFixed === fixed; }).map(function (b) { return b.waste; }));
    };
    var countFixed = bins.filter(function (b) { return b.isFixed; }).length;

    // ---- 摘要 ----
    var summary = [[H('項目'), H('數值')]];
    var add = function (label, value) { summary.push([{ v: label, s: 'bold' }, value]); };
    add('匯出時間', new Date().toLocaleString('zh-TW', { hour12: false }));
    add('求解方式', e.result.exact ? '最佳解（窮舉所有裁切組合）' : '啟發式（近似最佳解）');
    add('最佳化目標', cost ? '最低總成本' : '最省料');
    add('鋸路 (m)', N(e.kerf));
    if (cost) {
        add('定尺每米單價 ($)', money(e.pFixed));
        add('不定尺每米單價 ($)', money(e.pVar));
    }
    var splices = e.result.splices || [];
    var pieceCount = sum(bins.map(function (b) { return b.items.length; }));
    var jointCount = sum(splices.map(function (sp) { return sp.segments.length - 1; }));
    add('需求件數', { v: pieceCount - jointCount, s: 'int' });
    if (splices.length) add('裁切件數（含接料段）', { v: pieceCount, s: 'int' });
    add('使用母材支數', { v: bins.length, s: 'int' });
    add('　其中定尺 (支)', { v: countFixed, s: 'int' });
    add('　其中不定尺 (支)', { v: bins.length - countFixed, s: 'int' });
    add('需求總長度 (m)', N(totalDemand));
    add('母材總長度 (m)', N(totalStock));
    add('材料利用率', { v: totalStock > 0 ? totalDemand / totalStock : 0, s: 'pct' });
    add('鋸路合計 (m)', N(sum(bins.map(function (b) { return b.kerfTotal; }))));
    add('總餘料 (m)', N(sum(bins.map(function (b) { return b.waste; }))));
    add('　定尺餘料 (m)', N(wasteOf(true)));
    add('　不定尺餘料 (m)', N(wasteOf(false)));
    if (cost) add('預估總成本 ($)', money(sum(bins.map(function (b) { return b.cost; }))));
    add('允許接料', e.allowSplice ? '是' : '否');
    if (e.allowSplice) add('最短接料段 (m)', N(e.minSpliceSeg));
    if (splices.length) {
        add('接料需求件數', { v: splices.length, s: 'int' });
        add('接頭數（焊接處）', { v: jointCount, s: 'int' });
    }
    if (e.result.unfittable.length) add('超過最大規格、無法裁切 (m)', e.result.unfittable.join(', '));

    // ---- 分配結果：每支母材一列 ----
    var head = ['編號', '母材規格 (m)', '類別', '件數', '裁切內容 (m)', '實裝長度 (m)', '鋸路合計 (m)', '餘料 (m)', '利用率'];
    if (cost) head.push('成本 ($)');
    if (splices.length) head.push('接料段');
    var tagsText = function (b) { return (b.tags || []).filter(Boolean).map(spliceLabel).join('、'); };
    var alloc = [head.map(H)];
    bins.forEach(function (b, i) {
        var row = [
            { v: i + 1, s: 'int' }, N(b.size), catOf(b), { v: b.items.length, s: 'int' },
            b.items.map(function (x) { return r3(x); }).join(' + '),
            N(used(b)), N(b.kerfTotal), N(b.waste), { v: used(b) / b.size, s: 'pct' }
        ];
        if (cost) row.push(money(b.cost));
        if (splices.length) row.push(tagsText(b));
        alloc.push(row);
    });
    var totalRow = [{ v: '合計', s: 'bold' }, { v: r3(totalStock), s: 'boldN3' }, null,
        { v: sum(bins.map(function (b) { return b.items.length; })), s: 'boldInt' }, null,
        { v: r3(totalDemand), s: 'boldN3' },
        { v: r3(sum(bins.map(function (b) { return b.kerfTotal; }))), s: 'boldN3' },
        { v: r3(sum(bins.map(function (b) { return b.waste; }))), s: 'boldN3' }, null];
    if (cost) totalRow.push({ v: Math.round(sum(bins.map(function (b) { return b.cost; })) * 100) / 100, s: 'boldMoney' });
    alloc.push(totalRow);

    // ---- 逐件明細：每一件裁切一列（方便師傅對照下料）----
    var detailHead = ['母材編號', '母材規格 (m)', '類別', '第幾刀', '裁切長度 (m)'];
    if (splices.length) detailHead.push('接料');
    var detail = [detailHead.map(H)];
    bins.forEach(function (b, i) {
        b.items.forEach(function (it, k) {
            var row = [{ v: i + 1, s: 'int' }, N(b.size), catOf(b), { v: k + 1, s: 'int' }, N(it)];
            if (splices.length) row.push(b.tags && b.tags[k] ? spliceLabel(b.tags[k]) : '');
            detail.push(row);
        });
    });

    // ---- 採購清單：依規格 + 類別彙總 ----
    var stats = {}, order = [];
    bins.forEach(function (b) {
        var key = r3(b.size) + '|' + catOf(b);
        if (!stats[key]) { stats[key] = { size: b.size, cat: catOf(b), count: 0, waste: 0, maxWaste: 0, cost: 0 }; order.push(key); }
        var s = stats[key];
        s.count++; s.waste += b.waste; s.cost += b.cost;
        if (b.waste > s.maxWaste) s.maxWaste = b.waste;
    });
    order.sort(function (a, b) { return stats[a].size - stats[b].size || (stats[a].cat < stats[b].cat ? -1 : 1); });
    var purchaseHead = ['材料規格 (m)', '類別', '需要支數', '餘料合計 (m)', '最長單支餘料 (m)'];
    if (cost) purchaseHead.push('成本小計 ($)');
    var purchase = [purchaseHead.map(H)];
    order.forEach(function (k) {
        var s = stats[k];
        var row = [N(s.size), s.cat, { v: s.count, s: 'int' }, N(s.waste), N(s.maxWaste)];
        if (cost) row.push(money(s.cost));
        purchase.push(row);
    });
    var pTotal = [{ v: '合計', s: 'bold' }, null,
        { v: bins.length, s: 'boldInt' },
        { v: r3(sum(order.map(function (k) { return stats[k].waste; }))), s: 'boldN3' }, null];
    if (cost) pTotal.push({ v: Math.round(sum(order.map(function (k) { return stats[k].cost; })) * 100) / 100, s: 'boldMoney' });
    purchase.push(pTotal);

    var sheets = [
        { name: '摘要', rows: summary, cols: [26, 34], freezeHeader: true },
        { name: '分配結果', rows: alloc, cols: [8, 14, 9, 8, 52, 14, 14, 12, 10, 14, 40], freezeHeader: true },
        { name: '逐件明細', rows: detail, cols: [11, 14, 9, 9, 14, 24], freezeHeader: true },
        { name: '採購清單', rows: purchase, cols: [14, 9, 11, 14, 18, 14], freezeHeader: true }
    ];

    // ---- 接料清單：有接料時才輸出 ----
    if (splices.length) {
        var spliceRows = [['需求長度 (m)', '拆段方式 (m)', '段數', '接頭數', '各段所在母材'].map(H)];
        splices.forEach(function (sp) {
            spliceRows.push([N(sp.length), sp.segments.map(function (x) { return r3(x); }).join(' + '),
                { v: sp.segments.length, s: 'int' }, { v: sp.segments.length - 1, s: 'int' },
                sp.bins.map(function (b) { return '#' + b; }).join('、')]);
        });
        sheets.push({ name: '接料清單', rows: spliceRows, cols: [14, 26, 8, 8, 20], freezeHeader: true });
    }
    return sheets;
}

function exportExcel() {
    if (!lastExport) {
        showMessages([{ type: 'warn', text: '尚無可匯出的結果，請先執行最佳化運算。' }]);
        return;
    }
    try {
        var bytes = XlsxWriter.build(buildExportSheets(lastExport));
        var blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        var d = new Date();
        var pad = function (n) { return (n < 10 ? '0' : '') + n; };
        var name = '裁切分配結果_' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
            '_' + pad(d.getHours()) + pad(d.getMinutes()) + '.xlsx';
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    } catch (err) {
        showMessages([{ type: 'error', text: '匯出失敗：' + err.message }]);
    }
}
