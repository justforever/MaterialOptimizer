/* ============================================================
   極簡 .xlsx 產生器（零相依、可離線、瀏覽器與 Node 皆可用）
   ------------------------------------------------------------
   .xlsx 本質上是一個 ZIP，裡面放幾個 XML。這裡用「不壓縮 (store)」
   的方式封裝 ZIP，所以不需要 SheetJS / JSZip 等外部套件，
   放在 NAS 或離線環境也能匯出。

   用法：
     var bytes = XlsxWriter.build([
       { name: '工作表1', cols: [10, 20], freezeHeader: true,
         rows: [ [{v:'標題', s:'header'}, {v:'數值', s:'header'}],
                 ['長度', {v: 1.234, s:'n3'}] ] }
     ]);                       // → Uint8Array（.xlsx 檔內容）

   儲存格可為：字串、數字、null（留空），或 {v, s}，s 是樣式名稱：
     header 表頭 | n3 三位小數 | money 金額 | pct 百分比 | int 整數
     bold 粗體 | boldN3 / boldInt / boldMoney 粗體版（合計列用）
   ============================================================ */
var XlsxWriter = (function () {
  'use strict';

  var STYLE = { header: 1, n3: 2, money: 3, pct: 4, bold: 5, int: 6,
                boldN3: 7, boldInt: 8, boldMoney: 9 };

  var NS_MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  var NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  var NS_PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
  var XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

  // ---------- CRC32 ----------
  var crcTable = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // ---------- ZIP（store，不壓縮）----------
  function zip(files) {
    var enc = new TextEncoder();
    var now = new Date();
    var dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    var dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    var parts = [], central = [], offset = 0;

    files.forEach(function (f) {
      var name = enc.encode(f.name);
      var data = f.data;
      var crc = crc32(data);

      var lh = new Uint8Array(30 + name.length);
      var lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);          // version needed
      lv.setUint16(6, 0x0800, true);      // flag: 檔名為 UTF-8
      lv.setUint16(8, 0, true);           // method 0 = store
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, data.length, true);
      lv.setUint16(26, name.length, true);
      lv.setUint16(28, 0, true);
      lh.set(name, 30);

      var ch = new Uint8Array(46 + name.length);
      var cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);          // version made by
      cv.setUint16(6, 20, true);          // version needed
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, offset, true);     // 其餘欄位（extra/comment/disk/attrs）皆為 0
      ch.set(name, 46);

      parts.push(lh, data);
      central.push(ch);
      offset += lh.length + data.length;
    });

    var cdSize = central.reduce(function (n, c) { return n + c.length; }, 0);
    var eocd = new Uint8Array(22);
    var ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);

    var all = parts.concat(central, [eocd]);
    var total = all.reduce(function (n, p) { return n + p.length; }, 0);
    var out = new Uint8Array(total);
    var pos = 0;
    all.forEach(function (p) { out.set(p, pos); pos += p.length; });
    return out;
  }

  // ---------- XML 輔助 ----------
  function esc(s) {
    return String(s)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')   // XML 1.0 不允許的控制字元
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function colName(i) {                // 0 → A, 25 → Z, 26 → AA
    var s = '';
    for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s;
    return s;
  }

  function safeSheetName(name, used) {
    var n = String(name).replace(/[\\\/?*\[\]:]/g, '-').slice(0, 31) || 'Sheet';
    var base = n, k = 2;
    while (used[n.toLowerCase()]) { n = base.slice(0, 28) + '(' + k++ + ')'; }
    used[n.toLowerCase()] = true;
    return n;
  }

  function cellXml(cell, ref) {
    if (cell === null || cell === undefined || cell === '') return '';
    var v = cell, s = 0;
    if (typeof cell === 'object') { v = cell.v; s = STYLE[cell.s] || 0; }
    if (v === null || v === undefined || v === '') {
      return s ? '<c r="' + ref + '" s="' + s + '"/>' : '';
    }
    var sAttr = s ? ' s="' + s + '"' : '';
    if (typeof v === 'number') {
      if (!isFinite(v)) return '';
      return '<c r="' + ref + '"' + sAttr + '><v>' + v + '</v></c>';
    }
    return '<c r="' + ref + '"' + sAttr + ' t="inlineStr"><is><t xml:space="preserve">' + esc(v) + '</t></is></c>';
  }

  function sheetXml(sh) {
    var x = [XML_HEAD, '<worksheet xmlns="', NS_MAIN, '">'];
    if (sh.freezeHeader) {
      x.push('<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
             '<selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>');
    }
    x.push('<sheetFormatPr defaultRowHeight="15"/>');
    if (sh.cols && sh.cols.length) {
      x.push('<cols>');
      sh.cols.forEach(function (w, i) {
        x.push('<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>');
      });
      x.push('</cols>');
    }
    x.push('<sheetData>');
    sh.rows.forEach(function (row, r) {
      var cells = '';
      for (var c = 0; c < row.length; c++) cells += cellXml(row[c], colName(c) + (r + 1));
      x.push('<row r="' + (r + 1) + '">' + cells + '</row>');
    });
    x.push('</sheetData></worksheet>');
    return x.join('');
  }

  function stylesXml() {
    function xf(numFmt, font, fill, align) {
      return '<xf numFmtId="' + numFmt + '" fontId="' + font + '" fillId="' + fill + '" borderId="0" xfId="0"' +
        (numFmt ? ' applyNumberFormat="1"' : '') + (font ? ' applyFont="1"' : '') + (fill ? ' applyFill="1"' : '') +
        (align ? ' applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>' : '/>');
    }
    return XML_HEAD + '<styleSheet xmlns="' + NS_MAIN + '">' +
      '<numFmts count="3"><numFmt numFmtId="164" formatCode="0.000"/><numFmt numFmtId="165" formatCode="#,##0.00"/>' +
      '<numFmt numFmtId="166" formatCode="0.0%"/></numFmts>' +
      '<fonts count="3">' +
        '<font><sz val="11"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="11"/><name val="Calibri"/></font>' +
      '</fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FF0369A1"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="10">' +
        xf(0, 0, 0) +            // 0 預設
        xf(0, 1, 2, true) +      // 1 header
        xf(164, 0, 0) +          // 2 n3
        xf(165, 0, 0) +          // 3 money
        xf(166, 0, 0) +          // 4 pct
        xf(0, 2, 0) +            // 5 bold
        xf(1, 0, 0) +            // 6 int
        xf(164, 2, 0) +          // 7 boldN3
        xf(1, 2, 0) +            // 8 boldInt
        xf(165, 2, 0) +          // 9 boldMoney
      '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>';
  }

  /** @param {{name:string, rows:Array, cols?:number[], freezeHeader?:boolean}[]} sheets
   *  @returns {Uint8Array} .xlsx 檔案內容 */
  function build(sheets) {
    var enc = new TextEncoder();
    var used = {};
    var names = sheets.map(function (s) { return safeSheetName(s.name, used); });

    var contentTypes = XML_HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map(function (_, i) {
        return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
      }).join('') + '</Types>';

    var rootRels = XML_HEAD + '<Relationships xmlns="' + NS_PKG_REL + '">' +
      '<Relationship Id="rId1" Type="' + NS_REL + '/officeDocument" Target="xl/workbook.xml"/></Relationships>';

    var workbook = XML_HEAD + '<workbook xmlns="' + NS_MAIN + '" xmlns:r="' + NS_REL + '"><sheets>' +
      names.map(function (n, i) {
        return '<sheet name="' + esc(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
      }).join('') + '</sheets></workbook>';

    var wbRels = XML_HEAD + '<Relationships xmlns="' + NS_PKG_REL + '">' +
      sheets.map(function (_, i) {
        return '<Relationship Id="rId' + (i + 1) + '" Type="' + NS_REL + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>';
      }).join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="' + NS_REL + '/styles" Target="styles.xml"/></Relationships>';

    var files = [
      { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
      { name: '_rels/.rels', data: enc.encode(rootRels) },
      { name: 'xl/workbook.xml', data: enc.encode(workbook) },
      { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(wbRels) },
      { name: 'xl/styles.xml', data: enc.encode(stylesXml()) }
    ];
    sheets.forEach(function (sh, i) {
      files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: enc.encode(sheetXml(sh)) });
    });
    return zip(files);
  }

  return { build: build, _internal: { crc32: crc32, colName: colName } };
})();

// Node.js（測試用）；瀏覽器直接使用全域的 XlsxWriter
if (typeof module !== 'undefined' && module.exports) module.exports = XlsxWriter;
