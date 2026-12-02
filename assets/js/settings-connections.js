/* Settings → Connections & API Keys Hub.
   All free webhooks & Apps Script bridges are active out-of-the-box; Admin/Owner
   can paste Meta (Instagram/Facebook), WhatsApp Cloud API, Google Ads, or
   IndiaMART API keys anytime and persist them to /api/crm/connections. */
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const CUSTOM_MARKS = Object.freeze({
    facebook: '<svg viewBox="0 0 24 24" width="26" height="26" fill="#1877F2" aria-hidden="true"><path d="M22 12a10 10 0 1 0-11.56 9.88v-6.99H7.9V12h2.54V9.8c0-2.5 1.49-3.89 3.78-3.89 1.09 0 2.24.2 2.24.2v2.46h-1.26c-1.24 0-1.63.77-1.63 1.56V12h2.77l-.44 2.89h-2.33v6.99A10 10 0 0 0 22 12z"/></svg>',
    'google-ads': '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"><path d="M3.6 17.8 9.9 6.9a2.4 2.4 0 0 1 4.16 2.4L7.76 20.2A2.4 2.4 0 0 1 3.6 17.8z" fill="#FBBC04"/><path d="M14.06 6.9 20.4 17.8a2.4 2.4 0 0 1-4.16 2.4L9.9 9.3a2.4 2.4 0 0 1 4.16-2.4z" fill="#4285F4"/><circle cx="5.7" cy="19" r="2.4" fill="#34A853"/></svg>',
    'google-forms': '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"><rect x="4" y="2.5" width="16" height="19" rx="2.5" fill="#7248B9"/><circle cx="8.2" cy="10" r="1" fill="#fff"/><rect x="10.8" y="9.2" width="5.5" height="1.6" rx=".8" fill="#fff"/><circle cx="8.2" cy="13.5" r="1" fill="#fff"/><rect x="10.8" y="12.7" width="5.5" height="1.6" rx=".8" fill="#fff"/><circle cx="8.2" cy="17" r="1" fill="#fff"/><rect x="10.8" y="16.2" width="4" height="1.6" rx=".8" fill="#fff"/></svg>',
    indiamart: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"><rect x="2.5" y="3" width="19" height="18" rx="4" fill="#DC2626"/><text x="12" y="15.5" text-anchor="middle" fill="#fff" font-family="system-ui,sans-serif" font-size="9.5" font-weight="800">IM</text></svg>',
    justdial: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"><rect x="2.5" y="3" width="19" height="18" rx="4" fill="#EA580C"/><text x="12" y="15.5" text-anchor="middle" fill="#fff" font-family="system-ui,sans-serif" font-size="9.5" font-weight="800">JD</text></svg>'
  });

  const services = Object.freeze([
    {
      id: 'whatsapp', provider: 'whatsapp', sourceName: 'WhatsApp', brandName: 'WhatsApp',
      name: 'WhatsApp Business', category: 'Messaging', freeReady: true,
      description: '1-click WhatsApp follow-ups active free today + official Meta WaBa Cloud API slot for inbound & outbound messages.'
    },
    {
      id: 'instagram', provider: 'meta', sourceName: 'Instagram', brandName: 'Instagram',
      name: 'Instagram', category: 'Social', freeReady: true,
      description: 'Official Meta webhook & verify token ready free — paste your Meta Page Access Token anytime to pull Reel & DM Lead Ads.'
    },
    {
      id: 'facebook', provider: 'meta', sourceName: 'Facebook Ads', brandName: '',
      name: 'Facebook Lead Ads', category: 'Social', freeReady: true,
      description: 'Official Meta leadgen webhook + Graph API v20.0 connector for PM Surya Ghar & society rooftop solar ad forms.'
    },
    {
      id: 'gmail', provider: 'gmail', sourceName: 'Gmail', brandName: 'Gmail',
      name: 'Gmail', category: 'Email', freeReady: true,
      description: '100% free Gmail Apps Script bridge ready — auto-reads IndiaMART, JustDial & enquiry emails into CRM every 5 minutes.'
    },
    {
      id: 'outlook', provider: 'outlook', sourceName: 'Outlook', brandName: 'Outlook',
      name: 'Outlook', category: 'Email', freeReady: true,
      description: 'Business mailbox & Power Automate webhook endpoint active to forward solar enquiries straight into Sales & CRM.'
    },
    {
      id: 'website', provider: 'website', sourceName: 'Website', brandName: 'Website',
      name: 'Website', category: 'Analytics', freeReady: true,
      description: '100% free CORS intake API & ready-to-paste HTML Solar Quote Form active for your website or WordPress page.'
    },
    {
      id: 'google-forms', provider: 'googleForms', sourceName: 'Google Forms', brandName: '',
      name: 'Google Forms & Sheets', category: 'Analytics', freeReady: true,
      description: '100% free Google Apps Script (onFormSubmit) ready — streams every form or sheet row into CRM in 1 second without Zapier.'
    },
    {
      id: 'google-ads', provider: 'googleAds', sourceName: 'Google Ads', brandName: '',
      name: 'Google Ads Lead Forms', category: 'Social', freeReady: true,
      description: 'Official Google Ads Lead Form Extension webhook URL & google_key pre-generated and active at zero cost.'
    },
    {
      id: 'indiamart', provider: 'indiamart', sourceName: 'IndiaMART', brandName: '',
      name: 'IndiaMART Pull API v2', category: 'Marketplaces', freeReady: false,
      description: 'Paste your IndiaMART glusr_crm_key anytime for direct server pull sync (or use the free Gmail card parser today).'
    },
    {
      id: 'justdial', provider: 'justdial', sourceName: 'JustDial', brandName: '',
      name: 'JustDial & TradeIndia', category: 'Marketplaces', freeReady: true,
      description: 'Authenticated GET/POST marketplace push webhook active with automatic 2-hour follow-up workflow timer.'
    },
    {
      id: 'linkedin', provider: 'linkedin', sourceName: 'LinkedIn', brandName: 'LinkedIn',
      name: 'LinkedIn', category: 'Social', freeReady: true,
      description: 'C&I commercial & industrial solar UTM attribution and webhook endpoint active for LinkedIn Lead Gen campaigns.'
    },
    {
      id: 'google-calendar', provider: 'googleCalendar', sourceName: 'Website', brandName: 'Google Calendar',
      name: 'Google Calendar', category: 'Calendars', freeReady: true,
      description: 'Keep solar site surveys & customer follow-up schedules aligned alongside Sales & CRM.'
    },
    {
      id: 'outlook-calendar', provider: 'outlookCalendar', sourceName: 'Website', brandName: 'Outlook Calendar',
      name: 'Outlook Calendar', category: 'Calendars', freeReady: true,
      description: 'Shared team calendar link & follow-up reminders aligned with your Microsoft business schedule.'
    }
  ].map((s) => Object.freeze(s)));

  const categories = ['All services', 'Free Ready', 'Messaging', 'Social', 'Email', 'Marketplaces', 'Analytics', 'Calendars'];
  let category = 'All services';
  let query = '';
  let returnFocus = null;
  let connState = {
    loaded: false,
    canManage: false,
    intakeKey: '',
    configs: {}
  };

  function open() {
    window.QSDash?.showSettings('connections', true);
    refresh();
  }

  async function openProvider(idOrProvider) {
    window.QSDash?.showSettings('connections', true);
    await refresh();
    const hit = services.find((s) => s.id === idOrProvider || s.provider === idOrProvider);
    if (hit) showDetails(hit.id, null);
  }

  function badge(service) {
    if (service.brandName && window.PulseBrand?.known(service.brandName)) {
      return window.PulseBrand.badge(service.brandName, 'card');
    }
    return '<span class="pulse-provider-mark pulse-mark-card">' + (CUSTOM_MARKS[service.id] || window.PulseBrand.symbol('globe')) + '</span>';
  }
  function icon(name) { return window.PulseBrand.symbol(name); }
  function toast(msg, kind = 'ok') { window.QSDash?.toast?.(msg, kind); }

  function serviceStatus(service) {
    const c = connState.configs || {};
    if (service.id === 'whatsapp') {
      const wa = c.whatsapp || {};
      if (wa.hasAccessToken && wa.phoneNumberId) return { cls: 'is-live', text: 'WaBa Cloud API Connected', btn: 'API Keys' };
      return { cls: 'is-live', text: 'Free Click-to-Chat & Webhook Active', btn: 'Add WaBa Keys' };
    }
    if (service.id === 'instagram' || service.id === 'facebook') {
      const mt = c.meta || {};
      if (mt.hasAccessToken || mt.hasPageToken) return { cls: 'is-live', text: 'Meta Graph API Connected', btn: 'API Keys' };
      return { cls: 'is-live', text: 'Free Webhook Ready · Paste Token', btn: 'Add API Keys' };
    }
    if (service.id === 'indiamart') {
      const im = c.indiamart || {};
      if (im.hasKey) return { cls: 'is-live', text: 'CRM Key Connected (' + (im.maskedKey || '••••') + ')', btn: 'Sync / Key' };
      return { cls: 'is-ready', text: 'Ready · Paste glusr_crm_key', btn: 'Connect Key' };
    }
    if (service.id === 'google-ads') {
      return { cls: 'is-live', text: 'Free Webhook & Key Active', btn: 'Webhook & Key' };
    }
    if (service.id === 'website' || service.id === 'google-forms' || service.id === 'gmail') {
      return { cls: 'is-live', text: 'Free Connected · Ready to Use', btn: 'Setup / Code' };
    }
    const prov = c[service.provider];
    if (prov && prov.enabled === false) {
      return { cls: '', text: 'Paused', btn: 'Configure' };
    }
    return { cls: 'is-live', text: 'Free Webhook Active', btn: 'Configure' };
  }

  function card(service) {
    const st = serviceStatus(service);
    return `<article class="sc-service" data-service="${esc(service.id)}">
      <div class="sc-service-head">
        <span class="sc-logo">${badge(service)}</span>
        <div style="display:flex;align-items:center;gap:6px;">
          ${service.freeReady ? '<span class="sc-free-pill">FREE</span>' : ''}
          <span class="sc-category">${esc(service.category)}</span>
        </div>
      </div>
      <h3>${esc(service.name)}</h3>
      <p class="sc-description">${esc(service.description)}</p>
      <span class="sc-status ${st.cls}"><i aria-hidden="true"></i>${esc(st.text)}</span>
      <div class="sc-service-actions">
        <button type="button" class="sc-details" data-connection-details="${esc(service.id)}" aria-label="View ${esc(service.name)} setup">View setup ${icon('arrow')}</button>
        <button type="button" class="sc-connect-live" data-connection-details="${esc(service.id)}" aria-label="Configure ${esc(service.name)} API keys">${esc(st.btn)} ${icon('settings')}</button>
      </div>
    </article>`;
  }

  function addCard() {
    return `<article class="sc-add-card" id="connectionsAdd" aria-label="Add a connection">
      <span class="sc-add-icon" aria-hidden="true">${icon('plus')}</span>
      <h3>Add team account</h3>
      <button type="button" class="btn btn-secondary" data-wa="prepare" aria-label="Prepare another account" title="Prepare account and access permissions">+ Add</button>
    </article>`;
  }

  function renderCards() {
    const grid = $('connectionsGrid');
    if (!grid) return;
    const q = query.trim().toLowerCase();
    const visible = services.filter((s) => {
      const catOk = category === 'All services'
        ? true
        : category === 'Free Ready'
          ? s.freeReady
          : s.category === category;
      return catOk && `${s.name} ${s.category} ${s.description}`.toLowerCase().includes(q);
    });
    const countEl = $('connectionsCount');
    if (countEl) countEl.textContent = `${visible.length} ${visible.length === 1 ? 'service' : 'services'}`;
    grid.innerHTML = visible.map(card).join('') + (visible.length ? '' :
      '<div class="sc-no-results"><span aria-hidden="true">⌕</span><h3>No matching services</h3><p>Try another name or category.</p><button type="button" class="btn btn-secondary btn-sm" data-connections-reset>Clear filters</button></div>') +
      (category === 'All services' && !q ? addCard() : '');

    const phase = $('connectionsPhaseBadge');
    if (phase) {
      const liveKeys = [
        connState.configs?.whatsapp?.hasAccessToken,
        connState.configs?.meta?.hasAccessToken || connState.configs?.meta?.hasPageToken,
        connState.configs?.indiamart?.hasKey
      ].filter(Boolean).length;
      phase.innerHTML = '<span aria-hidden="true"></span>' + (liveKeys
        ? `Free Active · ${liveKeys} Provider Key${liveKeys > 1 ? 's' : ''} Linked`
        : 'Free Connections Active · Paste API Keys Anytime');
    }
  }

  async function refresh() {
    if (!window.PlatformAPI?.crmGetConnections) return;
    try {
      const res = await window.PlatformAPI.crmGetConnections();
      if (res && res.ok) {
        connState.loaded = true;
        connState.canManage = !!res.canManage;
        connState.intakeKey = res.intakeKey || connState.intakeKey || '';
        connState.configs = res.channelConfigs || {};
        renderCards();
      }
    } catch (_) {}
  }

  function buildFreeScripts(serviceId, origin, key) {
    const intakeBase = origin + '/api/crm/intake';
    if (serviceId === 'website') {
      const url = intakeBase + '?source=Website&key=' + encodeURIComponent(key);
      return {
        label: '100% Free Ready-to-Paste Website HTML Form',
        code: `<form onsubmit="event.preventDefault();fetch('${url}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:this.name.value,phone:this.phone.value,city:this.city.value,monthlyBill:this.bill.value,source:'Website'})}).then(()=>alert('Solar enquiry received!'))">\n  <input name="name" placeholder="Full Name" required />\n  <input name="phone" placeholder="Mobile / WhatsApp" required />\n  <input name="city" placeholder="City / Area" />\n  <input name="bill" type="number" placeholder="Monthly Electricity Bill (₹)" />\n  <button type="submit">Get Free Solar Quote</button>\n</form>`
      };
    }
    if (serviceId === 'google-forms') {
      const url = intakeBase + '?source=Google%20Forms&key=' + encodeURIComponent(key);
      return {
        label: '100% Free Google Forms / Sheets → CRM Apps Script (Paste in Extensions → Apps Script)',
        code: `function onFormSubmit(e) {\n  var r = (e && e.namedValues) || {};\n  var pick = function(k) { return (r[k] && r[k][0]) || ''; };\n  UrlFetchApp.fetch('${url}', {\n    method: 'post',\n    contentType: 'application/json',\n    payload: JSON.stringify({\n      name: pick('Name') || pick('Full Name') || 'Google Form Lead',\n      phone: pick('Phone') || pick('Mobile') || pick('WhatsApp'),\n      city: pick('City') || pick('Address'),\n      monthlyBill: Number(pick('Monthly Bill') || 0),\n      source: 'Google Forms'\n    })\n  });\n}`
      };
    }
    if (serviceId === 'gmail') {
      const url = intakeBase + '?key=' + encodeURIComponent(key);
      return {
        label: '100% Free Gmail → CRM Lead Auto-Parser (Captures IndiaMART / JustDial / Solar Emails Free)',
        code: `// Open https://script.google.com -> New Project -> Paste & set 5-min Trigger\nfunction syncSolarEmailsToCrm() {\n  var threads = GmailApp.search('is:unread (indiamart OR justdial OR tradeindia OR "solar enquiry")', 0, 15);\n  threads.forEach(function(th) {\n    var msg = th.getMessages()[0];\n    var body = msg.getPlainBody();\n    var subj = msg.getSubject();\n    var ph = (body.match(/(?:\\+91[\\s-]?)?[6-9]\\d{9}/) || [''])[0];\n    var src = /indiamart/i.test(subj + body) ? 'IndiaMART' : (/justdial/i.test(subj + body) ? 'JustDial' : 'Gmail');\n    UrlFetchApp.fetch('${url}', {\n      method: 'post',\n      contentType: 'application/json',\n      payload: JSON.stringify({ externalId: msg.getId(), name: msg.getFrom().replace(/<.*>/, '').trim(), phone: ph, source: src, message: subj })\n    });\n    th.markRead();\n  });\n}`
      };
    }
    return null;
  }

  function showDetails(id, trigger) {
    const service = services.find((item) => item.id === id);
    if (!service) return;
    const dialog = $('connectionDetails');
    if (!dialog) return;
    dialog.classList.add('sc-dialog-wide');
    if (trigger) returnFocus = trigger;

    const origin = window.location.origin;
    const key = connState.intakeKey || 'sign-in-as-owner-to-view-key';
    const c = connState.configs || {};
    const canEdit = connState.canManage;
    const disAttr = canEdit ? '' : 'disabled';

    let endpointUrl = origin + '/api/crm/intake?source=' + encodeURIComponent(service.sourceName) + '&key=' + encodeURIComponent(key);
    let fieldsHtml = '';

    if (service.id === 'whatsapp') {
      const wa = c.whatsapp || {};
      endpointUrl = origin + '/api/crm/webhooks/whatsapp?token=' + encodeURIComponent(wa.verifyToken || '');
      fieldsHtml = `
        <label class="sc-api-field">Meta Webhook Verify Token
          <input type="text" name="verifyToken" value="${esc(wa.verifyToken || '')}" ${disAttr} />
        </label>
        <label class="sc-api-field">WhatsApp Phone Number ID (Paste from Meta Developers → WhatsApp → API Setup)
          <input type="text" name="phoneNumberId" value="${esc(wa.phoneNumberId || '')}" placeholder="e.g. 109283746512345" ${disAttr} />
        </label>
        <label class="sc-api-field">Business WhatsApp Number
          <input type="text" name="businessPhone" value="${esc(wa.businessPhone || '')}" placeholder="+91 98220 00000" ${disAttr} />
        </label>
        <label class="sc-api-field">Permanent Cloud API Access Token ${wa.hasAccessToken ? '(' + esc(wa.maskedAccessToken) + ' saved)' : '(Paste tomorrow)'}
          <input type="password" name="accessToken" placeholder="${esc(wa.maskedAccessToken || 'EAA...')}" autocomplete="off" ${disAttr} />
        </label>
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${wa.enabled !== false ? 'checked' : ''} ${disAttr} /> Keep WhatsApp Click-to-Chat &amp; Cloud Webhook Active</label>`;
    } else if (service.id === 'instagram' || service.id === 'facebook') {
      const mt = c.meta || {};
      endpointUrl = origin + '/api/crm/webhooks/meta?token=' + encodeURIComponent(mt.verifyToken || '');
      fieldsHtml = `
        <label class="sc-api-field">Meta Webhook Verify Token (hub.verify_token)
          <input type="text" name="verifyToken" value="${esc(mt.verifyToken || '')}" ${disAttr} />
        </label>
        <label class="sc-api-field">Facebook Page ID
          <input type="text" name="pageId" value="${esc(mt.pageId || '')}" placeholder="e.g. 1048291839201" ${disAttr} />
        </label>
        <label class="sc-api-field">Instagram Business Handle
          <input type="text" name="instagramHandle" value="${esc(mt.instagramHandle || '')}" placeholder="@ktmenergyexperts" ${disAttr} />
        </label>
        <label class="sc-api-field">Meta Graph API Page Access Token ${mt.hasAccessToken ? '(' + esc(mt.maskedAccessToken) + ' saved)' : '(Paste tomorrow)'}
          <input type="password" name="pageAccessToken" placeholder="${esc(mt.maskedAccessToken || 'EAA...')}" autocomplete="off" ${disAttr} />
        </label>
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${mt.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable Meta (Instagram &amp; Facebook) Lead Ads Webhook</label>`;
    } else if (service.id === 'google-ads') {
      const ga = c.googleAds || {};
      endpointUrl = origin + '/api/crm/webhooks/google';
      fieldsHtml = `
        <label class="sc-api-field">Google Ads Webhook Key (Paste into Google Ads Lead Form → google_key)
          <input type="text" name="webhookKey" value="${esc(ga.webhookKey || '')}" ${disAttr} />
        </label>
        <label class="sc-api-field">Google Ads Customer ID (Optional)
          <input type="text" name="customerId" value="${esc(ga.customerId || '')}" placeholder="e.g. 412-889-1029" ${disAttr} />
        </label>
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${ga.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable Google Ads Lead Form Webhook</label>`;
    } else if (service.id === 'indiamart') {
      const im = c.indiamart || {};
      fieldsHtml = `
        <label class="sc-api-field">IndiaMART CRM Key (glusr_crm_key) ${im.hasKey ? '(' + esc(im.maskedKey) + ' saved)' : '(Paste when available)'}
          <input type="password" name="crmKey" placeholder="${esc(im.maskedKey || 'Paste glusr_crm_key from IndiaMART Seller Panel')}" autocomplete="off" ${disAttr} />
        </label>
        ${im.lastSyncAt ? `<div style="font-size:11px;color:#059669;">Last Pull Sync: ${esc(new Date(im.lastSyncAt).toLocaleString('en-IN'))} (${im.lastSyncCount || 0} new leads)</div>` : ''}
        ${im.lastError ? `<div style="font-size:11px;color:#dc2626;">Last Sync Error: ${esc(im.lastError)}</div>` : ''}
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${im.enabled || im.hasKey ? 'checked' : ''} ${disAttr} /> Enable IndiaMART Pull API v2</label>`;
    } else if (service.id === 'website') {
      const wb = c.website || {};
      fieldsHtml = `
        <label class="sc-api-field">Allowed Website CORS Origins (* allows all your landing pages)
          <input type="text" name="allowedOrigins" value="${esc(wb.allowedOrigins || '*')}" ${disAttr} />
        </label>
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${wb.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable Website Lead Capture</label>`;
    } else if (service.id === 'google-forms') {
      const gf = c.googleForms || {};
      fieldsHtml = `
        <label class="sc-api-field">Linked Google Sheet / Form URL (Reference)
          <input type="url" name="sheetUrl" value="${esc(gf.sheetUrl || '')}" placeholder="https://docs.google.com/spreadsheets/d/..." ${disAttr} />
        </label>
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${gf.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable Google Forms &amp; Sheets Intake</label>`;
    } else if (service.id === 'gmail') {
      const gm = c.gmail || {};
      fieldsHtml = `
        <label class="sc-api-field">Gmail Filter / Label Hint
          <input type="text" name="forwardingLabel" value="${esc(gm.forwardingLabel || 'Solar Leads')}" ${disAttr} />
        </label>
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${gm.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable Free Gmail Lead Auto-Parser Intake</label>`;
    } else if (service.id === 'outlook') {
      const ol = c.outlook || {};
      fieldsHtml = `
        <label class="sc-api-field">Connected Business Mailbox Address (Reference)
          <input type="text" name="mailboxHint" value="${esc(ol.mailboxHint || '')}" placeholder="sales@ktmenergyexperts.com" ${disAttr} />
        </label>
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${ol.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable Outlook / Power Automate Webhook</label>`;
    } else if (service.id === 'linkedin') {
      const li = c.linkedin || {};
      fieldsHtml = `
        <label class="sc-api-field">LinkedIn Company Page URL
          <input type="url" name="companyPage" value="${esc(li.companyPage || '')}" placeholder="https://www.linkedin.com/company/..." ${disAttr} />
        </label>
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${li.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable LinkedIn Lead Webhook &amp; UTM Tracking</label>`;
    } else if (service.id === 'google-calendar') {
      const gc = c.googleCalendar || {};
      fieldsHtml = `
        <label class="sc-api-field">Google Calendar ID (e.g. team@ktmenergyexperts.com)
          <input type="text" name="calendarId" value="${esc(gc.calendarId || '')}" placeholder="primary" ${disAttr} />
        </label>
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${gc.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable Site Survey &amp; Follow-up Calendar Sync</label>`;
    } else if (service.id === 'outlook-calendar') {
      const oc = c.outlookCalendar || {};
      fieldsHtml = `
        <label class="sc-api-field">Outlook Shared Calendar Link
          <input type="url" name="calendarUrl" value="${esc(oc.calendarUrl || '')}" placeholder="https://outlook.office.com/calendar/..." ${disAttr} />
        </label>
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${oc.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable Outlook Schedule Alignment</label>`;
    } else {
      const jd = c.justdial || {};
      fieldsHtml = `<label class="sc-api-check"><input type="checkbox" name="enabled" ${jd.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable JustDial &amp; TradeIndia Push Capture</label>`;
    }

    const freeScript = connState.intakeKey ? buildFreeScripts(service.id, origin, connState.intakeKey) : null;
    const st = serviceStatus(service);

    dialog.innerHTML = `
      <div class="sc-dialog-head">
        <span class="sc-logo">${badge(service)}</span>
        <button type="button" class="sc-close" data-close-connection aria-label="Close connection setup">${icon('close')}</button>
      </div>
      <span class="sc-category">${esc(service.category)}</span>
      <h2 id="connectionDetailTitle">${esc(service.name)}</h2>
      <p id="connectionDetailDescription">${esc(service.description)}</p>
      <div style="margin-top:12px;">
        <span class="sc-status ${st.cls}" style="margin:0;"><i aria-hidden="true"></i>${esc(st.text)}</span>
      </div>
      ${connState.intakeKey ? `
        <div style="margin-top:16px;">
          <div style="font-size:11px;font-weight:600;margin-bottom:6px;">Live Webhook / Endpoint URL</div>
          <div class="sc-url-row">
            <code id="scEndpointCode">${esc(endpointUrl)}</code>
            <button type="button" class="btn btn-secondary btn-sm" data-sc-copy-url>Copy URL</button>
          </div>
        </div>
      ` : ''}
      <form class="sc-api-form" id="scProviderForm" data-provider="${esc(service.provider)}" data-service-id="${esc(service.id)}">
        ${fieldsHtml}
        ${freeScript ? `
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
              <span style="font-size:11px;font-weight:600;color:#059669;">${esc(freeScript.label)}</span>
              <button type="button" class="btn btn-secondary btn-sm" data-sc-copy-script>Copy Code</button>
            </div>
            <pre class="sc-code-pre" id="scFreeScriptCode">${esc(freeScript.code)}</pre>
          </div>
        ` : ''}
        <div class="sc-dialog-actions">
          <button type="button" class="btn btn-secondary" data-close-connection>Close</button>
          ${service.id === 'indiamart' && canEdit ? '<button type="button" class="btn btn-secondary" data-sc-sync-im>Sync Pull API Now</button>' : ''}
          ${connState.intakeKey && !service.id.includes('calendar') ? `<button type="button" class="btn btn-secondary" data-sc-test-lead="${esc(service.sourceName)}">Send Test Lead</button>` : ''}
          ${canEdit ? '<button type="submit" class="btn btn-primary">Save Settings &amp; Keys</button>' : '<button type="button" class="btn btn-primary" disabled>Owner / Admin required</button>'}
        </div>
      </form>`;

    dialog.showModal();
  }

  function mount() {
    const root = $('connectionsContent');
    if (!root) return;
    root.innerHTML = `
      <div class="sc-overview">
        <div class="sc-overview-icon">${icon('layers')}</div>
        <div>
          <h3>All free channels are active. Add paid/developer API keys anytime.</h3>
          <p>Website Form, Google Forms, Gmail Lead Auto-Parser, Click-to-WhatsApp, and Meta/Google Webhook URLs are ready right now at ₹0. Whenever your Instagram, Facebook, WhatsApp Cloud, or IndiaMART keys are ready, click any service below to paste &amp; save.</p>
        </div>
        <span class="sc-overview-note">CONFIGURE HERE<br><strong>Leads flow to Sales &amp; CRM</strong></span>
      </div>
      <div class="sc-toolbar" style="margin-top:20px;">
        <label class="sc-search">${icon('globe')}<span class="sc-sr-only">Search connection services</span><input type="search" id="connectionsSearch" placeholder="Find Instagram, WhatsApp, Gmail, Outlook, IndiaMART…" autocomplete="off" maxlength="100"></label>
        <span id="connectionsCount" role="status" aria-live="polite" aria-atomic="true"></span>
      </div>
      <div class="sc-filters" role="group" aria-label="Service category">${categories.map((name) => `<button type="button" data-connection-category="${esc(name)}" aria-pressed="${name === category}">${esc(name)}</button>`).join('')}</div>
      <div class="sc-grid" id="connectionsGrid"></div>
      <details class="sc-access">
        <summary>${icon('shield')} Security, encryption &amp; role control <span aria-hidden="true">+</span></summary>
        <div class="sc-access-body">
          <p>All provider tokens and webhook secrets are stored server-side and masked after saving.</p>
          <div class="sc-access-grid">
            <div><strong>Admin &amp; Owner key vault</strong><p>Only Workspace Owners and Admins can view webhook tokens or update API keys.</p></div>
            <div><strong>Automatic deduplication</strong><p>Meta leadgen_id, Google lead_id, IndiaMART query IDs and Gmail message IDs are deduplicated automatically.</p></div>
            <div><strong>Instant CRM routing</strong><p>Every captured enquiry runs through your Sales &amp; CRM workflow rules (2h follow-up &amp; Hot bill escalation).</p></div>
            <div><strong>Zero third-party middleman fees</strong><p>Direct webhooks &amp; Apps Scripts connect straight to your Studio server without Zapier or Wati subscriptions.</p></div>
          </div>
        </div>
      </details>`;

    let dialog = $('connectionDetails');
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.id = 'connectionDetails';
      dialog.className = 'sc-dialog sc-dialog-wide';
      dialog.setAttribute('aria-labelledby', 'connectionDetailTitle');
      dialog.setAttribute('aria-describedby', 'connectionDetailDescription');
      document.body.appendChild(dialog);
    }

    root.addEventListener('input', (event) => {
      if (event.target.id === 'connectionsSearch') { query = event.target.value; renderCards(); }
    });

    root.addEventListener('click', (event) => {
      const filter = event.target.closest('[data-connection-category]');
      if (filter) {
        category = filter.dataset.connectionCategory;
        root.querySelectorAll('[data-connection-category]').forEach((b) => b.setAttribute('aria-pressed', String(b === filter)));
        renderCards();
        return;
      }
      if (event.target.closest('[data-connections-reset]')) {
        category = 'All services';
        query = '';
        if ($('connectionsSearch')) $('connectionsSearch').value = '';
        root.querySelectorAll('[data-connection-category]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.connectionCategory === category)));
        renderCards();
        $('connectionsSearch')?.focus();
        return;
      }
      const detail = event.target.closest('[data-connection-details]');
      if (detail) showDetails(detail.dataset.connectionDetails, detail);
    });

    dialog.addEventListener('click', async (event) => {
      if (event.target.closest('[data-close-connection]') || event.target === dialog) {
        dialog.close();
        return;
      }
      if (event.target.closest('[data-sc-copy-url]')) {
        const txt = $('scEndpointCode')?.textContent || '';
        navigator.clipboard?.writeText(txt).catch(() => {});
        toast('Webhook URL copied to clipboard!');
        return;
      }
      if (event.target.closest('[data-sc-copy-script]')) {
        const txt = $('scFreeScriptCode')?.textContent || '';
        navigator.clipboard?.writeText(txt).catch(() => {});
        toast('Free integration code copied!');
        return;
      }
      if (event.target.closest('[data-sc-sync-im]')) {
        try {
          toast('Syncing IndiaMART Pull API v2...');
          const r = await window.PlatformAPI.crmSyncIndiaMart();
          if (r?.channelConfigs) connState.configs = r.channelConfigs;
          renderCards();
          toast(`IndiaMART synced: ${r.synced || 0} new, ${r.skippedDuplicates || 0} duplicates skipped`);
          dialog.close();
        } catch (err) {
          toast(err?.message || 'IndiaMART sync failed', 'err');
        }
        return;
      }
      const testBtn = event.target.closest('[data-sc-test-lead]');
      if (testBtn) {
        const src = testBtn.dataset.scTestLead || 'Website';
        try {
          await window.PlatformAPI.sendCrmIntake(connState.intakeKey, {
            name: src + ' Connected Lead',
            company: 'Pune Solar Rooftop Enquiry',
            phone: '+91 98220 11223',
            city: 'Pune',
            source: src,
            category: 'Residential',
            capacityKw: 5,
            monthlyBill: 6400,
            message: 'Verified from Settings → Connections (' + src + ')'
          });
          toast('Live test lead captured in Sales & CRM (' + src + ')!');
        } catch (err) {
          toast(err?.message || 'Test lead failed', 'err');
        }
      }
    });

    dialog.addEventListener('submit', async (event) => {
      const form = event.target.closest('#scProviderForm');
      if (!form) return;
      event.preventDefault();
      const fd = new FormData(form);
      const payload = {
        provider: form.dataset.provider,
        enabled: form.querySelector('input[name="enabled"]') ? !!form.querySelector('input[name="enabled"]').checked : true
      };
      for (const [k, v] of fd.entries()) {
        if (k === 'enabled') continue;
        payload[k] = String(v || '').trim();
      }
      try {
        const res = await window.PlatformAPI.crmSaveConnection(payload);
        if (res?.channelConfigs) connState.configs = res.channelConfigs;
        if (res?.intakeKey) connState.intakeKey = res.intakeKey;
        renderCards();
        dialog.close();
        toast('Saved connection & API settings!');
      } catch (err) {
        toast(err?.message || 'Could not save connection settings', 'err');
      }
    });

    dialog.addEventListener('close', () => { if (returnFocus?.isConnected) returnFocus.focus(); });
    document.addEventListener('qs:workspace-sync', () => refresh());

    renderCards();
    setTimeout(refresh, 150);
  }

  function statusMarkup() {
    return `<section class="sc-pulse-status"><div class="sc-status-logos" aria-hidden="true">${['Gmail', 'WhatsApp', 'Instagram', 'Outlook'].map((n) => window.PulseBrand.badge(n, 'card')).join('')}</div><span class="eyebrow">CHANNEL STATUS</span><h2>Free webhooks &amp; scripts are active.<br>Manage all API keys in Settings → Connections.</h2><p>Website Form, Google Forms, Gmail Lead Parser, WhatsApp, Instagram, Facebook &amp; IndiaMART connections are managed in one unified Settings hub.</p><button type="button" class="btn btn-primary" data-open-connections>Open Settings → Connections ${icon('arrow')}</button><small>Settings → Connections · one place for Instagram, WhatsApp, Outlook, Gmail &amp; CRM API keys</small></section>`;
  }

  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-open-connections]')) { event.preventDefault(); open(); }
  });

  window.StudioConnections = Object.freeze({ open, openProvider, statusMarkup, refresh });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
