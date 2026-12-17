/* PI engine — the single source of the proforma-invoice sheet.
 *
 * Both the catalog page (index.html) and the admin page (admin.html) build their print sheet
 * and Excel workbook through this file, so both export the exact same document. Layout,
 * column slots, category bands, bank block, remarks, payment codes and the company seal are
 * all defined once here.
 *
 * Usage from admin.html / index.html:
 *   PI.buildPIHTML(out, { autoPrint:false })// standalone HTML for print / iframe preview
 *   PI.exportPIWorkbook(out)                // ExcelJS .xlsx buffer + PI No.
 *
 * out = {
 *   buyer: { company, name, phone, email, date, contract },
 *   lines: [{ p, qty, unit }],
 *   cur: 'RMB' | 'USD',
 *   rate, rateLabel, rateStamp,            // USD exchange-rate caption (optional)
 *   config: { qr, seal }                   // optional; defaults to the admin localStorage keys
 * }
 */
(function (global) {
  'use strict';

  var PI_CATEGORY_LABEL = {
    'Car Charger': 'Car Chargers',
    'Car Bluetooth MP3': 'Car Bluetooth MP3',
    'Bluetooth Receiver': 'Bluetooth Receivers'
  };
  var PI_COMPANY = '深圳市广信义电子有限公司';
  var PI_ADDRESS_LINES = [
    'Address：Bld2,5FIr, Yufeng Industrial Area,Xitou New Village,Shangfen Community, Minzhi Str.,Longhua District,Shenzhen, Guangdong,China',
    '业务部：深圳市龙华区民治街道上芬社区西头新村宇丰工业区3号厂房502    http://www.gxykit.com',
    '生产部：广东省东莞市清溪镇百家路48号鸿伟产业园'
  ];
  var PI_SELLER = {
    company: PI_COMPANY,
    from: 'Jerry Zhang',
    mobile: '+86 18029173969',
    email: 'jerry@gxykit.com'
  };
  var PI_BANK = {
    accountName: PI_COMPANY,
    accountNumber: '0502100186486',
    bankName: '平安银行深圳梅龙支行'
  };
  var PI_TERMS = [
    ['Quotation Validity / 报价有效期',
     'This quotation is valid for 10 days from the date of issuance. （本报价自签发之日起有效期为 10 天。）'],
    ['Trade Term & Shipping / 贸易条款与运输',
     'Freight Prepaid to Client\u2019s address. All shipping costs will be borne by the Seller. （我方承担至客户地址的运费，运费已付。）'],
    ['Payment Terms / 付款条款',
     '100% Advance Payment is required prior to shipment. （需在发货前支付 100% 预付款。）'],
    ['Lead Time / 交货期',
     'Shipment will be effected within 2 working days upon receipt of full payment. （收到全款后 2 个工作日内安排发货。）']
  ];

  var QR_KEY = 'gxykit_quote_qr';
  var SEAL_KEY = 'gxykit_quote_seal';
  var QR_DEFAULT_FILE = { wechat: 'images/qr/wechat-pay.png', alipay: 'images/qr/alipay.png' };
  var QR_LABEL = { wechat: 'WeChat Pay', alipay: 'Alipay' };

  function esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // One standard value writer for every parameter slot (same rules as the catalog page).
  function specValue(value) {
    var s = String(value === null || value === undefined ? '' : value).replace(/\s+/g, ' ').trim();
    if (!s || /^(none|n\/?a|null|-+|—+)$/i.test(s)) return '';
    s = s.replace(/\s*\u2022\s*/g, ', ').replace(/\s*\|\s*/g, ', ').replace(/\s*[;；/]{1}\s*(?=[A-Za-z])/g, ', ');
    s = s.replace(/(\d)\s*[xX]\s*(?=\d)/g, '$1\u00D7');
    s = s.replace(/(\d)\s*[xX]\s*(?=[A-Za-z])/g, '$1\u00D7 ');
    s = s.replace(/(\d)\s+(?=(?:V|A|W|mAh|mA|Hz|KHz|MHz|GHz|cm|mm|kg|g|pcs|inch|in)\b)/g, '$1');
    s = s.replace(/\s*,\s*/g, ', ').replace(/(,\s*)+/g, ', ').replace(/,\s*$/, '');
    var seen = {};
    s = s.split(', ').filter(function (part) {
      var t = part.trim();
      if (!t) return false;
      var k = t.toLowerCase();
      if (seen[k]) return false;
      seen[k] = 1;
      return true;
    }).join(', ');
    return s;
  }

  function specRows(p) {
    var rows = [];
    var add = function (label, value) {
      var v = specValue(value);
      if (v) rows.push([label, v]);
    };
    add('Bluetooth', String(p.bt || '').replace(/^\s*(?:bt|bluetooth)\s*v?\s*/i, ''));
    add('Power', p.power);
    add('Input', p.input_v);
    add('Output', p.ports);
    add('Cable', p.cable);
    add('Size', p.dim);
    add('Certification', p.cert);
    return rows;
  }

  function readStore(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; }
  }

  // QR / seal configuration comes from the caller when supplied (the catalog page passes the
  // QUOTE_QR / QUOTE_SEAL constants published in data.js), otherwise from the admin's
  // localStorage keys. Both sides therefore share one normalization rule.
  function normQr(o) {
    var out = {};
    ['wechat', 'alipay'].forEach(function (k) {
      var v = (o && o[k]) || {};
      out[k] = { src: typeof v.src === 'string' ? v.src : '', show: v.show !== false };
    });
    return out;
  }

  function qrState(cfg) {
    var raw = (cfg && cfg.qr && typeof cfg.qr === 'object') ? cfg.qr : readStore(QR_KEY);
    return normQr(raw);
  }

  function qrKeys(cfg) {
    var st = qrState(cfg);
    return ['wechat', 'alipay'].filter(function (k) { return st[k].show; });
  }

  function qrSrc(kind, cfg) {
    var st = qrState(cfg)[kind] || {};
    var custom = String(st.src || '').trim();
    if (custom) return toAbs(custom);
    return toAbs(QR_DEFAULT_FILE[kind] || '');
  }

  function sealState(cfg) {
    var raw = (cfg && cfg.seal && typeof cfg.seal === 'object') ? cfg.seal : readStore(SEAL_KEY);
    raw = raw || {};
    return { src: typeof raw.src === 'string' ? raw.src : '', show: raw.show !== false };
  }

  var SEAL_DEFAULT_FILE = 'images/qr/seal.png';

  function absPath(p) {
    try { return new URL(p, global.location.href).href; } catch (e) { return p; }
  }

  // Relative image URLs must be absolute: the print window and ExcelJS canvas load them
  // outside the page's own document base. Data/remote URLs are already usable as-is.
  function toAbs(url) {
    var s = String(url || '').trim();
    if (!s) return '';
    if (/^(data:|https?:|blob:)/i.test(s)) return s;
    return absPath(s);
  }

  // Built-in seal when nothing was uploaded; absolute so the print window can load it too.
  function sealSrc(cfg) {
    var st = sealState(cfg);
    if (st.show === false) return '';
    var custom = String(st.src || '').trim();
    return custom ? toAbs(custom) : absPath(SEAL_DEFAULT_FILE);
  }

  // Exchange-rate caption shared by the HTML sheet and the workbook. withLock mirrors the
  // original catalog wording ("market reference, locked 2026-12-17" in the sheet and rate
  // row; the Excel remark drops the word "locked").
  function rateLine(data, withLock) {
    var rate = Number(data && data.rate) || 0;
    if (!(rate > 0)) return '';
    var parts = [];
    if (data.rateLabel) parts.push(String(data.rateLabel));
    if (data.rateStamp) parts.push((withLock === false ? '' : 'locked ') + String(data.rateStamp));
    return '1 USD = ' + rate.toFixed(4) + ' RMB' + (parts.length ? ' (' + parts.join(', ') + ')' : '');
  }

  // The site ships webp derivatives; data.js keeps the original .jpg names for reference.
  function webpUrl(url) {
    var s = String(url || '').trim();
    if (!s) return '';
    if (/^data:/i.test(s) || /^https?:/i.test(s)) return s;
    return s.replace(/^images\/(.+?)\.(jpe?g|png)$/i, 'images/webp/$1.webp');
  }

  function pictureBase64(url, w, h) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        try {
          var c = document.createElement('canvas');
          c.width = w; c.height = h;
          var ctx = c.getContext('2d');
          ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
          var r = Math.min(w / img.naturalWidth, h / img.naturalHeight);
          var dw = img.naturalWidth * r, dh = img.naturalHeight * r;
          ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
          resolve(c.toDataURL('image/png').split(',')[1] || '');
        } catch (e) { resolve(''); }
      };
      img.onerror = function () { resolve(''); };
      img.src = url;
    });
  }

  // The seal keeps its transparency; a white-filled copy would hide the payment code below it.
  function sealBase64(url, w, h) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        try {
          var c = document.createElement('canvas');
          c.width = w; c.height = h;
          var ctx = c.getContext('2d');
          var r = Math.min(w / img.naturalWidth, h / img.naturalHeight);
          var dw = img.naturalWidth * r, dh = img.naturalHeight * r;
          ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
          resolve(c.toDataURL('image/png').split(',')[1] || '');
        } catch (e) { resolve(''); }
      };
      img.onerror = function () { resolve(''); };
      img.src = url;
    });
  }

  var excelPromise = null;
  function loadExcelJS() {
    if (global.ExcelJS) return Promise.resolve(global.ExcelJS);
    if (excelPromise) return excelPromise;
    excelPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'vendor/exceljs.min.js';
      s.onload = function () { global.ExcelJS ? resolve(global.ExcelJS) : reject(new Error('ExcelJS unavailable')); };
      s.onerror = function () { excelPromise = null; reject(new Error('ExcelJS failed to load')); };
      document.head.appendChild(s);
    });
    return excelPromise;
  }

  function buildPIHTML(data, options) {
    options = options || {};
    var buyerInfo = data.buyer || {};
    var lines = (data.lines || []).filter(function (x) { return x && x.p; });
    var cur = data.cur || 'RMB';
    var date = buyerInfo.date || new Date().toISOString().slice(0, 10);
    var piNo = String(buyerInfo.contract || '').trim() || ('PI-' + date.replace(/-/g, ''));
    var cfg = data.config || {};
    var budget = function (n) { return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };

    var groups = [];
    lines.forEach(function (ln) {
      var g = groups.filter(function (x) { return x.category === ln.p.category; })[0];
      if (!g) { g = { category: ln.p.category, rows: [] }; groups.push(g); }
      g.rows.push(ln);
    });

    var body = '';
    var seq = 0;
    var total = 0;
    groups.forEach(function (g) {
      body += '<tr class="band"><td colspan="9">' + esc(PI_CATEGORY_LABEL[g.category] || g.category) + '</td></tr>';
      g.rows.forEach(function (ln) {
        var p = ln.p, unit = Number(ln.unit) || 0, amount = unit * (Number(ln.qty) || 0);
        seq += 1;
        total += amount;
        var rows = specRows(p);
        var specHTML = rows.length
          ? '<table class="spec">' + rows.map(function (x) {
              return '<tr><th>' + esc(x[0]) + '</th><td>' + esc(x[1]) + '</td></tr>';
            }).join('') + '</table>'
          : esc(p.type_en || p.category);
        body += '<tr>'
          + '<td class="c">' + seq + '</td>'
          + '<td class="c">' + esc(p.type_en || p.category) + '</td>'
          + '<td class="c strong">' + esc(p.model) + '</td>'
          + '<td class="c"><img src="' + esc(toAbs(webpUrl(p.image))) + '" alt=""></td>'
          + '<td class="spec-cell">' + specHTML + '</td>'
          + '<td class="r">' + (unit > 0 ? budget(unit) : 'TBA') + '</td>'
          + '<td class="c">' + esc(ln.qty) + '</td>'
          + '<td class="r strong">' + (amount > 0 ? budget(amount) : 'TBA') + '</td>'
          + '<td class="c small">Excl. tax</td>'
          + '</tr>';
      });
    });

    var totals = '<table class="totals">'
      + '<tr><td class="k">Product Total Cost (' + esc(cur) + ')</td><td class="v">' + budget(total) + '</td></tr>'
      + '<tr><td class="k">Amount (' + esc(cur) + ')</td><td class="v">' + budget(total) + '</td></tr>'
      + '</table>';

    var rateDesc = (cur === 'USD') ? rateLine(data) : '';
    var rateNote = rateDesc
      ? '<div class="rate">Exchange rate: ' + esc(rateDesc) + '</div>'
      : '';

    var keys = qrKeys(cfg);
    var seal = sealSrc(cfg);

    var buyer = '<div class="box"><b>Buyer:</b> ' + esc(buyerInfo.company || '\u2014')
      + '<br><b>ATTN:</b> ' + esc(buyerInfo.name || '\u2014')
      + '<br><b>Tel:</b> ' + esc(buyerInfo.phone || '\u2014')
      + '<br><b>Email:</b> ' + esc(buyerInfo.email || '\u2014')
      + '<br><b>Address:</b> <span class="fill"></span></div>';
    var seller = '<div class="box"><b>Seller:</b> ' + esc(PI_SELLER.company)
      + '<br><b>PI No.:</b> ' + esc(piNo)
      + '<br><b>From:</b> ' + esc(PI_SELLER.from) + ' &nbsp; <b>Mobile:</b> ' + esc(PI_SELLER.mobile)
      + '<br><b>Email:</b> ' + esc(PI_SELLER.email) + ' &nbsp; <b>Date:</b> ' + esc(date) + '</div>';

    var head = '<table class="main"><colgroup><col style="width:4.5%"><col style="width:13%"><col style="width:9%">'
      + '<col style="width:6%"><col style="width:35%"><col style="width:9.5%"><col style="width:6%"><col style="width:9.5%"><col style="width:7%"></colgroup>'
      + '<thead><tr><th>NO.</th><th>Product Name</th><th>Model</th><th>Picture</th><th>Product Parameter</th>'
      + '<th>Unit Price<br>(' + esc(cur) + ')</th><th>Qty<br>(pcs)</th><th>Amount<br>(' + esc(cur) + ')</th><th>Remark</th></tr></thead>'
      + '<tbody>' + body + '</tbody></table>';

    var compactPrint = !!(global.screen && global.screen.width && global.screen.width <= 900);
    var pageRule = compactPrint ? '@page{size:A4;margin:6mm}' : '@page{size:A4 landscape;margin:8mm}';
    var COMPACT_CSS = compactPrint ? ''
      + 'body{font-size:7.2pt}'
      + '.co{font-size:14pt}'
      + '.addr{font-size:6.2pt;line-height:1.35}'
      + '.title{font-size:10pt;letter-spacing:2px;margin:5px 0 4px}'
      + '.box{font-size:7pt;line-height:1.4;min-height:0;padding:4px 6px}'
      + 'table.main th,table.main td{font-size:6.6pt;padding:2px 3px}'
      + 'table.spec th,table.spec td{font-size:5.8pt;padding:1px 3px;line-height:1.25}'
      + 'tr.band td{font-size:6.6pt}'
      + 'img{width:30px;height:30px}'
      + '.totals td{font-size:6.8pt;padding:2px 5px}'
      + '.rate{font-size:6pt}'
      + '.pay{font-size:6.8pt;line-height:1.45;padding:4px 6px;margin-top:5px}'
      + '.pay h4{font-size:7.2pt;margin:0 0 2px}'
      + '.qrs img{height:108px;width:auto;max-width:96px}'
      + '.qrs .seal{width:44px;top:-3px}'
      + '.terms{font-size:6.2pt;line-height:1.45;margin-top:5px}'
      + '.terms b{font-size:6.4pt}'
      + '.sign{font-size:6.6pt;margin-top:8px}'
      + '.sign span{width:40%;padding-top:2px}'
      : '';

    var css = pageRule
      + '*{box-sizing:border-box}'
      + 'body{margin:0;color:#111;font:9pt/1.4 "Segoe UI",Arial,"Microsoft YaHei",sans-serif}'
      + '.head{text-align:center;border-bottom:1.5pt solid #111;padding-bottom:4px}'
      + '.co{font-size:17pt;font-weight:700;letter-spacing:.3px}'
      + '.addr{font-size:7.4pt;color:#333;line-height:1.45;margin-top:3px}'
      + '.title{text-align:center;font-size:13pt;font-weight:700;letter-spacing:3px;margin:7px 0 6px}'
      + '.parties{width:100%;border-collapse:collapse;margin-bottom:6px}'
      + '.parties td{vertical-align:top;width:50%;padding-right:8px}'
      + '.box{border:.6pt solid #b3b3b3;padding:5px 7px;font-size:8.2pt;line-height:1.55;min-height:52px}'
      + '.fill{display:inline-block;border-bottom:.5pt solid #999;width:150px}'
      + 'table.main{width:100%;border-collapse:collapse;table-layout:fixed}'
      + 'table.main th,table.main td{border:.6pt solid #999;padding:3px 4px;vertical-align:middle;font-size:8pt;word-wrap:break-word}'
      + 'table.main th{background:#fff;font-weight:700;text-align:center}'
      + 'table.main td.c{text-align:center}table.main td.r{text-align:right}table.main td.strong{font-weight:700}'
      + 'table.main td.small{font-size:7pt;color:#555}'
      + 'table.main td.spec-cell{padding:0}'
      + 'tr.band td{background:#B5C6EA;font-weight:700;text-align:left;font-size:8pt}'
      + 'table.spec{width:100%;border-collapse:collapse}'
      + 'table.spec th{width:23%;text-align:left;font-weight:700;font-size:7.2pt;color:#444;background:#fafafa;border:0;border-right:.4pt solid #ddd;padding:2px 4px}'
      + 'table.spec td{font-size:7.2pt;border:0;padding:2px 4px;line-height:1.35;text-align:left}'
      + 'img{width:44px;height:44px;object-fit:contain;display:block;margin:0 auto}'
      + '.totals{width:100%;border-collapse:collapse;margin-top:-1px}'
      + '.totals td{border:.6pt solid #999;padding:3px 6px;font-size:8.2pt}'
      + '.totals .k{text-align:right;font-weight:700;width:82%}.totals .v{text-align:right;font-weight:700;width:18%}'
      + '.rate{font-size:7.2pt;color:#555;text-align:right;padding:3px 0}'
      + '.pay{border:.6pt solid #999;padding:6px 8px;font-size:8pt;line-height:1.6;margin-top:8px}'
      + '.pay h4{margin:0 0 3px;font-size:8.6pt;letter-spacing:.5px}'
      + '.pay-flex{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}'
      + '.pay-rows{flex:1;min-width:0}'
      + '.qrs{display:flex;gap:8px;position:relative}'
      + '.qrs figure{margin:0;text-align:center}'
      + '.qrs img{display:block;height:132px;width:auto;max-width:118px;margin:0 auto 2px}'
      // The seal straddles the top edge of both posters: it sits on the brand/title band and the
      // blank header strip, stopping above the code patterns so both codes stay scannable.
      + '.qrs .seal{position:absolute;left:50%;top:-4px;transform:translateX(-50%);width:54px;height:auto;opacity:.92;pointer-events:none;z-index:2}'
      + '.qrs figcaption{font-size:6pt;line-height:1.2;color:#333}'
      + '.terms{font-size:7.4pt;line-height:1.6;margin-top:8px}'
      + '.terms b{font-size:7.8pt}'
      + '.terms ol{margin:2px 0 0 16px;padding:0}'
      + '.sign{display:flex;justify-content:space-between;font-size:8pt;margin-top:14px}'
      + '.sign span{border-top:.5pt solid #999;padding-top:3px;width:170px;text-align:center}'
      + '@media print{.sheet{page-break-inside:auto}tr{page-break-inside:avoid}'
      + COMPACT_CSS;

    var qrsHTML = keys.length
      ? '<div class="qrs">' + keys.map(function (k) {
          return '<figure><img src="' + esc(qrSrc(k, cfg)) + '" alt=""></figure>';
        }).join('')
        + (seal ? '<img class="seal" src="' + esc(seal) + '" alt="">' : '')
        + '</div>'
      : '';

    var doc = '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(piNo) + '</title>'
      + '<style>' + css + '</style></head><body><div class="sheet">'
      + '<div class="head"><div class="co">' + PI_COMPANY + '</div><div class="addr">' + PI_ADDRESS_LINES.join('<br>') + '</div></div>'
      + '<div class="title">PROFORMA INVOICE</div>'
      + '<table class="parties"><tr><td>' + buyer + '</td><td>' + seller + '</td></tr></table>'
      + head
      + totals
      + rateNote
      + '<div class="pay"><h4>PAYMENT INFORMATION</h4>'
      + '<div class="pay-flex"><div class="pay-rows">'
      + '<div><b>Account Name:</b> ' + esc(PI_BANK.accountName) + '</div>'
      + '<div><b>Account Number:</b> ' + esc(PI_BANK.accountNumber) + '</div>'
      + '<div><b>Bank Name:</b> ' + esc(PI_BANK.bankName) + '</div>'
      + '</div>'
      + qrsHTML + '</div></div>'
      + '<div class="terms"><b>REMARKS</b><ol>'
      + PI_TERMS.map(function (t) { return '<li><b>' + esc(t[0]) + ':</b> ' + esc(t[1]) + '</li>'; }).join('')
      + '<li><b>Tax / 税费:</b> Prices are exclusive of tax. （价格未税。）</li>'
      + '</ol></div>'
      + '<div class="sign"><span>Seller signature</span><span>Buyer signature</span></div>'
      + '</div>';

    if (options.autoPrint !== false) {
      doc += '<script>window.onload=function(){var im=document.images,n=im.length,c=0,done=false;'
        + 'var PW=' + (compactPrint ? 748 : 1077) + ',PH=' + (compactPrint ? 1077 : 748) + ';'
        + 'function fit(){var s=document.querySelector(".sheet");if(!s)return;'
        + 's.style.width=PW+"px";var need=s.scrollHeight;if(need>PH){s.style.zoom=(PH-30)/need}}'
        + 'function go(){if(done)return;done=true;fit();setTimeout(function(){window.print()},300)}'
        + 'function t(){if(++c>=n)go()}'
        + 'if(!n){go()}else{for(var k=0;k<n;k++){if(im[k].complete){t()}else{im[k].onload=t;im[k].onerror=t}}}}'
        + '<\/script>';
    }
    doc += '</body></html>';
    return doc;
  }

  function exportPIWorkbook(data) {
    var buyerInfo = data.buyer || {};
    var lines = (data.lines || []).filter(function (x) { return x && x.p; });
    var cur = data.cur || 'RMB';
    var date = buyerInfo.date || new Date().toISOString().slice(0, 10);
    var piNo = String(buyerInfo.contract || '').trim() || ('PI-' + date.replace(/-/g, ''));
    var cfg = data.config || {};
    var keys = qrKeys(cfg);
    var seal = sealSrc(cfg);
    var rateDesc = (cur === 'USD') ? rateLine(data) : '';
    var qrBox = { wechat: [156, 192], alipay: [156, 192] };

    return loadExcelJS().then(function (ExcelJS) {
      var picsPromise = Promise.all(lines.map(function (ln) {
        return pictureBase64(toAbs(webpUrl(ln.p.image)), 166, 120);
      }).concat(keys.map(function (k) {
        return pictureBase64(qrSrc(k, cfg), qrBox[k][0], qrBox[k][1]);
      })).concat(seal ? [sealBase64(seal, 96, 96)] : []));
      return picsPromise.then(function (all) {
        var pics = all.slice(0, lines.length);
        var qrPics = all.slice(lines.length, lines.length + keys.length);
        var sealB64 = seal ? all[all.length - 1] : '';
        var wb = new ExcelJS.Workbook();
        wb.creator = PI_COMPANY;
        var ws = wb.addWorksheet('PI');
        ws.views = [{ showGridLines: false }];
        var COLS = [5.9, 15.3, 14.9, 23, 38, 12.1, 11.7, 14, 13.8];
        ws.columns = COLS.map(function (w) { return { width: w }; });
        var FONT = '微软雅黑';
        var THIN = { style: 'thin', color: { argb: 'FF000000' } };
        var MED = { style: 'medium', color: { argb: 'FF000000' } };
        var BOX = { top: THIN, left: THIN, bottom: THIN, right: THIN };
        var put = function (range, value, o) {
          o = o || {};
          var a = String(range).split(':');
          var master = a[0];
          var end = a[1] || a[0];
          if (end !== master) ws.mergeCells(master + ':' + end);
          var m = ws.getCell(master);
          m.value = value;
          var r0 = m.row, c0 = m.col;
          var e = ws.getCell(end);
          for (var r = r0; r <= e.row; r++) {
            for (var c = c0; c <= e.col; c++) {
              var cell = ws.getCell(r, c);
              cell.font = { name: FONT, size: o.size || 11, bold: !!o.bold };
              cell.alignment = { horizontal: o.h || 'left', vertical: o.v || 'middle', wrapText: o.wrap !== false };
              cell.border = o.b || BOX;
              if (o.fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: o.fill } };
              if (o.numFmt && r === r0 && c === c0) cell.numFmt = o.numFmt;
            }
          }
          return m;
        };
        var height = function (row, pt) { ws.getRow(row).height = pt; };

        put('A1:I1', PI_COMPANY, { size: 28, bold: true, h: 'center', b: { top: MED, left: MED, right: MED } });
        height(1, 48);
        put('A2:I2', PI_ADDRESS_LINES.join('\n'), { size: 11, bold: true, h: 'left', b: { left: MED, right: MED } });
        height(2, 51);
        put('A3:I3', 'Invoice', { size: 20, bold: true, h: 'center', b: { left: MED, right: MED } });
        height(3, 35);
        put('A4', 'Date', { bold: true, h: 'center', b: { left: MED } });
        put('B4', date, { bold: true, h: 'center', b: {} });
        height(4, 23.6);
        put('A5:D5', 'Buyer:   ' + (buyerInfo.company || '\u2014')
          + '\nATTN:   ' + (buyerInfo.name || '\u2014')
          + '\nTel.:   ' + (buyerInfo.phone || '\u2014')
          + '\nEmail:   ' + (buyerInfo.email || '\u2014')
          + '\nAddress:   ', { size: 11, h: 'left', v: 'top' });
        put('E5:I5', 'Seller: ' + PI_SELLER.company
          + '\nPI No.: ' + piNo
          + '\nFrom: ' + PI_SELLER.from
          + '\nMobile: ' + PI_SELLER.mobile + '    Email: ' + PI_SELLER.email, { size: 11, h: 'left', v: 'top' });
        height(5, 126);

        var HEAD = [
          ['A6', 'NO.'], ['B6', 'Product name'], ['C6', 'Product model'], ['D6', 'Picture'],
          ['E6', 'Product Parameter'], ['F6', 'Unit Price (' + cur + ')'],
          ['G6', 'Quantities\n(pcs)'], ['H6', 'Amount (' + cur + ')'], ['I6', 'Remark']
        ];
        HEAD.forEach(function (h) { put(h[0], h[1], { bold: true, h: 'center', v: 'center', size: 11, b: { top: MED, left: THIN, right: THIN, bottom: THIN } }); });
        ws.getCell('A6').border = { top: MED, left: MED, right: THIN, bottom: THIN };
        ws.getCell('I6').border = { top: MED, left: THIN, right: MED, bottom: THIN };
        height(6, 39);

        var money = function (n) { return Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
        var row = 7;
        var seq = 0;
        var total = 0;
        lines.forEach(function (ln, idx) {
          if (idx === 0 || lines[idx - 1].p.category !== ln.p.category) {
            put('A' + row + ':I' + row, PI_CATEGORY_LABEL[ln.p.category] || ln.p.category,
              { bold: true, h: 'center', fill: 'FFB5C6EA' });
            height(row, 31);
            row += 1;
          }
          var p = ln.p;
          var unit = Number(ln.unit) || 0;
          var qty = Number(ln.qty) || 0;
          var amount = unit * qty;
          seq += 1;
          total += amount;
          var specs = specRows(p);
          var specText = specs.length
            ? specs.map(function (x) { return x[0] + ': ' + x[1]; }).join('\n')
            : (p.type_en || p.category || '');
          put('A' + row, seq, { h: 'center' });
          put('B' + row, p.type_en || p.category || '', { size: 10, h: 'center' });
          put('C' + row, p.model, { h: 'center', bold: true });
          put('D' + row, '', { h: 'center' });
          put('E' + row, specText, { size: 8, h: 'left', v: 'top' });
          put('F' + row, unit > 0 ? unit : 'TBA', { h: 'right', numFmt: '#,##0.00' });
          put('G' + row, qty, { h: 'center' });
          put('H' + row, amount > 0 ? amount : 'TBA', { h: 'right', bold: true, numFmt: '#,##0.00' });
          put('I' + row, 'Excl. tax', { size: 9, h: 'center' });
          height(row, 90);
          var b64 = pics[idx];
          if (b64) {
            var imgId = wb.addImage({ base64: b64, extension: 'png' });
            ws.addImage(imgId, {
              tl: { col: 3, row: row - 1 },
              ext: { width: 160, height: 116 },
              editAs: 'oneCell'
            });
          }
          row += 1;
        });

        put('A' + row + ':G' + row, 'Product Total Cost', { bold: true, h: 'right', b: { top: THIN, bottom: THIN, left: MED, right: THIN } });
        put('H' + row, total, { bold: true, h: 'center', numFmt: '#,##0.00' });
        put('I' + row, '', { b: { top: THIN, bottom: THIN, left: THIN, right: MED } });
        height(row, 24);
        row += 1;
        put('A' + row + ':G' + row, 'Amount (' + cur + ')', { bold: true, h: 'right', b: { top: THIN, bottom: THIN, left: MED, right: THIN } });
        put('H' + row, total, { bold: true, h: 'center', numFmt: '#,##0.00' });
        put('I' + row, '', { b: { top: THIN, bottom: THIN, left: THIN, right: MED } });
        height(row, 21);
        row += 1;
        if (rateDesc) {
          put('A' + row + ':I' + row, 'Exchange rate: ' + rateDesc, { size: 9, h: 'right', b: {} });
          height(row, 18);
          row += 1;
        }

        put('A' + row + ':I' + row, 'Payment Information', { size: 14, bold: true, h: 'left', b: { top: MED, left: MED, right: MED } });
        height(row, 24);
        row += 1;
        [['Account Name', PI_BANK.accountName],
         ['Account Number', PI_BANK.accountNumber],
         ['Bank Name', PI_BANK.bankName]].forEach(function (pr) {
          put('A' + row + ':B' + row, pr[0], { size: 11, h: 'left' });
          put('C' + row + ':I' + row, pr[1], { size: 11, h: 'left' });
          height(row, 16.5);
          row += 1;
        });

        if (keys.length) {
          var names = keys.map(function (k) { return QR_LABEL[k]; }).join(' / ');
          var namesCn = keys.map(function (k) { return k === 'wechat' ? '微信支付' : '支付宝'; }).join(' / ');
          put('A' + row + ':B' + row, 'Scan to pay', { bold: true, h: 'right', v: 'top' });
          put('C' + row, '', { h: 'center' });
          put('D' + row, '', { h: 'center' });
          put('F' + row + ':I' + row, names + '\nPlease quote the PI No. in the payment remark.\n收款码：' + namesCn + '，付款时请备注 PI 号。', { size: 9, h: 'left', v: 'top' });
          height(row, 172);
          keys.forEach(function (k, i) {
            if (!qrPics[i]) return;
            var qrId = wb.addImage({ base64: qrPics[i], extension: 'png' });
            // Fixed pixel size instead of a stretched cell range: viewers differ in how they map
            // row height to pixels, and stretching made the codes print over the rows below.
            ws.addImage(qrId, {
              tl: { col: [2.0, 3.42][i] || (2 + i), row: row - 1 },
              ext: { width: 156, height: 192 },
              editAs: 'oneCell'
            });
          });
          if (sealB64) {
            var sealId = wb.addImage({ base64: sealB64, extension: 'png' });
            // Straddles the top edge of both codes: covers the brand/title band, stops above the
            // code patterns.
            ws.addImage(sealId, {
              tl: { col: keys.length > 1 ? 3.2 : 2.62, row: row - 1 + 0.02 },
              ext: { width: 56, height: 56 },
              editAs: 'oneCell'
            });
          }
          row += 1;
          // Spacer row: the code images are taller than the text rows around them in some
          // viewers, so this keeps them from printing over the remarks below.
          height(row, 56);
          row += 1;
        }

        var remarks = ['Remarks / 备注'];
        PI_TERMS.forEach(function (t, i) { remarks.push((i + 1) + '. ' + t[0] + '：\n' + t[1]); });
        remarks.push('5. Tax / 税费：Prices are exclusive of tax. （价格未税。）');
        if (rateDesc) remarks.push('Exchange rate：' + rateLine(data, false));
        put('A' + row + ':I' + row, remarks.join('\n'), { size: 10, h: 'left', v: 'top' });
        height(row, 186);

        ws.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.3, right: 0.3, top: 0.3, bottom: 0.3, header: 0.2, footer: 0.2 } };
        return wb.xlsx.writeBuffer().then(function (buf) { return { buf: buf, piNo: piNo }; });
      });
    });
  }

  global.PI = {
    company: PI_COMPANY,
    buildPIHTML: buildPIHTML,
    exportPIWorkbook: exportPIWorkbook,
    qrKeys: qrKeys,
    qrSrc: qrSrc,
    sealSrc: sealSrc,
    specRows: specRows,
    esc: esc
  };
})(window);