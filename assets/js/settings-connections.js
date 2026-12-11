/* Settings → Connections & API Keys Hub (Tailored for Solar EPC).
   All free webhooks, Public Solar Enquiry Page (/enquiry), Google Drive Reports
   Archive & Apps Script bridges are active out-of-the-box; Admin/Owner can
   paste Meta (Instagram/Facebook), WhatsApp Cloud API, or Google Ads keys
   anytime and persist them to /api/crm/connections. */
'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const CUSTOM_MARKS = Object.freeze({
    facebook: '<svg viewBox="0 0 24 24" width="26" height="26" fill="#1877F2" aria-hidden="true"><path d="M22 12a10 10 0 1 0-11.56 9.88v-6.99H7.9V12h2.54V9.8c0-2.5 1.49-3.89 3.78-3.89 1.09 0 2.24.2 2.24.2v2.46h-1.26c-1.24 0-1.63.77-1.63 1.56V12h2.77l-.44 2.89h-2.33v6.99A10 10 0 0 0 22 12z"/></svg>',
    'google-ads': '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"><path d="M3.6 17.8 9.9 6.9a2.4 2.4 0 0 1 4.16 2.4L7.76 20.2A2.4 2.4 0 0 1 3.6 17.8z" fill="#FBBC04"/><path d="M14.06 6.9 20.4 17.8a2.4 2.4 0 0 1-4.16 2.4L9.9 9.3a2.4 2.4 0 0 1 4.16-2.4z" fill="#4285F4"/><circle cx="5.7" cy="19" r="2.4" fill="#34A853"/></svg>',
    'google-forms': '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"><rect x="4" y="2.5" width="16" height="19" rx="2.5" fill="#7248B9"/><circle cx="8.2" cy="10" r="1" fill="#fff"/><rect x="10.8" y="9.2" width="5.5" height="1.6" rx=".8" fill="#fff"/><circle cx="8.2" cy="13.5" r="1" fill="#fff"/><rect x="10.8" y="12.7" width="5.5" height="1.6" rx=".8" fill="#fff"/><circle cx="8.2" cy="17" r="1" fill="#fff"/><rect x="10.8" y="16.2" width="4" height="1.6" rx=".8" fill="#fff"/></svg>',
    'solar-enquiry': '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#EA580C"/><circle cx="12" cy="12" r="4.2" fill="#FFF7ED"/><path d="M12 4.6v2M12 17.4v2M4.6 12h2M17.4 12h2M6.8 6.8l1.4 1.4M15.8 15.8l1.4 1.4M17.2 6.8l-1.4 1.4M8.2 15.8l-1.4 1.4" stroke="#FFF7ED" stroke-width="1.7" stroke-linecap="round"/></svg>',
    'drive-reports': '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"><path d="M8.5 3.5h7l5.5 9.5-3.5 6H6.5L3 13l5.5-9.5z" fill="#0F9D58" opacity=".15"/><path d="M9 4l-6 10.5 3.4 5.5L12.4 9.5 9 4z" fill="#0F9D58"/><path d="M9 4h6.2l5.8 10.5h-6.2L9 4z" fill="#FBBC04"/><path d="M6.4 20h11.4l3.2-5.5H9.6L6.4 20z" fill="#4285F4"/></svg>',
    indiamart: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#1D4ED8"/><circle cx="8" cy="8" r="1.4" fill="#EF4444"/><path d="M8 10.5v6.5M11.6 17v-5a1.9 1.9 0 0 1 3.8 0v5M15.4 12a1.9 1.9 0 0 1 3.6.9V17" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    justdial: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#F97316"/><path d="M9.5 7.5v6.2a2.3 2.3 0 0 1-4.2 1.2M13 7.5h2.6a3.4 3.4 0 0 1 0 6.8H13V7.5z" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  });

  const DEFAULT_DRIVE_REPORTS_URL = 'https://drive.google.com/drive/folders/1eU4cuu7_itvUZU-drevsKYTQ7-t_3xpe?usp=sharing';

  const services = Object.freeze([
    {
      id: 'solar-enquiry', provider: 'website', sourceName: 'Solar Enquiry Page', brandName: '',
      name: 'Solar Enquiry & Subsidy Page', category: 'Analytics', freeReady: true,
      description: 'Live KTM Solar Enquiry & PM Surya Ghar ₹78,000 calculator page (/enquiry) — share on Instagram bio, ads & WhatsApp with auto phone deduplication.'
    },
    {
      id: 'whatsapp', provider: 'whatsapp', sourceName: 'WhatsApp', brandName: 'WhatsApp',
      name: 'WhatsApp Business', category: 'Messaging', freeReady: true,
      description: '1-click Solar EPC stage WhatsApp templates active free today + official Meta WaBa Cloud API slot for two-way lead sync.'
    },
    {
      id: 'instagram', provider: 'meta', sourceName: 'Instagram', brandName: 'Instagram',
      name: 'Instagram', category: 'Social', freeReady: true,
      description: 'Official Meta webhook & verify token ready free — paste your Meta Page Access Token anytime to pull Reel & DM Lead Ads.'
    },
    {
      id: 'facebook', provider: 'meta', sourceName: 'Facebook Ads', brandName: '',
      name: 'Facebook Lead Ads', category: 'Social', freeReady: true,
      description: 'Official Meta leadgen webhook + Graph API v20.0 connector for PM Surya Ghar & housing society rooftop solar ad forms.'
    },
    {
      id: 'google-ads', provider: 'googleAds', sourceName: 'Google Ads', brandName: '',
      name: 'Google Ads Lead Forms', category: 'Social', freeReady: true,
      description: 'Official Google Ads Lead Form Extension webhook URL & google_key pre-generated and active at zero cost.'
    },
    {
      id: 'website', provider: 'website', sourceName: 'Website', brandName: 'Website',
      name: 'Website & Portfolio Form', category: 'Analytics', freeReady: true,
      description: '100% free CORS intake API & ready-to-paste HTML Solar Quote Form active for your website or WordPress landing page.'
    },
    {
      id: 'indiamart', provider: 'indiamart', sourceName: 'IndiaMART', brandName: '',
      name: 'IndiaMART B2B Lead Pull API', category: 'Marketplaces', freeReady: false,
      description: 'Official IndiaMART CRM Pull API v2 connector (glusr_crm_key) with 1-click buyer sync, automatic 10-digit deduplication & Hot escalation.'
    },
    {
      id: 'justdial', provider: 'justdial', sourceName: 'JustDial', brandName: '',
      name: 'JustDial & Local Directory Push', category: 'Marketplaces', freeReady: true,
      description: 'Instant webhook endpoint for JustDial, TradeIndia & local solar directory leads with automatic mobile deduplication.'
    },
    {
      id: 'google-forms', provider: 'googleForms', sourceName: 'Google Forms', brandName: '',
      name: 'Google Forms & Sheets', category: 'Analytics', freeReady: true,
      description: '100% free Google Apps Script (onFormSubmit) ready — streams society camp or partner sheet rows into CRM in 1 second.'
    },
    {
      id: 'drive-reports', provider: 'driveReports', sourceName: 'Google Drive', brandName: '',
      name: 'Google Drive · KTM Reports', category: 'Cloud Storage', freeReady: true,
      description: 'Saves KTM logo-branded Executive, CRM, Quotation, AMC & GST Finance reports directly into your "KTM Reports" Google Drive folder.'
    },
    {
      id: 'gmail', provider: 'gmail', sourceName: 'Gmail', brandName: 'Gmail',
      name: 'Gmail', category: 'Email', freeReady: true,
      description: '100% free Gmail Apps Script bridge ready — auto-reads solar rooftop & commercial RFP enquiry emails into CRM.'
    },
    {
      id: 'outlook', provider: 'outlook', sourceName: 'Outlook', brandName: 'Outlook',
      name: 'Outlook', category: 'Email', freeReady: true,
      description: 'Business mailbox & Power Automate webhook endpoint active to forward corporate solar enquiries straight into Sales & CRM.'
    },
    {
      id: 'linkedin', provider: 'linkedin', sourceName: 'LinkedIn', brandName: 'LinkedIn',
      name: 'LinkedIn', category: 'Social', freeReady: true,
      description: 'C&I commercial & industrial solar UTM attribution and webhook endpoint active for LinkedIn Lead Gen campaigns.'
    },
    {
      id: 'google-calendar', provider: 'googleCalendar', sourceName: 'Website', brandName: 'Google Calendar',
      name: 'Google Calendar', category: 'Calendars', freeReady: true,
      description: 'Keep rooftop site surveys & customer follow-up schedules aligned alongside Sales & CRM.'
    },
    {
      id: 'outlook-calendar', provider: 'outlookCalendar', sourceName: 'Website', brandName: 'Outlook Calendar',
      name: 'Outlook Calendar', category: 'Calendars', freeReady: true,
      description: 'Shared team calendar link & follow-up reminders aligned with your Microsoft business schedule.'
    }
  ].map((s) => Object.freeze(s)));

  const categories = ['All services', 'Free Ready', 'Marketplaces', 'Messaging', 'Social', 'Email', 'Analytics', 'Cloud Storage', 'Calendars'];
  let category = 'All services';
  let query = '';
  let returnFocus = null;
  let connState = {
    loaded: false,
    canManage: false,
    intakeKey: '',
    configs: {},
    reportsDriveUrl: DEFAULT_DRIVE_REPORTS_URL
  };

  function open() {
    window.QSDash?.showSettings('connections', true);
    refresh();
  }

  async function openProvider(idOrProvider) {
    window.QSDash?.showSettings('connections', true);
    await refresh().catch(() => {});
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
    const prov = c[service.provider];
    if (service.id === 'drive-reports') {
      return { cls: 'is-live', text: 'Connected · KTM Reports Folder', btn: 'Drive Folder' };
    }
    if (service.id === 'indiamart') {
      const im = c.indiamart || {};
      if (im.enabled === false && im.hasKey) return { cls: 'is-paused', text: 'Paused · API Key Saved', btn: 'Configure' };
      if (im.hasKey) {
        const sub = im.lastError ? ' · Check API Status' : (im.lastSyncCount ? ` · Last Sync ${im.lastSyncCount}` : '');
        return { cls: im.lastError ? 'is-ready' : 'is-live', text: 'IndiaMART API Connected' + sub, btn: 'Sync / Keys' };
      }
      return { cls: 'is-ready', text: 'Ready · Paste glusr_crm_key', btn: 'Add API Key' };
    }
    if (prov && prov.enabled === false) {
      return { cls: 'is-paused', text: 'Paused · Click to Resume', btn: 'Configure' };
    }
    if (service.id === 'solar-enquiry') {
      return { cls: 'is-live', text: 'Live Public Page (/enquiry) Active', btn: 'Link & UTM' };
    }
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
    if (service.id === 'google-ads') {
      return { cls: 'is-live', text: 'Free Webhook & Key Active', btn: 'Webhook & Key' };
    }
    if (service.id === 'justdial') {
      const jd = c.justdial || {};
      const cap = Number(jd.totalCaptured) || 0;
      return { cls: 'is-live', text: cap ? `JustDial Push Active · ${cap} Captured` : 'Free Push Webhook Active', btn: 'Webhook & Key' };
    }
    if (service.id === 'website' || service.id === 'google-forms' || service.id === 'gmail') {
      return { cls: 'is-live', text: 'Free Connected · Ready to Use', btn: 'Setup / Code' };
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
        connState.configs?.indiamart?.hasKey,
        connState.configs?.whatsapp?.hasAccessToken,
        connState.configs?.meta?.hasAccessToken || connState.configs?.meta?.hasPageToken,
        !!connState.configs?.googleAds?.customerId
      ].filter(Boolean).length;
      phase.innerHTML = '<span aria-hidden="true"></span>' + (liveKeys
        ? `Solar EPC Channels Active · ${liveKeys} Provider Key${liveKeys > 1 ? 's' : ''} Linked`
        : 'Solar EPC Channels Active · Paste API Keys Anytime');
    }
  }

  async function refresh() {
    if (!window.PlatformAPI?.crmGetConnections) return;
    if (!window.QSDash?.user?.() && !window.PlatformAPI?.hasStoredSession?.()) return;
    const canReports = !window.QSDash?.hasGate || window.QSDash.hasGate('panel:reports');
    try {
      const [res, repRes] = await Promise.all([
        window.PlatformAPI.crmGetConnections(),
        canReports && window.PlatformAPI.getReportsDrive ? window.PlatformAPI.getReportsDrive().catch(() => null) : Promise.resolve(null)
      ]);
      if (res && res.ok) {
        connState.loaded = true;
        connState.canManage = !!res.canManage;
        connState.intakeKey = res.intakeKey || connState.intakeKey || '';
        connState.configs = res.channelConfigs || {};
      }
      if (repRes && repRes.folderUrl) {
        connState.reportsDriveUrl = repRes.folderUrl;
      }
      renderCards();
    } catch (_) {}
  }

  function buildFreeScripts(serviceId, origin, key) {
    const intakeBase = origin + '/api/crm/intake';
    if (serviceId === 'solar-enquiry') {
      return {
        label: 'Ready Campaign UTM Links (Paste in Instagram Bio, Meta Ads & WhatsApp Status)',
        code: `Direct Enquiry & Subsidy Calculator:\n${origin}/enquiry\n\nInstagram Bio / Reels Ad Link:\n${origin}/enquiry?utm_source=instagram&utm_medium=social&utm_campaign=rooftop_solar\n\nFacebook PM Surya Ghar Ad Link:\n${origin}/enquiry?utm_source=facebook&utm_medium=cpc&utm_campaign=pm_surya_ghar\n\nGoogle Search Ad Link:\n${origin}/enquiry?utm_source=google&utm_medium=cpc&utm_campaign=solar_epc`
      };
    }
    if (serviceId === 'website') {
      return {
        label: '100% Free Ready-to-Paste Website HTML Form (No Secret Key Exposed)',
        code: `<form onsubmit="event.preventDefault();fetch('${origin}/api/crm/public-enquiry',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:this.name.value,phone:this.phone.value,city:this.city.value,monthlyBill:this.bill.value,category:this.cat.value})}).then(()=>alert('Solar enquiry received! Our KTM engineer will contact you shortly.'))">\n  <input name="name" placeholder="Full Name" required />\n  <input name="phone" placeholder="10-Digit Mobile / WhatsApp" required />\n  <input name="city" placeholder="City / Locality" required />\n  <select name="cat"><option>Residential</option><option>Society / RWA</option><option>Commercial</option><option>Industrial</option></select>\n  <input name="bill" type="number" placeholder="Monthly Electricity Bill (₹)" required />\n  <button type="submit">Get Free Solar & Subsidy Estimate</button>\n</form>`
      };
    }
    if (serviceId === 'google-forms') {
      const url = intakeBase + '?source=Google%20Forms&key=' + encodeURIComponent(key);
      return {
        label: '100% Free Google Forms / Sheets → CRM Apps Script (Paste in Extensions → Apps Script)',
        code: `function onFormSubmit(e) {\n  var r = (e && e.namedValues) || {};\n  var pick = function(k) { return (r[k] && r[k][0]) || ''; };\n  UrlFetchApp.fetch('${url}', {\n    method: 'post',\n    contentType: 'application/json',\n    payload: JSON.stringify({\n      name: pick('Name') || pick('Full Name') || 'Google Form Lead',\n      phone: pick('Phone') || pick('Mobile') || pick('WhatsApp'),\n      city: pick('City') || pick('Address'),\n      monthlyBill: Number(pick('Monthly Bill') || 0),\n      source: 'Google Forms'\n    })\n  });\n}`
      };
    }
    if (serviceId === 'justdial') {
      const url = intakeBase + '?source=JustDial&key=' + encodeURIComponent(key);
      return {
        label: 'JustDial / TradeIndia Lead Push Payload Format (POST or GET Query Params)',
        code: `POST ${url}\nContent-Type: application/json\n\n{\n  "leadid": "JD-99812",\n  "name": "Vikram Shinde",\n  "mobile": "+91 98220 44110",\n  "city": "Pimpri-Chinchwad, Pune",\n  "category": "Commercial",\n  "subject": "25 kWp rooftop solar plant enquiry"\n}`
      };
    }
    if (serviceId === 'gmail') {
      const url = intakeBase + '?key=' + encodeURIComponent(key);
      return {
        label: '100% Free Gmail → CRM Solar Enquiry Auto-Parser (Paste in script.google.com)',
        code: `// Open https://script.google.com -> New Project -> Paste & set 5-min Trigger\nfunction syncSolarEmailsToCrm() {\n  var threads = GmailApp.search('is:unread ("solar enquiry" OR "rooftop solar" OR "PM Surya Ghar" OR "solar quotation")', 0, 15);\n  threads.forEach(function(th) {\n    var msg = th.getMessages()[0];\n    var body = msg.getPlainBody();\n    var subj = msg.getSubject();\n    var ph = (body.match(/(?:\\+91[\\s-]?)?[6-9]\\d{9}/) || [''])[0];\n    UrlFetchApp.fetch('${url}', {\n      method: 'post',\n      contentType: 'application/json',\n      payload: JSON.stringify({ externalId: msg.getId(), name: msg.getFrom().replace(/<.*>/, '').trim(), phone: ph, source: 'Gmail', message: subj })\n    });\n    th.markRead();\n  });\n}`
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

    if (service.id === 'solar-enquiry') {
      endpointUrl = origin + '/enquiry';
      const wb = c.website || {};
      fieldsHtml = `
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${wb.enabled !== false ? 'checked' : ''} ${disAttr} /> Keep Public Solar Enquiry &amp; PM Surya Ghar Calculator Page Active</label>`;
    } else if (service.id === 'drive-reports') {
      endpointUrl = connState.reportsDriveUrl || DEFAULT_DRIVE_REPORTS_URL;
      fieldsHtml = `
        <label class="sc-api-field">Google Drive "KTM Reports" Folder URL (Zero Cloudflare D1 Bloat)
          <input type="url" name="folderUrl" value="${esc(connState.reportsDriveUrl || DEFAULT_DRIVE_REPORTS_URL)}" ${disAttr} />
        </label>`;
    } else if (service.id === 'whatsapp') {
      const wa = c.whatsapp || {};
      endpointUrl = origin + '/api/crm/webhooks/whatsapp?token=' + encodeURIComponent(wa.verifyToken || '');
      fieldsHtml = `
        <label class="sc-api-field">Meta Webhook Verify Token
          <input type="text" name="verifyToken" value="${esc(wa.verifyToken || '')}" ${disAttr} />
        </label>
        <label class="sc-api-field">WhatsApp Phone Number ID (Meta Developers → WhatsApp → API Setup)
          <input type="text" name="phoneNumberId" value="${esc(wa.phoneNumberId || '')}" placeholder="e.g. 109283746512345" ${disAttr} />
        </label>
        <label class="sc-api-field">Business WhatsApp Number (Used on /enquiry &amp; Quick Replies)
          <input type="text" name="businessPhone" value="${esc(wa.businessPhone || '')}" placeholder="+91 98220 00000" ${disAttr} />
        </label>
        <label class="sc-api-field">Permanent Cloud API Access Token ${wa.hasAccessToken ? '(' + esc(wa.maskedAccessToken) + ' saved)' : '(Optional — Click-to-Chat works free today)'}
          <input type="password" name="accessToken" placeholder="${esc(wa.maskedAccessToken || 'EAA...')}" autocomplete="off" ${disAttr} />
        </label>
        ${wa.hasAccessToken ? `<label class="sc-api-check"><input type="checkbox" name="clearSecret" ${disAttr} /> Clear saved Cloud API Access Token</label>` : ''}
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
        <label class="sc-api-field">Meta Graph API Page Access Token ${mt.hasAccessToken ? '(' + esc(mt.maskedAccessToken) + ' saved)' : '(Paste when ready)'}
          <input type="password" name="pageAccessToken" placeholder="${esc(mt.maskedAccessToken || 'EAA...')}" autocomplete="off" ${disAttr} />
        </label>
        ${mt.hasAccessToken ? `<label class="sc-api-check"><input type="checkbox" name="clearSecret" ${disAttr} /> Clear saved Meta Page Access Token</label>` : ''}
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${mt.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable Meta (Instagram &amp; Facebook) Lead Ads Webhook</label>`;
    } else if (service.id === 'indiamart') {
      const im = c.indiamart || {};
      endpointUrl = 'https://mapi.indiamart.com/wservce/crm/crmListing/v2/';
      fieldsHtml = `
        <label class="sc-api-field">IndiaMART CRM Pull Key (glusr_crm_key) ${im.hasKey ? '(' + esc(im.maskedKey || im.crmKeyMasked) + ' saved)' : ''}
          <input type="password" name="crmKey" placeholder="${esc(im.maskedKey || 'Paste glusr_crm_key from seller.indiamart.com → Lead Manager → CRM API')}" autocomplete="off" ${disAttr} />
        </label>
        ${im.lastSyncAt ? `<div style="font-size:11px;color:var(--muted);">Last synced: ${esc(new Date(im.lastSyncAt).toLocaleString('en-IN'))} (${Number(im.lastSyncCount) || 0} new leads)</div>` : ''}
        ${im.lastError ? `<div style="font-size:11px;color:#dc2626;font-weight:600;">Last API message: ${esc(im.lastError)}</div>` : ''}
        ${im.hasKey ? `<label class="sc-api-check"><input type="checkbox" name="clearSecret" ${disAttr} /> Clear saved IndiaMART API key</label>` : ''}
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${im.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable IndiaMART Lead Pull Connector</label>`;
    } else if (service.id === 'justdial') {
      const jd = c.justdial || {};
      endpointUrl = origin + '/api/crm/intake?source=JustDial&key=' + encodeURIComponent(key);
      fieldsHtml = `
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${jd.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable JustDial &amp; Local Directory Push Webhook</label>`;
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
    } else if (service.id === 'website') {
      const wb = c.website || {};
      endpointUrl = origin + '/api/crm/public-enquiry';
      fieldsHtml = `
        <label class="sc-api-field">Allowed Website CORS Origins (* allows all your landing pages, or comma-separated domains)
          <input type="text" name="allowedOrigins" value="${esc(wb.allowedOrigins || '*')}" ${disAttr} />
        </label>
        <label class="sc-api-check"><input type="checkbox" name="enabled" ${wb.enabled !== false ? 'checked' : ''} ${disAttr} /> Enable Website &amp; /enquiry Lead Capture</label>`;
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
          <input type="text" name="mailboxHint" value="${esc(ol.mailboxHint || '')}" placeholder="sales@ktmenergyexperts.co.in" ${disAttr} />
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
        <label class="sc-api-field">Google Calendar ID (e.g. team@ktmenergyexperts.co.in)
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
    }

    const freeScript = buildFreeScripts(service.id, origin, connState.intakeKey);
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
      <div style="margin-top:16px;">
        <div style="font-size:11px;font-weight:600;margin-bottom:6px;">${service.id === 'drive-reports' ? 'Google Drive Folder Link' : service.id === 'solar-enquiry' ? 'Public Solar Enquiry URL' : 'Live Webhook / Endpoint URL'}</div>
        <div class="sc-url-row">
          <code id="scEndpointCode">${esc(endpointUrl)}</code>
          <button type="button" class="btn btn-secondary btn-sm" data-sc-copy-url>Copy URL</button>
        </div>
      </div>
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
          ${service.id === 'solar-enquiry' ? `<a class="btn btn-secondary" href="${esc(origin + '/enquiry')}" target="_blank" rel="noopener">Open Live /enquiry Page ↗</a>` : ''}
          ${service.id === 'drive-reports' ? `<a class="btn btn-secondary" href="${esc(connState.reportsDriveUrl || DEFAULT_DRIVE_REPORTS_URL)}" target="_blank" rel="noopener">Open KTM Reports in Drive ↗</a>` : ''}
          ${service.id === 'indiamart' && canEdit ? `<button type="button" class="btn btn-secondary" data-sc-sync-indiamart>Sync IndiaMART Leads</button>` : ''}
          ${canEdit && connState.intakeKey && ['justdial', 'website', 'google-forms', 'gmail', 'outlook', 'linkedin'].includes(service.id) ? `<button type="button" class="btn btn-secondary" data-sc-test-intake="${esc(service.sourceName)}">Send Test Enquiry</button>` : ''}
          ${canEdit && ['justdial', 'website'].includes(service.id) ? `<button type="button" class="btn btn-secondary" data-sc-rotate-key>Rotate Key</button>` : ''}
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
          <h3>All Solar EPC channels &amp; Google Drive folders are active.</h3>
          <p>Your Public Solar Enquiry &amp; PM Surya Ghar Calculator (/enquiry), Google Drive "KTM Reports" folder, Website Form, Google Forms, Gmail Parser, Click-to-WhatsApp, and Meta/Google Webhook URLs are active right now at ₹0.</p>
        </div>
        <span class="sc-overview-note">SOLAR EPC HUB<br><strong>Zero Duplicates · Live Sync</strong></span>
      </div>
      <div class="sc-toolbar" style="margin-top:20px;">
        <label class="sc-search">${icon('globe')}<span class="sc-sr-only">Search connection services</span><input type="search" id="connectionsSearch" placeholder="Find Solar Enquiry, Instagram, Google Ads, WhatsApp, Google Drive…" autocomplete="off" maxlength="100"></label>
        <span id="connectionsCount" role="status" aria-live="polite" aria-atomic="true"></span>
      </div>
      <div class="sc-filters" role="group" aria-label="Service category">${categories.map((name) => `<button type="button" data-connection-category="${esc(name)}" aria-pressed="${name === category}">${esc(name)}</button>`).join('')}</div>
      <div class="sc-grid" id="connectionsGrid"></div>
      <details class="sc-access">
        <summary>${icon('shield')} Security, 10-digit phone deduplication &amp; role control <span aria-hidden="true">+</span></summary>
        <div class="sc-access-body">
          <p>All provider tokens and webhook secrets are stored server-side and masked after saving.</p>
          <div class="sc-access-grid">
            <div><strong>Admin &amp; Owner key vault</strong><p>Only Workspace Owners and Admins can view webhook tokens or update API keys.</p></div>
            <div><strong>Smart 10-digit mobile deduplication</strong><p>Repeat enquiries from the same customer phone number merge cleanly onto their existing Customer 360° timeline.</p></div>
            <div><strong>Google Drive cloud offload</strong><p>Generated KTM Executive Reports &amp; Proposal PDFs are stored directly in Google Drive without bloating Cloudflare D1.</p></div>
            <div><strong>Zero middleman subscriptions</strong><p>Direct webhooks, /enquiry calculator &amp; Apps Scripts connect straight to your Studio server.</p></div>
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
        toast('URL copied to clipboard!');
        return;
      }
      if (event.target.closest('[data-sc-copy-script]')) {
        const txt = $('scFreeScriptCode')?.textContent || '';
        navigator.clipboard?.writeText(txt).catch(() => {});
        toast('Integration snippet copied!');
        return;
      }
      const syncBtn = event.target.closest('[data-sc-sync-indiamart]');
      if (syncBtn) {
        syncBtn.disabled = true;
        const orig = syncBtn.textContent;
        syncBtn.textContent = 'Syncing IndiaMART…';
        try {
          const r = await window.PlatformAPI.crmSyncIndiaMart();
          if (r?.channelConfigs) connState.configs = r.channelConfigs;
          renderCards();
          toast(`IndiaMART synced ${r?.synced || 0} new leads (${r?.skippedDuplicates || 0} duplicates skipped)!`);
          document.dispatchEvent(new CustomEvent('qs:workspace-sync', { detail: { scope: 'crm' } }));
          window.dispatchEvent(new CustomEvent('qs:connections-updated'));
        } catch (err) {
          toast(err?.message || 'IndiaMART sync failed', 'err');
        } finally {
          syncBtn.disabled = false;
          syncBtn.textContent = orig;
        }
        return;
      }
      const testBtn = event.target.closest('[data-sc-test-intake]');
      if (testBtn && connState.intakeKey) {
        const src = testBtn.dataset.scTestIntake || 'Webhook';
        testBtn.disabled = true;
        try {
          const suffix = String(Date.now()).slice(-4);
          const res = await fetch(`${window.location.origin}/api/crm/intake?key=${encodeURIComponent(connState.intakeKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: `${src} Verification Enquiry`,
              phone: `+91 982299${suffix}`,
              city: 'Baner, Pune',
              source: src,
              category: 'Residential',
              capacityKw: 5,
              monthlyBill: 5400,
              subject: `5 kWp rooftop solar verification via ${src}`
            })
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) throw new Error(data.error || 'Webhook verification failed');
          await refresh();
          toast(`${src} webhook verified → Lead ${data.lead?.leadCode || ''} captured!`);
          document.dispatchEvent(new CustomEvent('qs:workspace-sync', { detail: { scope: 'crm' } }));
          window.dispatchEvent(new CustomEvent('qs:connections-updated'));
        } catch (err) {
          toast(err?.message || 'Webhook verification failed', 'err');
        } finally {
          testBtn.disabled = false;
        }
        return;
      }
      const rotBtn = event.target.closest('[data-sc-rotate-key]');
      if (rotBtn) {
        if (!window.confirm('Rotate your CRM Intake Key? Existing external webhook scripts using the old key will need the updated URL.')) return;
        rotBtn.disabled = true;
        try {
          const r = await window.PlatformAPI.request('PUT', '/api/crm/targets', { rotateIntakeKey: true });
          if (r?.intakeKey) {
            connState.intakeKey = r.intakeKey;
            const svcId = dialog.querySelector('#scProviderForm')?.dataset?.serviceId;
            if (svcId) showDetails(svcId, returnFocus);
            toast('CRM Intake Key rotated!');
            window.dispatchEvent(new CustomEvent('qs:connections-updated'));
          }
        } catch (err) {
          toast(err?.message || 'Could not rotate intake key', 'err');
        } finally {
          rotBtn.disabled = false;
        }
      }
    });

    dialog.addEventListener('submit', async (event) => {
      const form = event.target.closest('#scProviderForm');
      if (!form) return;
      event.preventDefault();
      const fd = new FormData(form);
      if (form.dataset.provider === 'driveReports') {
        try {
          const folderUrl = String(fd.get('folderUrl') || '').trim();
          const r = await window.PlatformAPI.saveReportsDriveConfig({ folderUrl });
          if (r?.folderUrl) connState.reportsDriveUrl = r.folderUrl;
          renderCards();
          dialog.close();
          toast('Google Drive KTM Reports folder saved!');
        } catch (err) {
          toast(err?.message || 'Could not save Google Drive folder', 'err');
        }
        return;
      }
      const payload = {
        provider: form.dataset.provider,
        enabled: form.querySelector('input[name="enabled"]') ? !!form.querySelector('input[name="enabled"]').checked : true,
        clearSecret: !!form.querySelector('input[name="clearSecret"]')?.checked
      };
      for (const [k, v] of fd.entries()) {
        if (k === 'enabled' || k === 'clearSecret') continue;
        payload[k] = String(v || '').trim();
      }
      try {
        const res = await window.PlatformAPI.crmSaveConnection(payload);
        if (res?.channelConfigs) connState.configs = res.channelConfigs;
        if (res?.intakeKey) connState.intakeKey = res.intakeKey;
        renderCards();
        dialog.close();
        toast('Saved connection & API settings!');
        window.dispatchEvent(new CustomEvent('qs:connections-updated'));
      } catch (err) {
        toast(err?.message || 'Could not save connection settings', 'err');
      }
    });

    dialog.addEventListener('close', () => { if (returnFocus?.isConnected) returnFocus.focus(); });
    document.addEventListener('qs:workspace-sync', () => {
      if (!$('settingsConnections')?.hidden) refresh();
    });

    renderCards();
  }

  function statusMarkup() {
    return `<section class="sc-pulse-status"><div class="sc-status-logos" aria-hidden="true">${['Gmail', 'WhatsApp', 'Instagram', 'Outlook'].map((n) => window.PulseBrand.badge(n, 'card')).join('')}</div><span class="eyebrow">SOLAR EPC CHANNELS</span><h2>Solar Enquiry Page, Free Webhooks &amp; Google Drive Reports are active.</h2><p>Manage Meta (Instagram &amp; Facebook), Google Ads, WhatsApp Business, Website Form &amp; Google Drive folders in one unified Settings hub.</p><button type="button" class="btn btn-primary" data-open-connections>Open Settings → Connections ${icon('arrow')}</button><small>Settings → Connections · tailored for KTM Energy Experts Solar EPC</small></section>`;
  }

  document.addEventListener('click', (event) => {
    if (event.target.closest('[data-open-connections]')) { event.preventDefault(); open(); }
  });

  window.StudioConnections = Object.freeze({ open, openProvider, statusMarkup, refresh });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
